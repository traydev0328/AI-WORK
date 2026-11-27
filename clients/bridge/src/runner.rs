//! Job execution: structured argv only, workspace-bounded cwd, env allowlist,
//! timeout / output / memory limits, streamed masked output, process-tree kill.
//! NOTE: process groups / Job Objects manage lifetime; they are NOT a security sandbox.
use aiw_client::{mask, normalize_workspace_path, sha256_hex, Client};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

pub const LEASE_LOSS_KILL: Duration = Duration::from_secs(110);

/// Resolve `rel` (server-normalised, relative) under `root`, rejecting anything that escapes
/// it after canonicalisation (symlinks, junctions, `..`).
pub fn resolve_under(root: &Path, rel: Option<&str>) -> Result<PathBuf, String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let croot = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let target = match rel {
        None | Some("") => croot.clone(),
        Some(r) => {
            let n = normalize_workspace_path(r)?;
            let mut cur = croot.clone();
            // walk component by component so a symlinked intermediate dir cannot escape before creation
            for part in n.split('/') {
                cur.push(part);
                if !cur.exists() {
                    std::fs::create_dir(&cur).map_err(|e| e.to_string())?;
                }
                let c = std::fs::canonicalize(&cur).map_err(|e| e.to_string())?;
                if !c.starts_with(&croot) {
                    return Err(format!("path escapes workspace root via link: {r}"));
                }
                cur = c;
            }
            cur
        }
    };
    if !target.starts_with(&croot) {
        return Err("path escapes workspace root".into());
    }
    if !target.is_dir() {
        return Err("cwd is not a directory".into());
    }
    Ok(target)
}

/// Executables must be plain names resolved on the bridge's minimal PATH (no paths, no shells).
pub fn validate_executable(exe: &str) -> Result<(), String> {
    if exe.is_empty() || exe.len() > 260 || !exe.chars().all(|c| c.is_ascii_alphanumeric() || "_.-+".contains(c)) {
        return Err("executable must be a bare program name".into());
    }
    let lower = exe.to_ascii_lowercase();
    let base = lower.trim_end_matches(".exe");
    if ["sh", "bash", "zsh", "dash", "fish", "cmd", "powershell", "pwsh", "wscript", "cscript", "mshta"].contains(&base) {
        return Err("shell interpreters are not allowed for trusted argv jobs".into());
    }
    Ok(())
}

pub fn find_on_path(exe: &str, path_var: &str) -> Option<PathBuf> {
    let sep = if cfg!(windows) { ';' } else { ':' };
    for dir in path_var.split(sep).filter(|d| !d.is_empty()) {
        let cands: Vec<String> = if cfg!(windows) && !exe.to_ascii_lowercase().ends_with(".exe") { vec![format!("{exe}.exe"), format!("{exe}.com")] } else { vec![exe.to_string()] };
        for c in cands {
            let p = Path::new(dir).join(&c);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Minimal environment: PATH plus OS essentials; secrets are never inherited.
pub fn minimal_env(job_dir: &Path, job_env: &HashMap<String, String>, refs: &[String]) -> Vec<(String, String)> {
    let mut v = vec![("PATH".to_string(), std::env::var("PATH").unwrap_or_default())];
    for k in ["SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "LANG", "TZ"] {
        if let Ok(x) = std::env::var(k) {
            v.push((k.to_string(), x));
        }
    }
    let home = job_dir.display().to_string();
    v.push(("HOME".into(), home.clone()));
    v.push(("USERPROFILE".into(), home.clone()));
    v.push(("TMPDIR".into(), home.clone()));
    v.push(("TEMP".into(), home.clone()));
    v.push(("TMP".into(), home));
    v.push(("AIW_JOB".into(), "1".into()));
    for r in refs {
        // only explicitly configured, non-secret values from bridge.json "job_env"
        if let Some(val) = job_env.get(r) {
            v.push((r.clone(), val.clone()));
        }
    }
    v
}

#[cfg(windows)]
mod winjob {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::*;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
    pub struct Job(pub HANDLE);
    unsafe impl Send for Job {}
    impl Job {
        pub fn new(memory_mb: u64) -> Option<Job> {
            unsafe {
                let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if h.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY;
                info.JobMemoryLimit = (memory_mb * 1024 * 1024) as usize;
                SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32);
                Some(Job(h))
            }
        }
        pub fn assign(&self, pid: u32) -> bool {
            unsafe {
                let ph = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                if ph.is_null() {
                    return false;
                }
                let ok = AssignProcessToJobObject(self.0, ph) != 0;
                CloseHandle(ph);
                ok
            }
        }
        pub fn kill(&self) {
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

pub struct Tree {
    pub pid: u32,
    #[cfg(windows)]
    job: Option<winjob::Job>,
}
impl Tree {
    /// Kill the whole managed process tree.
    pub fn kill(&self, child: &mut Child) {
        #[cfg(unix)]
        unsafe {
            libc::killpg(self.pid as libc::pid_t, libc::SIGKILL);
        }
        #[cfg(windows)]
        if let Some(j) = &self.job {
            j.kill();
        }
        let _ = child.kill();
    }
}

pub fn spawn(path: &Path, args: &[String], cwd: &Path, env: &[(String, String)], memory_mb: u64) -> std::io::Result<(Child, Tree)> {
    let mut cmd = Command::new(path);
    cmd.args(args).current_dir(cwd).env_clear().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let child = cmd.spawn()?;
    let pid = child.id();
    let _ = memory_mb;
    #[cfg(windows)]
    let tree = {
        let job = winjob::Job::new(memory_mb);
        if let Some(j) = &job {
            j.assign(pid);
        }
        Tree { pid, job }
    };
    #[cfg(not(windows))]
    let tree = Tree { pid };
    Ok((child, tree))
}

/// RSS of a process and its descendants (bytes), measured with sysinfo.
fn tree_rss(sys: &mut sysinfo::System, root: u32) -> u64 {
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let procs = sys.processes();
    let mut total = 0;
    for (pid, p) in procs {
        let mut cur = Some(*pid);
        let mut depth = 0;
        while let Some(c) = cur {
            if c.as_u32() == root {
                total += p.memory();
                break;
            }
            cur = procs.get(&c).and_then(|x| x.parent());
            depth += 1;
            if depth > 64 {
                break;
            }
        }
    }
    total
}

pub struct JobCtx {
    pub client: Arc<Client>,
    pub workspace_root: PathBuf,
    pub job_env: HashMap<String, String>,
    pub isolation_verified: bool,
    pub cancel: Arc<AtomicBool>,
    pub stop: Arc<AtomicBool>,
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
}

struct Reporter<'a> {
    c: &'a JobCtx,
    id: String,
    fence: i64,
    seq: i64,
    pending: Vec<Value>,
    sent_bytes: usize,
    max_bytes: usize,
    hasher_input: Vec<u8>,
    masked: usize,
    last_ok: Instant,
}
impl Reporter<'_> {
    fn push(&mut self, channel: &str, data: String) {
        let (m, n) = aiw_client::safety::mask_count(&data, &[]);
        self.masked += n;
        if self.sent_bytes >= self.max_bytes {
            return;
        }
        let m = if self.sent_bytes + m.len() > self.max_bytes { m.chars().take(self.max_bytes - self.sent_bytes).collect() } else { m };
        self.sent_bytes += m.len();
        self.hasher_input.extend_from_slice(m.as_bytes());
        self.seq += 1;
        self.pending.push(json!({ "seq": self.seq, "channel": channel, "data": m }));
    }
    /// Post buffered output (+ optional state). Returns server response if delivered.
    fn flush(&mut self, state: Option<Value>) -> Option<Value> {
        if self.pending.is_empty() && state.is_none() {
            return None;
        }
        let mut body = json!({ "fence": self.fence, "masked_count": self.masked });
        let take = self.pending.len().min(200);
        let batch: Vec<Value> = self.pending.iter().take(take).cloned().collect();
        if !batch.is_empty() {
            body["output"] = json!(batch);
        }
        if let Some(s) = state.as_ref() {
            if take == self.pending.len() {
                for (k, v) in s.as_object().unwrap() {
                    body[k] = v.clone();
                }
            }
        }
        match self.c.client.post(&format!("/v1/execution/jobs/{}/events", self.id), &body) {
            Ok(env) => {
                self.pending.drain(..take);
                self.last_ok = Instant::now();
                if !self.pending.is_empty() {
                    return self.flush(state);
                }
                Some(env.data)
            }
            Err(e) => {
                (self.c.log)(&format!("job {} event post failed: {e}", self.id));
                None
            }
        }
    }
}

/// Run one job to completion; never reports STOP_CONFIRMED before the child exited.
pub fn run_job(c: JobCtx, job: Value, project_id: &str) {
    let id = job["id"].as_str().unwrap_or_default().to_string();
    let fence = job["fence"].as_i64().unwrap_or(0);
    let cmd = &job["command"];
    let limits = &job["limits"];
    let max_bytes = limits["max_output_bytes"].as_u64().or(cmd["max_output_bytes"].as_u64()).unwrap_or(2 * 1024 * 1024) as usize;
    let mut r = Reporter { c: &c, id: id.clone(), fence, seq: 0, pending: vec![], sent_bytes: 0, max_bytes, hasher_input: vec![], masked: 0, last_ok: Instant::now() };
    let fail = |r: &mut Reporter, state: &str, reason: &str, msg: &str| {
        r.push("system", format!("[bridge] {msg}\n"));
        r.flush(Some(json!({ "state": state, "exit_code": null, "termination_reason": reason, "duration_ms": 0 })));
    };
    if job["untrusted"] == true && !c.isolation_verified {
        return fail(&mut r, "FAILED", "isolation_required_refused", "untrusted job refused: no verified isolation boundary on this worker");
    }
    let exe = cmd["executable"].as_str().unwrap_or_default();
    if let Err(e) = validate_executable(exe) {
        return fail(&mut r, "FAILED", "invalid_executable", &e);
    }
    let args: Vec<String> = cmd["args"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let cwd = match resolve_under(&c.workspace_root.join(project_id), cmd["cwd"].as_str()) {
        Ok(p) => p,
        Err(e) => return fail(&mut r, "FAILED", "path_rejected", &e),
    };
    let Some(path) = find_on_path(exe, &std::env::var("PATH").unwrap_or_default()) else {
        return fail(&mut r, "BLOCKED_TOOLCHAIN", "toolchain_missing", &format!("'{exe}' not found on PATH of this worker"));
    };
    let refs: Vec<String> = cmd["env_refs"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let env = minimal_env(&cwd, &c.job_env, &refs);
    let timeout = Duration::from_secs(limits["timeout_seconds"].as_u64().or(cmd["timeout_seconds"].as_u64()).unwrap_or(900));
    let memory_mb = limits["memory_mb"].as_u64().unwrap_or(4096);
    if limits["network"].as_str().unwrap_or("none") != "allowlist" {
        r.push("system", format!("[bridge] network policy '{}' is advisory on this worker (no network sandbox)\n", limits["network"].as_str().unwrap_or("none")));
    }
    let started = Instant::now();
    let (mut child, tree) = match spawn(&path, &args, &cwd, &env, memory_mb) {
        Ok(x) => x,
        Err(e) => return fail(&mut r, "FAILED", "spawn_failed", &e.to_string()),
    };
    (c.log)(&format!("job {id} started pid {} exe {} cwd {}", tree.pid, path.display(), cwd.display()));
    let (tx, rx) = mpsc::channel::<(&'static str, String)>();
    let mut readers = vec![];
    for (name, stream) in [("stdout", child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>)), ("stderr", child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>))] {
        if let Some(mut s) = stream {
            let tx = tx.clone();
            readers.push(std::thread::spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                loop {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if tx.send((name, String::from_utf8_lossy(&buf[..n]).into_owned())).is_err() {
                                break;
                            }
                        }
                    }
                }
            }));
        }
    }
    drop(tx);
    r.flush(Some(json!({ "state": "RUNNING" })));
    let mut sys = sysinfo::System::new();
    let mut reason: Option<&str> = None;
    let mut last_flush = Instant::now();
    let mut last_mem = Instant::now();
    let exit = loop {
        while let Ok((ch, data)) = rx.try_recv() {
            r.push(ch, data);
        }
        if reason.is_none() {
            if started.elapsed() > timeout {
                reason = Some("timeout");
            } else if c.cancel.load(Ordering::SeqCst) {
                reason = Some("canceled");
            } else if c.stop.load(Ordering::SeqCst) {
                reason = Some("local_emergency_stop");
            } else if r.last_ok.elapsed() > LEASE_LOSS_KILL {
                reason = Some("lease_lost_network");
            } else if last_mem.elapsed() > Duration::from_millis(500) {
                last_mem = Instant::now();
                if tree_rss(&mut sys, tree.pid) > memory_mb * 1024 * 1024 {
                    reason = Some("memory_limit");
                }
            }
            if let Some(why) = reason {
                (c.log)(&format!("job {id} killing tree: {why}"));
                r.push("system", format!("\n[bridge] terminating process tree: {why}\n"));
                tree.kill(&mut child);
            }
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {}
            Err(e) => {
                (c.log)(&format!("wait error {e}"));
                tree.kill(&mut child);
            }
        }
        if last_flush.elapsed() > Duration::from_millis(400) {
            last_flush = Instant::now();
            if let Some(resp) = r.flush(None) {
                if resp["cancel_requested"] == true {
                    c.cancel.store(true, Ordering::SeqCst);
                }
            } else if r.pending.is_empty() {
                // keep the job lease alive even without output
                if let Some(resp) = r.flush(Some(json!({}))) {
                    if resp["cancel_requested"] == true {
                        c.cancel.store(true, Ordering::SeqCst);
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    // make sure no descendants survive (process group / job object)
    tree.kill(&mut child);
    for h in readers {
        let _ = h.join();
    }
    while let Ok((ch, data)) = rx.try_recv() {
        r.push(ch, data);
    }
    let code = exit.code();
    let state = match reason {
        Some("timeout") => "TIMED_OUT",
        Some("canceled") | Some("local_emergency_stop") => "STOP_CONFIRMED",
        Some(_) => "FAILED",
        None if code == Some(0) => "SUCCEEDED",
        None => "FAILED",
    };
    let out_hash = sha256_hex(&r.hasher_input);
    let final_state = json!({ "state": state, "exit_code": code, "termination_reason": reason.unwrap_or(if code.is_some() { "exited" } else { "signaled" }), "output_sha256": out_hash, "duration_ms": started.elapsed().as_millis() as u64 });
    // deliver the final state; retry while the network is down (bounded)
    for attempt in 0..30 {
        if r.flush(Some(final_state.clone())).is_some() {
            break;
        }
        std::thread::sleep(Duration::from_secs((2u64 << attempt.min(4)).min(30)));
    }
    (c.log)(&mask(&format!("job {id} finished {state} exit {code:?} in {}ms", started.elapsed().as_millis())));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn executable_validation() {
        assert!(validate_executable("cargo").is_ok());
        assert!(validate_executable("node.exe").is_ok());
        for bad in ["/bin/sh", "..\\x", "a b", "bash", "cmd.exe", "powershell", "pwsh.exe", "a;b", ""] {
            assert!(validate_executable(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn cwd_boundary_and_symlink_escape() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("root");
        let outside = d.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        assert!(resolve_under(&root, Some("src/app")).unwrap().ends_with("src/app"));
        assert!(resolve_under(&root, Some("../outside")).is_err());
        assert!(resolve_under(&root, Some("/etc")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
            let e = resolve_under(&root, Some("link/sub")).unwrap_err();
            assert!(e.contains("escapes"), "{e}");
            assert!(!outside.join("sub").exists(), "must not create dirs outside root");
        }
    }
    #[test]
    fn env_is_minimal() {
        std::env::set_var("AIW_TEST_SECRET_TOKEN", "very-secret-value");
        let mut cfg = HashMap::new();
        cfg.insert("BUILD_MODE".to_string(), "release".to_string());
        let env = minimal_env(Path::new("/tmp/x"), &cfg, &["BUILD_MODE".into(), "AIW_TEST_SECRET_TOKEN".into()]);
        assert!(env.iter().any(|(k, v)| k == "BUILD_MODE" && v == "release"));
        assert!(!env.iter().any(|(k, _)| k == "AIW_TEST_SECRET_TOKEN"));
    }
    #[cfg(unix)]
    #[test]
    fn kill_tree_kills_grandchildren() {
        let d = tempfile::tempdir().unwrap();
        // parent spawns a long-lived grandchild then waits
        let sh = find_on_path("sh", &std::env::var("PATH").unwrap()).unwrap();
        let (mut child, tree) = spawn(&sh, &["-c".into(), "sleep 300 & echo $! ; wait".into()], d.path(), &[("PATH".into(), std::env::var("PATH").unwrap())], 512).unwrap();
        let mut out = child.stdout.take().unwrap();
        let mut buf = [0u8; 64];
        let n = out.read(&mut buf).unwrap();
        let gpid: i32 = String::from_utf8_lossy(&buf[..n]).trim().parse().unwrap();
        assert!(unsafe { libc::kill(gpid, 0) } == 0, "grandchild should be alive");
        tree.kill(&mut child);
        let _ = child.wait();
        std::thread::sleep(Duration::from_millis(200));
        // reap check: kill(pid,0) fails once the process is gone (zombie reaped by init)
        let mut alive = true;
        for _ in 0..20 {
            let stat = std::fs::read_to_string(format!("/proc/{gpid}/stat")).unwrap_or_default();
            if stat.is_empty() || stat.contains(") Z ") {
                alive = false;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(!alive, "grandchild survived process-group kill");
    }
}

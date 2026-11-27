//! AIWorkstationBridge (aiw-bridge) — outbound-only PC execution worker.
//! Connects to the control plane over HTTPS, never opens inbound ports.
mod runner;

use aiw_client::{mask, ApiError, Client, CredentialStore};
use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Parser)]
#[command(name = "aiw-bridge", version, about = "AIWorkstationBridge — approved PC worker (outbound connection only)")]
struct Cli {
    /// Data directory (default: D:\DEV\PROJECTS\AI_WORKSTATION if it exists, else per-user app data)
    #[arg(long, global = true, env = "AIW_BRIDGE_DATA")]
    data_dir: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Cmd,
}
#[derive(Subcommand)]
enum Cmd {
    /// Pair this PC using a one-time code from the owner (code read from stdin, never argv)
    Enroll {
        #[arg(long)]
        server: String,
        #[arg(long)]
        name: String,
        /// Workspace root (jobs only run inside <root>/<project_id>/...)
        #[arg(long)]
        workspace_root: Option<PathBuf>,
        #[arg(long, default_value_t = 3)]
        max_concurrent: usize,
    },
    /// Run the worker loop
    Run {
        /// Exit after this many seconds (testing)
        #[arg(long)]
        for_seconds: Option<u64>,
    },
    /// Local emergency stop: kill managed processes, take no new jobs
    Stop,
    /// Clear the local stop (owner action on this PC)
    Resume,
    /// Show local config and server-side view
    Status,
    /// Bind an external volume slot (hdd1/hdd2) to a mount point, recording its identity
    Volume {
        slot: String,
        mount: PathBuf,
    },
    /// Remove local device credentials (ask the owner to revoke the worker on the server as well)
    Unenroll,
}

fn default_data_dir() -> PathBuf {
    if cfg!(windows) {
        let preferred = PathBuf::from(r"D:\DEV\PROJECTS\AI_WORKSTATION");
        if preferred.is_dir() {
            return preferred;
        }
        return dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("AIWorkstation").join("Bridge");
    }
    dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(".")).join("aiw-bridge")
}

struct Paths {
    data: PathBuf,
}
impl Paths {
    fn config(&self) -> PathBuf { self.data.join("bridge.json") }
    fn stop_file(&self) -> PathBuf { self.data.join("STOP") }
    fn log(&self) -> PathBuf { self.data.join("Logs").join("bridge.log") }
}
fn load_cfg(p: &Paths) -> Result<Value, ApiError> {
    let t = std::fs::read_to_string(p.config()).map_err(|_| ApiError::local("CONFIG", format!("not enrolled (no {})", p.config().display())))?;
    serde_json::from_str(&t).map_err(|e| ApiError::local("CONFIG", e.to_string()))
}
fn save_cfg(p: &Paths, v: &Value) -> Result<(), ApiError> {
    std::fs::create_dir_all(&p.data).map_err(|e| ApiError::local("IO", e.to_string()))?;
    std::fs::write(p.config(), serde_json::to_string_pretty(v).unwrap()).map_err(|e| ApiError::local("IO", e.to_string()))
}
fn store(server: &str, p: &Paths) -> CredentialStore {
    CredentialStore::new("ai-workstation-bridge", &format!("device|{}", server.trim_end_matches('/')), p.data.clone())
}
fn logger(p: &Paths) -> Arc<dyn Fn(&str) + Send + Sync> {
    let path = p.log();
    let _ = std::fs::create_dir_all(path.parent().unwrap());
    let lock = Arc::new(Mutex::new(()));
    Arc::new(move |line: &str| {
        let _g = lock.lock();
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let msg = format!("{ts} {}", mask(line));
        eprintln!("{msg}");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{msg}");
        }
    })
}

/// Tools detected on PATH → capabilities + versions (measured, not declared blindly).
fn detect_tools() -> (Vec<String>, Value) {
    let path = std::env::var("PATH").unwrap_or_default();
    let mut caps = vec!["exec.argv".to_string(), format!("os.{}", std::env::consts::OS)];
    let mut versions = json!({});
    for (tool, flag) in [("git", "--version"), ("node", "--version"), ("npm", "--version"), ("python3", "--version"), ("python", "--version"), ("cargo", "--version"), ("rustc", "--version"), ("java", "-version"), ("dotnet", "--version"), ("gradle", "--version"), ("go", "version")] {
        if let Some(p) = runner::find_on_path(tool, &path) {
            caps.push(format!("tool.{tool}"));
            if let Ok(mut child) = std::process::Command::new(&p).arg(flag).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn() {
                let t0 = Instant::now();
                let mut done = false;
                while t0.elapsed() < Duration::from_secs(3) {
                    if let Ok(Some(_)) = child.try_wait() { done = true; break; }
                    std::thread::sleep(Duration::from_millis(30));
                }
                if done {
                    let o = child.wait_with_output().ok();
                    let text = o.map(|o| format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))).unwrap_or_default();
                    versions[tool] = json!(text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim().chars().take(120).collect::<String>());
                } else {
                    let _ = child.kill();
                }
            }
        }
    }
    (caps, versions)
}

/// Real resource sample. GPU/VRAM/temperatures are intentionally omitted (not measured) → server shows UNKNOWN.
fn sample_resources(cfg: &Value, data_dir: &Path) -> Value {
    let mut sys = sysinfo::System::new();
    sys.refresh_cpu_usage();
    std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL.max(Duration::from_millis(200)));
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let canon = std::fs::canonicalize(data_dir).unwrap_or(data_dir.to_path_buf());
    let mut best: Option<&sysinfo::Disk> = None;
    for d in disks.list() {
        if canon.starts_with(d.mount_point()) && best.map(|b| d.mount_point().as_os_str().len() > b.mount_point().as_os_str().len()).unwrap_or(true) {
            best = Some(d);
        }
    }
    let volumes: Vec<Value> = disks.list().iter().map(|d| json!({ "name": d.name().to_string_lossy(), "mount": d.mount_point().display().to_string(), "fs": d.file_system().to_string_lossy(), "total_bytes": d.total_space(), "free_bytes": d.available_space(), "removable": d.is_removable() })).collect();
    let mut r = json!({
        "cpu_percent": (sys.global_cpu_usage() as f64 * 10.0).round() / 10.0,
        "ram_used_bytes": sys.used_memory(),
        "ram_free_bytes": sys.available_memory(),
        "ram_total_bytes": sys.total_memory(),
        "volumes": volumes,
        "measured_by": format!("aiw-bridge {VERSION} / sysinfo"),
        "not_measured": ["gpu_percent", "vram_used_bytes", "cpu_temp_c", "gpu_temp_c", "disk_read_bps", "disk_write_bps"],
    });
    if let Some(b) = best {
        r["ssd_free_bytes"] = json!(b.available_space());
        r["data_volume"] = json!(b.mount_point().display().to_string());
    }
    // external volumes only when identity matches the bound one (drive letters may change)
    for slot in ["hdd1", "hdd2"] {
        let want = &cfg["volumes"][slot];
        if want.is_null() { continue; }
        let hit = disks.list().iter().find(|d| d.name().to_string_lossy() == want["name"].as_str().unwrap_or("") && d.total_space() == want["total_bytes"].as_u64().unwrap_or(0));
        match hit {
            Some(d) => { r[format!("{slot}_free_bytes")] = json!(d.available_space()); r[format!("{slot}_mount")] = json!(d.mount_point().display().to_string()); }
            None => { r[format!("{slot}_status")] = json!("MISSING_OR_IDENTITY_MISMATCH"); }
        }
    }
    r
}

fn read_code() -> Result<String, ApiError> {
    let raw = if std::io::stdin().is_terminal() {
        rpassword::prompt_password("페어링 코드 (XXXX-XXXX): ").map_err(|e| ApiError::local("IO", e.to_string()))?
    } else {
        let mut s = String::new();
        std::io::stdin().read_line(&mut s).map_err(|e| ApiError::local("IO", e.to_string()))?;
        s
    };
    Ok(raw.trim().to_string())
}

fn run(cli: Cli) -> Result<(), ApiError> {
    let paths = Paths { data: cli.data_dir.clone().unwrap_or_else(default_data_dir) };
    match cli.cmd {
        Cmd::Enroll { server, name, workspace_root, max_concurrent } => {
            let code = read_code()?;
            let (caps, versions) = detect_tools();
            let platform = match std::env::consts::OS { "windows" => "windows", "macos" => "macos", _ => "linux" };
            let client = Client::new(&server, &format!("aiw-bridge/{VERSION}"));
            let env = client.post("/v1/workers/enroll", &json!({
                "pairing_code": code, "display_name": name, "platform": platform, "arch": std::env::consts::ARCH, "bridge_version": VERSION,
                "capabilities": caps, "tool_versions": versions,
                "isolation": { "verified": false, "mechanism": if cfg!(windows) { "job_object_lifetime_only" } else { "process_group_lifetime_only" }, "note": "not a security sandbox; untrusted code is refused" },
            }))?;
            let root = workspace_root.unwrap_or_else(|| paths.data.join("Workspaces"));
            std::fs::create_dir_all(&root).map_err(|e| ApiError::local("IO", e.to_string()))?;
            for d in ["Logs", "Artifacts", "Checkpoints", "BuildCache"] { let _ = std::fs::create_dir_all(paths.data.join(d)); }
            let kind = store(&server, &paths).save(&json!({ "device_key": env.data["device_key"], "worker_id": env.data["worker_id"] })).map_err(|e| ApiError::local("IO", e.to_string()))?;
            let cfg = json!({ "server": server.trim_end_matches('/'), "worker_id": env.data["worker_id"], "display_name": name, "workspace_root": root.display().to_string(), "max_concurrent": max_concurrent.clamp(1, 16), "job_env": {}, "volumes": {}, "allowed_projects": env.data["allowed_projects"], "enrolled_at_unix": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() });
            save_cfg(&paths, &cfg)?;
            println!("등록 완료: worker {} · 허용 프로젝트 {} · 작업 루트 {}\n자격 증명 저장소: {}\n인바운드 포트는 열지 않습니다. 실행: aiw-bridge run", mask(&env.data["worker_id"].to_string()), env.data["allowed_projects"], root.display(), kind);
            Ok(())
        }
        Cmd::Stop => {
            std::fs::create_dir_all(&paths.data).ok();
            std::fs::write(paths.stop_file(), b"local emergency stop\n").map_err(|e| ApiError::local("IO", e.to_string()))?;
            println!("로컬 긴급 중지 요청됨: {} (실행 중인 bridge가 관리 프로세스를 종료하고 새 작업을 받지 않습니다)", paths.stop_file().display());
            Ok(())
        }
        Cmd::Resume => {
            let _ = std::fs::remove_file(paths.stop_file());
            println!("로컬 중지 해제됨");
            Ok(())
        }
        Cmd::Volume { slot, mount } => {
            if slot != "hdd1" && slot != "hdd2" { return Err(ApiError::local("LOCAL", "slot must be hdd1 or hdd2")); }
            let mut cfg = load_cfg(&paths)?;
            let disks = sysinfo::Disks::new_with_refreshed_list();
            let d = disks.list().iter().find(|d| d.mount_point() == mount.as_path()).ok_or_else(|| ApiError::local("LOCAL", format!("{} is not a mounted volume", mount.display())))?;
            cfg["volumes"][&slot] = json!({ "name": d.name().to_string_lossy(), "total_bytes": d.total_space(), "fs": d.file_system().to_string_lossy(), "bound_mount": mount.display().to_string() });
            save_cfg(&paths, &cfg)?;
            println!("{slot} → {} (식별: name={}, total={}B). 드라이브 문자가 바뀌어도 식별 정보가 다르면 사용하지 않습니다.", mount.display(), d.name().to_string_lossy(), d.total_space());
            Ok(())
        }
        Cmd::Status => {
            let cfg = load_cfg(&paths)?;
            let server = cfg["server"].as_str().unwrap_or_default().to_string();
            let creds = store(&server, &paths).load();
            let live = creds.as_ref().map(|(c, _)| Client::new(&server, "aiw-bridge").with_token(c["device_key"].as_str().map(String::from)).post("/v1/workers/heartbeat", &json!({}))).map(|r| r.map(|e| e.data).map_err(|e| e.to_string()));
            println!("{}", mask(&serde_json::to_string_pretty(&json!({ "config": cfg, "credential_store": creds.as_ref().map(|(_, k)| k.to_string()), "local_stop": paths.stop_file().exists(), "server": live.map(|r| r.unwrap_or_else(|e| json!({ "error": e }))) })).unwrap()));
            Ok(())
        }
        Cmd::Unenroll => {
            let cfg = load_cfg(&paths)?;
            store(cfg["server"].as_str().unwrap_or_default(), &paths).delete();
            std::fs::remove_file(paths.config()).ok();
            println!("로컬 기기 자격 증명을 삭제했습니다. 서버에서도 소유자가 이 작업자를 REVOKED로 변경하세요 (PATCH /v1/workers/{{id}}). 작업 공간 데이터는 보존됩니다: {}", paths.data.display());
            Ok(())
        }
        Cmd::Run { for_seconds } => run_loop(&paths, for_seconds),
    }
}

fn run_loop(paths: &Paths, for_seconds: Option<u64>) -> Result<(), ApiError> {
    let cfg = load_cfg(paths)?;
    let server = cfg["server"].as_str().unwrap_or_default().to_string();
    let (creds, kind) = store(&server, paths).load().ok_or_else(|| ApiError::local("CONFIG", "device credential missing; re-enroll"))?;
    let log = logger(paths);
    log(&format!("bridge {VERSION} starting; server {server}; credential store {kind}; outbound only"));
    let client = Arc::new(Client::new(&server, &format!("aiw-bridge/{VERSION}")).with_token(creds["device_key"].as_str().map(String::from)));
    let workspace_root = PathBuf::from(cfg["workspace_root"].as_str().unwrap_or("Workspaces"));
    let job_env: HashMap<String, String> = serde_json::from_value(cfg["job_env"].clone()).unwrap_or_default();
    let max = cfg["max_concurrent"].as_u64().unwrap_or(3) as usize;
    let stop = Arc::new(AtomicBool::new(false));
    let quit = Arc::new(AtomicBool::new(false));
    {
        let q = quit.clone();
        let s = stop.clone();
        let _ = ctrlc::set_handler(move || { s.store(true, Ordering::SeqCst); q.store(true, Ordering::SeqCst); });
    }
    let running: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>> = Arc::new(Mutex::new(HashMap::new()));
    let mut handles: Vec<std::thread::JoinHandle<()>> = vec![];
    let started = Instant::now();
    let mut last_hb = Instant::now() - Duration::from_secs(3600);
    let mut connected = true;
    let mut backoff = 1u64;
    loop {
        if for_seconds.map(|s| started.elapsed() > Duration::from_secs(s)).unwrap_or(false) { quit.store(true, Ordering::SeqCst); }
        let local_stop = paths.stop_file().exists();
        stop.store(local_stop || quit.load(Ordering::SeqCst), Ordering::SeqCst);
        if quit.load(Ordering::SeqCst) {
            log("shutdown: stopping managed processes and waiting for final reports");
            for h in handles.drain(..) { let _ = h.join(); }
            return Ok(());
        }
        handles.retain(|h| !h.is_finished());
        if last_hb.elapsed() > Duration::from_secs(15) {
            let res = sample_resources(&cfg, &paths.data);
            let ids: Vec<String> = running.lock().unwrap().keys().cloned().collect();
            match client.post("/v1/workers/heartbeat", &json!({ "resources": res, "running_jobs": ids, "local_stop": local_stop })) {
                Ok(_) => { last_hb = Instant::now(); if !connected { log("reconnected"); } connected = true; backoff = 1; }
                Err(e) => { log(&format!("heartbeat failed: {e}")); connected = false; }
            }
        }
        let slots = max.saturating_sub(running.lock().unwrap().len());
        let want = connected && !local_stop && slots > 0;
        let sleep_ms: u64;
        match client.post("/v1/workers/poll", &json!({ "want_job": want })) {
            Ok(env) => {
                if !connected { log("reconnected (poll)"); }
                connected = true;
                backoff = 1;
                sleep_ms = env.data["poll_after_ms"].as_u64().unwrap_or(3000).clamp(200, 10_000);
                for p in env.data["projects"].as_array().cloned().unwrap_or_default() {
                    for c in p["cancel"].as_array().cloned().unwrap_or_default() {
                        if let Some(flag) = running.lock().unwrap().get(c["id"].as_str().unwrap_or_default()) { flag.store(true, Ordering::SeqCst); }
                    }
                    if p["project_stopped"] == true {
                        for f in running.lock().unwrap().values() { f.store(true, Ordering::SeqCst); }
                    }
                    if !p["job"].is_null() && want {
                        let job = p["job"].clone();
                        let id = job["id"].as_str().unwrap_or_default().to_string();
                        let project_id = p["project_id"].as_str().unwrap_or_default().to_string();
                        let cancel = Arc::new(AtomicBool::new(false));
                        running.lock().unwrap().insert(id.clone(), cancel.clone());
                        log(&format!("claimed job {id} ({})", job["kind"]));
                        let jc = runner::JobCtx { client: client.clone(), workspace_root: workspace_root.clone(), job_env: job_env.clone(), isolation_verified: false, cancel, stop: stop.clone(), log: log.clone() };
                        let reg = running.clone();
                        handles.push(std::thread::spawn(move || { runner::run_job(jc, job, &project_id); reg.lock().unwrap().remove(&id); }));
                    }
                }
            }
            Err(e) => {
                if connected { log(&format!("server unreachable — no new jobs until reconnect: {e}")); }
                connected = false;
                if e.status == 401 || e.status == 403 { log("device credential rejected (revoked/suspended?) — stopping managed work"); stop.store(true, Ordering::SeqCst); for f in running.lock().unwrap().values() { f.store(true, Ordering::SeqCst); } }
                backoff = (backoff * 2).min(30);
                sleep_ms = backoff * 1000;
            }
        }
        let until = Instant::now() + Duration::from_millis(sleep_ms);
        while Instant::now() < until && !quit.load(Ordering::SeqCst) {
            if paths.stop_file().exists() && !stop.load(Ordering::SeqCst) { break; }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("오류 [{}] {}", e.code, mask(&e.message));
            ExitCode::from(e.exit_code() as u8)
        }
    }
}

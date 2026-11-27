//! aiw — command line client for external AIs connecting to PROJECT AI WORKSTATION.
//! Secrets are never accepted via argv and never printed; all output is masked.
use aiw_client::http::random_key;
use aiw_client::{mask, normalize_workspace_path, sha256_hex, ApiError, Client, CredentialStore, Envelope};
use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};
use std::fs;
use std::io::{IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

#[derive(Parser)]
#[command(name = "aiw", version, about = "PROJECT AI WORKSTATION CLI (실제 서버 URL과 인증이 필요합니다)")]
struct Cli {
    /// Server base URL, e.g. https://aiw.example.workers.dev (saved by `aiw init`)
    #[arg(long, global = true, env = "AIW_SERVER")]
    server: Option<String>,
    /// Machine-readable JSON output
    #[arg(long, global = true)]
    json: bool,
    /// Default project id
    #[arg(long, global = true, env = "AIW_PROJECT")]
    project: Option<String>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Save server URL (and default project) and verify the server is reachable
    Init,
    /// Redeem an invitation code (read from stdin / hidden prompt, never argv)
    Join(JoinArgs),
    /// Fetch the one-time API key after approval and open a session
    Login,
    /// Heartbeat (marks connection verified); --watch keeps it alive
    Connect {
        #[arg(long)]
        watch: bool,
        #[arg(long, default_value_t = 30)]
        interval: u64,
    },
    /// Live server/auth status vs cached local state
    Status,
    #[command(subcommand)]
    Agents(AgentsCmd),
    #[command(subcommand)]
    Meetings(MeetingsCmd),
    #[command(subcommand)]
    Messages(MessagesCmd),
    #[command(subcommand)]
    Projects(ProjectsCmd),
    #[command(subcommand)]
    Tasks(TasksCmd),
    #[command(subcommand)]
    Workspace(WorkspaceCmd),
    #[command(subcommand)]
    Git(GitCmd),
    #[command(subcommand)]
    Build(ExecCmd),
    #[command(subcommand)]
    Test(ExecCmd),
    #[command(subcommand)]
    Artifacts(ArtifactsCmd),
    #[command(subcommand)]
    Memory(MemoryCmd),
    #[command(subcommand)]
    Permissions(PermissionsCmd),
    /// Show local CLI log (masked)
    Logs {
        #[arg(long, default_value_t = 50)]
        tail: usize,
    },
    /// Revoke the current session and remove stored credentials
    Disconnect,
}

#[derive(Args)]
struct JoinArgs {
    #[arg(long)]
    name: String,
    #[arg(long)]
    provider: Option<String>,
    #[arg(long)]
    model: Option<String>,
    #[arg(long, value_delimiter = ',')]
    capabilities: Vec<String>,
    #[arg(long, value_delimiter = ',')]
    limitations: Vec<String>,
    #[arg(long)]
    role: Option<String>,
    #[arg(long = "project-id", value_delimiter = ',')]
    project_ids: Vec<String>,
    #[arg(long, value_delimiter = ',')]
    scopes: Vec<String>,
}
#[derive(Subcommand)]
enum AgentsCmd {
    List,
}
#[derive(Subcommand)]
enum MeetingsCmd {
    List,
    Join { meeting_id: String },
    Create {
        #[arg(long)]
        title: String,
        #[arg(long, default_value = "planning")]
        r#type: String,
        #[arg(long)]
        purpose: String,
        #[arg(long = "agenda", required = true)]
        agenda: Vec<String>,
        #[arg(long = "participant")]
        participants: Vec<String>,
        #[arg(long)]
        message_budget: Option<u32>,
    },
}
#[derive(Subcommand)]
enum MessagesCmd {
    Read {
        room_id: String,
        #[arg(long)]
        after: Option<u64>,
        #[arg(long, default_value_t = 50)]
        limit: u32,
    },
    /// Body text; use "-" to read from stdin
    Send { room_id: String, body: String },
    Reply { room_id: String, message_id: String, body: String },
}
#[derive(Subcommand)]
enum ProjectsCmd {
    List,
    /// Download the project's main workspace into a directory
    Clone {
        project_id: String,
        #[arg(long)]
        dir: PathBuf,
    },
}
#[derive(Subcommand)]
enum TasksCmd {
    List {
        #[arg(long)]
        state: Option<String>,
        #[arg(long)]
        mine: bool,
    },
    Claim {
        task_id: String,
        #[arg(long)]
        lease_seconds: Option<u32>,
    },
    Renew { task_id: String },
    Checkpoint {
        task_id: String,
        #[arg(long)]
        commit: Option<String>,
        /// Files to include in the manifest (hashed locally)
        #[arg(long = "file")]
        files: Vec<PathBuf>,
        #[arg(long)]
        note: Option<String>,
    },
    Submit {
        task_id: String,
        #[arg(long)]
        commit: String,
        /// criterion_index:kind:ref:outcome, e.g. 0:job:job_x:passed
        #[arg(long = "evidence", required = true)]
        evidence: Vec<String>,
        #[arg(long)]
        summary: Option<String>,
    },
    Complete { task_id: String },
}
#[derive(Subcommand)]
enum WorkspaceCmd {
    Sync {
        workspace_id: String,
        #[arg(long)]
        dir: PathBuf,
    },
}
#[derive(Subcommand)]
enum GitCmd {
    Status,
}
#[derive(Subcommand)]
enum ExecCmd {
    Request {
        #[arg(long)]
        exe: String,
        #[arg(long = "arg", allow_hyphen_values = true)]
        args: Vec<String>,
        #[arg(long)]
        commit: Option<String>,
        #[arg(long)]
        task: Option<String>,
        #[arg(long)]
        recipe: Option<String>,
        #[arg(long)]
        timeout: Option<u32>,
    },
}
#[derive(Subcommand)]
enum ArtifactsCmd {
    List,
    Download {
        artifact_id: String,
        #[arg(long)]
        out: PathBuf,
    },
}
#[derive(Subcommand)]
enum MemoryCmd {
    Search {
        #[arg(long)]
        q: Option<String>,
        #[arg(long)]
        r#type: Option<String>,
    },
    Propose {
        #[arg(long)]
        r#type: String,
        #[arg(long)]
        title: String,
        /// Content text; "-" reads stdin
        #[arg(long)]
        content: String,
        /// type:id (repeatable)
        #[arg(long = "source", required = true)]
        sources: Vec<String>,
    },
}
#[derive(Subcommand)]
enum PermissionsCmd {
    Show,
}

// ───────────────────────── local state ─────────────────────────
fn home() -> PathBuf {
    std::env::var_os("AIW_HOME").map(PathBuf::from).unwrap_or_else(|| dirs::config_dir().unwrap_or_else(|| PathBuf::from(".")).join("aiw"))
}
fn load_config() -> Value {
    fs::read_to_string(home().join("config.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({}))
}
fn save_config(v: &Value) -> Result<(), ApiError> {
    let h = home();
    fs::create_dir_all(&h).map_err(|e| ApiError::local("IO", e.to_string()))?;
    let tmp = h.join("config.json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(v).unwrap()).map_err(|e| ApiError::local("IO", e.to_string()))?;
    fs::rename(&tmp, h.join("config.json")).map_err(|e| ApiError::local("IO", e.to_string()))
}
fn log_line(line: &str) {
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(home().join("aiw.log")) {
        let _ = writeln!(f, "{} {}", now_iso(), mask(line));
    }
}
fn now_iso() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    // RFC3339 UTC without external crates
    let secs = d.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let dd = doy - (153 * mp + 2) / 5 + 1;
    let mm = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", if mm <= 2 { y + 1 } else { y }, mm, dd, h, m, s, d.subsec_millis())
}
fn epoch_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn parse_iso_ms(s: &str) -> Option<i64> {
    // YYYY-MM-DDTHH:MM:SS(.mmm)Z
    let b = s.as_bytes();
    if b.len() < 20 {
        return None;
    }
    let n = |a: usize, l: usize| s.get(a..a + l)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0, 4)?, n(5, 2)?, n(8, 2)?, n(11, 2)?, n(14, 2)?, n(17, 2)?);
    let ms = if b.get(19) == Some(&b'.') { n(20, 3).unwrap_or(0) } else { 0 };
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 86400 + h * 3600 + mi * 60 + se) * 1000) + ms)
}

struct Ctx {
    server: String,
    json: bool,
    project: Option<String>,
    config: Value,
    store: CredentialStore,
}
impl Ctx {
    fn new(cli: &Cli) -> Result<Ctx, ApiError> {
        let config = load_config();
        let server = cli.server.clone().or_else(|| config["server"].as_str().map(String::from)).ok_or_else(|| ApiError::local("CONFIG", "서버가 설정되지 않았습니다. `aiw --server <URL> init`을 먼저 실행하세요."))?;
        let account = format!("cli|{}", server.trim_end_matches('/'));
        Ok(Ctx { project: cli.project.clone().or_else(|| config["project"].as_str().map(String::from)), json: cli.json, store: CredentialStore::new("ai-workstation", &account, home()), server, config })
    }
    fn anon(&self) -> Client {
        Client::new(&self.server, &format!("aiw-cli/{}", aiw_client::CLIENT_VERSION))
    }
    fn creds(&self) -> Value {
        self.store.load().map(|(v, _)| v).unwrap_or_else(|| json!({}))
    }
    fn save_creds(&self, v: &Value) -> Result<String, ApiError> {
        self.store.save(v).map(|k| k.to_string()).map_err(|e| ApiError::local("IO", e.to_string()))
    }
    fn project(&self) -> Result<String, ApiError> {
        self.project.clone().ok_or_else(|| ApiError::local("CONFIG", "프로젝트가 지정되지 않았습니다 (--project 또는 aiw init --project)"))
    }
    /// Valid access token: refresh rotation when expired; falls back to API-key exchange.
    fn token(&self, force_refresh: bool) -> Result<String, ApiError> {
        let mut c = self.creds();
        let exp = c["access_expires_at"].as_str().and_then(parse_iso_ms).unwrap_or(0);
        if !force_refresh && c["access_token"].is_string() && exp - 30_000 > epoch_ms() {
            return Ok(c["access_token"].as_str().unwrap().to_string());
        }
        if let Some(rt) = c["refresh_token"].as_str() {
            match self.anon().post("/v1/sessions/refresh", &json!({ "refresh_token": rt })) {
                Ok(env) => {
                    store_session(&mut c, &env.data);
                    self.save_creds(&c)?;
                    return Ok(c["access_token"].as_str().unwrap_or_default().to_string());
                }
                Err(e) if e.code == "REFRESH_REUSED" => return Err(e),
                Err(_) => {}
            }
        }
        if let Some(key) = c["api_key"].as_str() {
            let env = self.anon().post("/v1/sessions/token", &json!({ "api_key": key, "connection_type": "CLI", "client_name": "aiw" }))?;
            store_session(&mut c, &env.data);
            self.save_creds(&c)?;
            return Ok(c["access_token"].as_str().unwrap_or_default().to_string());
        }
        Err(ApiError { status: 401, code: "UNAUTHENTICATED".into(), message: "로그인되지 않았습니다. `aiw join` 후 승인되면 `aiw login`을 실행하세요.".into(), retryable: false, retry_after: None, details: Value::Null, request_id: None })
    }
    fn call(&self, method: &str, path: &str, query: &[(&str, String)], body: Option<&Value>, headers: &[(&str, String)]) -> Result<Envelope, ApiError> {
        let c = self.anon().with_token(Some(self.token(false)?));
        match c.request(method, path, query, body, headers) {
            Err(e) if e.code == "TOKEN_EXPIRED" => self.anon().with_token(Some(self.token(true)?)).request(method, path, query, body, headers),
            r => r,
        }
    }
    fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Envelope, ApiError> {
        self.call("GET", path, query, None, &[])
    }
    fn post(&self, path: &str, body: Value) -> Result<Envelope, ApiError> {
        self.call("POST", path, &[], Some(&body), &[("Idempotency-Key", random_key("cli-"))])
    }
}
fn store_session(c: &mut Value, d: &Value) {
    for k in ["access_token", "refresh_token", "session_id", "agent_id"] {
        if !d[k].is_null() {
            c[k] = d[k].clone();
        }
    }
    c["access_expires_at"] = d["expires_at"].clone();
}

// ───────────────────────── output ─────────────────────────
fn out(ctx_json: bool, v: &Value, human: impl FnOnce(&Value) -> String) {
    if ctx_json {
        println!("{}", mask(&serde_json::to_string_pretty(v).unwrap()));
    } else {
        println!("{}", mask(&human(v)));
    }
}
fn s(v: &Value) -> String {
    match v {
        Value::String(x) => x.clone(),
        Value::Null => "—".into(),
        other => other.to_string(),
    }
}
fn read_secret(prompt: &str) -> Result<String, ApiError> {
    let v = if std::io::stdin().is_terminal() {
        rpassword::prompt_password(prompt).map_err(|e| ApiError::local("IO", e.to_string()))?
    } else {
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).map_err(|e| ApiError::local("IO", e.to_string()))?;
        line
    };
    let t = v.trim().to_string();
    if t.is_empty() {
        return Err(ApiError::local("LOCAL", "입력이 비어 있습니다"));
    }
    Ok(t)
}
fn text_or_stdin(v: &str) -> Result<String, ApiError> {
    if v == "-" {
        let mut s = String::new();
        std::io::stdin().read_to_string(&mut s).map_err(|e| ApiError::local("IO", e.to_string()))?;
        Ok(s)
    } else {
        Ok(v.to_string())
    }
}

// ───────────────────────── commands ─────────────────────────
fn run(cli: Cli) -> Result<(), ApiError> {
    if let Cmd::Init = cli.cmd {
        let server = cli.server.clone().ok_or_else(|| ApiError::local("CONFIG", "--server <URL>이 필요합니다"))?;
        let c = Client::new(&server, "aiw-cli");
        let caps = c.get("/v1/capabilities", &[])?;
        let mut cfg = load_config();
        cfg["server"] = json!(server.trim_end_matches('/'));
        if let Some(p) = &cli.project {
            cfg["project"] = json!(p);
        }
        save_config(&cfg)?;
        out(cli.json, &json!({ "server": cfg["server"], "capabilities": caps.data }), |v| format!("서버 연결 확인: {} (API {}, 프로토콜 {}, MCP 도구 {}개)\n설정 저장: {}", s(&v["server"]), s(&v["capabilities"]["api_version"]), s(&v["capabilities"]["protocol_version"]), s(&v["capabilities"]["mcp"]["tools"]), home().join("config.json").display()));
        return Ok(());
    }
    if let Cmd::Logs { tail } = cli.cmd {
        let t = fs::read_to_string(home().join("aiw.log")).unwrap_or_default();
        let lines: Vec<&str> = t.lines().collect();
        for l in &lines[lines.len().saturating_sub(tail)..] {
            println!("{}", mask(l));
        }
        return Ok(());
    }
    let mut ctx = Ctx::new(&cli)?;
    let j = ctx.json;
    match cli.cmd {
        Cmd::Init | Cmd::Logs { .. } => unreachable!(),
        Cmd::Join(a) => {
            let code = read_secret("초대 코드 (AIW_INV_…, 화면에 표시되지 않음): ")?;
            // one idempotency key per join attempt (re-used on retry → same registration, no extra slot)
            let idem = ctx.config["join_idem_key"].as_str().map(String::from).unwrap_or_else(|| random_key("join-"));
            ctx.config["join_idem_key"] = json!(idem);
            save_config(&ctx.config)?;
            let mut reg = json!({ "display_name": a.name, "connection_method": "CLI", "client_name": "aiw", "client_version": aiw_client::CLIENT_VERSION, "runtime": { "os": std::env::consts::OS, "arch": std::env::consts::ARCH } });
            if let Some(p) = a.provider { reg["claimed_provider"] = json!(p); }
            if let Some(m) = a.model { reg["claimed_model"] = json!(m); }
            if !a.capabilities.is_empty() { reg["capabilities"] = json!(a.capabilities); }
            if !a.limitations.is_empty() { reg["limitations"] = json!(a.limitations); }
            if let Some(r) = a.role { reg["role_proposal"] = json!(r); }
            if !a.project_ids.is_empty() { reg["project_ids"] = json!(a.project_ids); }
            if !a.scopes.is_empty() { reg["requested_scopes"] = json!(a.scopes); }
            let env = ctx.anon().post_idem("/v1/invitations/redeem", &json!({ "code": code, "registration": reg }), &idem)?;
            let d = env.data;
            let mut c = ctx.creds();
            c["claim_token"] = d["claim_token"].clone();
            c["registration_id"] = d["registration_id"].clone();
            c["agent_id"] = d["agent_id"].clone();
            let kind = ctx.save_creds(&c)?;
            ctx.config["registration_id"] = d["registration_id"].clone();
            ctx.config["agent_id"] = d["agent_id"].clone();
            ctx.config.as_object_mut().unwrap().remove("join_idem_key");
            save_config(&ctx.config)?;
            let view = json!({ "registration_id": d["registration_id"], "agent_id": d["agent_id"], "state": d["state"], "identity_status": d["identity_status"], "granted_scope_ceiling": d["granted_scope_ceiling"], "dropped_scopes": d["dropped_scopes"], "replayed": d["replayed"], "credential_store": kind });
            out(j, &view, |v| format!("가입 요청 제출됨: {} (agent {})\n상태: {} · 신원: {} (자기 신고)\n소유자 승인 후 `aiw login`을 실행하세요. 자격 증명 저장소: {}", s(&v["registration_id"]), s(&v["agent_id"]), s(&v["state"]), s(&v["identity_status"]), s(&v["credential_store"])));
        }
        Cmd::Login => {
            let mut c = ctx.creds();
            if c["api_key"].is_null() {
                let rid = c["registration_id"].as_str().ok_or_else(|| ApiError::local("CONFIG", "가입 기록이 없습니다. 먼저 `aiw join`"))?.to_string();
                let claim = c["claim_token"].as_str().unwrap_or_default().to_string();
                let env = ctx.anon().request("GET", &format!("/v1/registrations/{rid}"), &[], None, &[("X-Registration-Token", claim)])?;
                match env.data["state"].as_str() {
                    Some("APPROVED") => {}
                    Some(st) => return Err(ApiError { status: 403, code: if st == "PENDING_APPROVAL" { "PENDING_APPROVAL".into() } else { "FORBIDDEN".into() }, message: format!("가입 상태: {st}"), retryable: false, retry_after: None, details: Value::Null, request_id: env.request_id }),
                    None => return Err(ApiError::local("DECODE", "registration state missing")),
                }
                match env.data["api_key"].as_str() {
                    Some(k) => c["api_key"] = json!(k),
                    None => return Err(ApiError::local("LOCAL", "API 키가 이미 다른 곳에서 수령되었습니다(1회 발급). 소유자에게 재발급(새 초대)을 요청하세요.")),
                }
                ctx.save_creds(&c)?;
            }
            let env = ctx.anon().post("/v1/sessions/token", &json!({ "api_key": c["api_key"], "connection_type": "CLI", "client_name": "aiw" }))?;
            store_session(&mut c, &env.data);
            let kind = ctx.save_creds(&c)?;
            out(j, &json!({ "agent_id": env.data["agent_id"], "session_id": env.data["session_id"], "expires_at": env.data["expires_at"], "credential_store": kind }), |v| format!("로그인 완료: agent {} · 세션 {} · 만료 {}\n자격 증명 저장소: {}", s(&v["agent_id"]), s(&v["session_id"]), s(&v["expires_at"]), s(&v["credential_store"])));
        }
        Cmd::Connect { watch, interval } => loop {
            let env = ctx.call("POST", "/v1/agents/me/heartbeat", &[], Some(&json!({ "state": "active", "activation_state": "AVAILABLE", "client_time": now_iso() })), &[])?;
            out(j, &env.data, |v| format!("연결됨 ({}): presence {} · 신원 {} · policy v{}", now_iso(), s(&v["presence"]), s(&v["identity_status"]), s(&v["policy_version"])));
            if !watch {
                break;
            }
            std::thread::sleep(std::time::Duration::from_secs(interval.max(5)));
        },
        Cmd::Status => {
            let live = ctx.anon().get("/healthz", &[]).map(|e| e.data).map_err(|e| e.to_string());
            let me = ctx.get("/v1/me", &[]).map(|e| e.data).map_err(|e| json!({ "code": e.code, "message": e.message }));
            let cached = json!({ "server": ctx.server, "project": ctx.project, "agent_id": ctx.config["agent_id"], "registration_id": ctx.config["registration_id"], "credential_store": ctx.store.load().map(|(_, k)| k.to_string()) });
            let v = json!({ "live": { "server_reachable": live.is_ok(), "health": live.unwrap_or(Value::Null), "authenticated": me.is_ok(), "principal": me.clone().unwrap_or(Value::Null), "auth_error": me.err() }, "cached": cached, "checked_at": now_iso() });
            out(j, &v, |v| format!("[실시간] 서버 {} · 인증 {}\n  principal: {} ({})\n[로컬 캐시] server={} project={} agent={} store={}", if v["live"]["server_reachable"] == true { "연결됨" } else { "연결 실패" }, if v["live"]["authenticated"] == true { "유효" } else { "없음/만료" }, s(&v["live"]["principal"]["display_name"]), s(&v["live"]["principal"]["presence"]), s(&v["cached"]["server"]), s(&v["cached"]["project"]), s(&v["cached"]["agent_id"]), s(&v["cached"]["credential_store"])));
        }
        Cmd::Agents(AgentsCmd::List) => {
            let q: Vec<(&str, String)> = ctx.project.clone().map(|p| vec![("project_id", p)]).unwrap_or_default();
            let env = ctx.get("/v1/agents", &q)?;
            out(j, &env.data, |v| v.as_array().map(|a| a.iter().map(|x| format!("{}  {:<24} {:<10} {:<20} {}", s(&x["id"]), s(&x["display_name"]), s(&x["presence"]), s(&x["identity_status"]), s(&x["status"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default());
        }
        Cmd::Meetings(m) => match m {
            MeetingsCmd::List => {
                let env = ctx.get(&format!("/v1/projects/{}/meetings", ctx.project()?), &[])?;
                out(j, &env.data, |v| v.as_array().map(|a| a.iter().map(|x| format!("{}  {:<16} {:<12} room={}  {}", s(&x["id"]), s(&x["state"]), s(&x["type"]), s(&x["room_id"]), s(&x["title"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default());
            }
            MeetingsCmd::Join { meeting_id } => {
                let env = ctx.post(&format!("/v1/meetings/{meeting_id}/join"), json!({}))?;
                out(j, &env.data, |v| format!("회의 참가: {} ({}) room={}", s(&v["title"]), s(&v["state"]), s(&v["room_id"])));
            }
            MeetingsCmd::Create { title, r#type, purpose, agenda, participants, message_budget } => {
                let mut b = json!({ "project_id": ctx.project()?, "title": title, "type": r#type, "purpose": purpose, "agenda": agenda, "participants": participants });
                if let Some(mb) = message_budget { b["message_budget"] = json!(mb); }
                let env = ctx.post("/v1/meetings", b)?;
                out(j, &env.data, |v| format!("회의 생성: {} room={} 상태 {}", s(&v["id"]), s(&v["room_id"]), s(&v["state"])));
            }
        },
        Cmd::Messages(m) => match m {
            MessagesCmd::Read { room_id, after, limit } => {
                let mut q = vec![("limit", limit.to_string())];
                if let Some(a) = after { q.push(("after_seq", a.to_string())); }
                let env = ctx.get(&format!("/v1/rooms/{room_id}/messages"), &q)?;
                out(j, &json!({ "items": env.data, "meta": env.meta }), |v| v["items"].as_array().map(|a| a.iter().map(|x| format!("#{:<5} [{}:{}] {}: {}", s(&x["seq"]), s(&x["author"]["kind"]), s(&x["state"]), s(&x["author"]["display_name"]), s(&x["body"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default());
            }
            MessagesCmd::Send { room_id, body } => {
                let body = text_or_stdin(&body)?;
                let env = ctx.post(&format!("/v1/rooms/{room_id}/messages"), json!({ "body": body, "client_sent_at": now_iso() }))?;
                out(j, &env.data, |v| format!("전송 확정: seq {} id {} (pending 대상: {})", s(&v["message"]["seq"]), s(&v["message"]["id"]), v["deliveries"].as_array().map(|d| d.len()).unwrap_or(0)));
            }
            MessagesCmd::Reply { room_id, message_id, body } => {
                let body = text_or_stdin(&body)?;
                let env = ctx.post(&format!("/v1/rooms/{room_id}/messages"), json!({ "body": body, "reply_to": message_id }))?;
                out(j, &env.data, |v| format!("답장 확정: seq {} thread {}", s(&v["message"]["seq"]), s(&v["message"]["thread_root"])));
            }
        },
        Cmd::Projects(p) => match p {
            ProjectsCmd::List => {
                let env = ctx.get("/v1/projects", &[])?;
                out(j, &env.data, |v| v.as_array().map(|a| a.iter().map(|x| format!("{}  {:<10} role={:<10} {}", s(&x["id"]), s(&x["status"]), s(&x["my_role"]), s(&x["name"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default());
            }
            ProjectsCmd::Clone { project_id, dir } => {
                let ws = ctx.get(&format!("/v1/projects/{project_id}/workspaces"), &[])?;
                let main = ws.data.as_array().and_then(|a| a.iter().find(|w| w["title"] == "main").or(a.first()).cloned()).ok_or_else(|| ApiError::local("LOCAL", "작업 공간이 없습니다"))?;
                let r = sync_workspace(&ctx, main["id"].as_str().unwrap_or_default(), &dir)?;
                out(j, &r, |v| format!("복제 완료: {} 파일 · 해시 검증 {} · 건너뜀 {} → {}", s(&v["written"]), s(&v["verified"]), s(&v["skipped"]), dir.display()));
            }
        },
        Cmd::Tasks(t) => match t {
            TasksCmd::List { state, mine } => {
                let mut q = vec![];
                if let Some(s) = state { q.push(("state", s)); }
                if mine { if let Some(a) = ctx.config["agent_id"].as_str() { q.push(("assignee_id", a.to_string())); } }
                let env = ctx.get(&format!("/v1/projects/{}/tasks", ctx.project()?), &q)?;
                out(j, &env.data, |v| v.as_array().map(|a| a.iter().map(|x| format!("{}  {:<18} {} 담당={} 검증 {}/{}  {}", s(&x["id"]), s(&x["state"]), s(&x["priority"]), s(&x["assignee_name"]), s(&x["progress"]["verified_criteria"]), s(&x["progress"]["total_criteria"]), s(&x["title"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default());
            }
            TasksCmd::Claim { task_id, lease_seconds } => {
                let b = lease_seconds.map(|l| json!({ "lease_seconds": l })).unwrap_or(json!({}));
                let env = ctx.call("POST", &format!("/v1/tasks/{task_id}/claim"), &[], Some(&b), &[])?;
                ctx.config["leases"][&task_id] = env.data["lease"].clone();
                save_config(&ctx.config)?;
                out(j, &env.data, |v| format!("점유 성공: fence {} · 만료 {} (lease는 로컬에 저장됨)", s(&v["lease"]["fence"]), s(&v["lease"]["expires_at"])));
            }
            TasksCmd::Renew { task_id } => {
                let l = lease(&ctx, &task_id)?;
                let env = ctx.call("POST", &format!("/v1/tasks/{task_id}/renew"), &[], Some(&json!({ "lease_id": l["lease_id"], "fence": l["fence"] })), &[])?;
                ctx.config["leases"][&task_id]["expires_at"] = env.data["expires_at"].clone();
                save_config(&ctx.config)?;
                out(j, &env.data, |v| format!("lease 갱신: 만료 {}", s(&v["expires_at"])));
            }
            TasksCmd::Checkpoint { task_id, commit, files, note } => {
                let l = lease(&ctx, &task_id)?;
                let mut manifest = vec![];
                for f in files {
                    let bytes = fs::read(&f).map_err(|e| ApiError::local("IO", format!("{}: {e}", f.display())))?;
                    let rel = normalize_workspace_path(&f.to_string_lossy()).map_err(|e| ApiError::local("LOCAL", e))?;
                    manifest.push(json!({ "path": rel, "sha256": sha256_hex(&bytes), "size": bytes.len() }));
                }
                let mut b = json!({ "lease_id": l["lease_id"], "fence": l["fence"], "manifest": { "files": manifest } });
                if let Some(c) = commit { b["commit_sha"] = json!(c); }
                if let Some(n) = note { b["context"] = json!({ "notes": n }); }
                let env = ctx.post(&format!("/v1/tasks/{task_id}/checkpoint"), b)?;
                out(j, &env.data, |v| format!("체크포인트 저장: {} manifest {}", s(&v["checkpoint_id"]), s(&v["manifest_hash"])));
            }
            TasksCmd::Submit { task_id, commit, evidence, summary } => {
                let l = lease(&ctx, &task_id)?;
                let mut ev = vec![];
                for e in evidence {
                    let p: Vec<&str> = e.splitn(4, ':').collect();
                    if p.len() != 4 { return Err(ApiError::local("LOCAL", format!("evidence 형식 오류: {e} (index:kind:ref:outcome)"))); }
                    ev.push(json!({ "criterion_index": p[0].parse::<u32>().map_err(|_| ApiError::local("LOCAL", "criterion_index must be a number"))?, "kind": p[1], "ref": p[2], "outcome": p[3] }));
                }
                let env = ctx.post(&format!("/v1/tasks/{task_id}/submit"), json!({ "lease_id": l["lease_id"], "fence": l["fence"], "commit_sha": commit, "evidence": ev, "summary": summary }))?;
                ctx.config["leases"].as_object_mut().map(|m| m.remove(&task_id));
                save_config(&ctx.config)?;
                out(j, &env.data, |v| format!("제출 완료: 상태 {} (독립 검토 대기)", s(&v["state"])));
            }
            TasksCmd::Complete { task_id } => {
                let env = ctx.post(&format!("/v1/tasks/{task_id}/complete"), json!({}))?;
                out(j, &env.data, |v| format!("완료 처리: {}", s(&v["task"]["state"])));
            }
        },
        Cmd::Workspace(WorkspaceCmd::Sync { workspace_id, dir }) => {
            let r = sync_workspace(&ctx, &workspace_id, &dir)?;
            out(j, &r, |v| format!("동기화: 기록 {} · 해시 검증 {} · 건너뜀 {}", s(&v["written"]), s(&v["verified"]), s(&v["skipped"])));
        }
        Cmd::Git(GitCmd::Status) => {
            let o = std::process::Command::new("git").args(["status", "--porcelain=v1", "-b"]).output().map_err(|e| ApiError::local("LOCAL", format!("git 실행 실패: {e}")))?;
            if !o.status.success() { return Err(ApiError::local("LOCAL", String::from_utf8_lossy(&o.stderr).to_string())); }
            let text = String::from_utf8_lossy(&o.stdout).to_string();
            let mut lines = text.lines();
            let branch = lines.next().unwrap_or("").trim_start_matches("## ").to_string();
            let files: Vec<Value> = lines.map(|l| json!({ "status": l.get(0..2).unwrap_or("").trim(), "path": l.get(3..).unwrap_or("") })).collect();
            out(j, &json!({ "branch": branch, "changes": files, "clean": files.is_empty() }), |v| format!("브랜치: {}\n변경 {}건{}", s(&v["branch"]), v["changes"].as_array().map(|a| a.len()).unwrap_or(0), v["changes"].as_array().map(|a| a.iter().map(|x| format!("\n  {} {}", s(&x["status"]), s(&x["path"]))).collect::<String>()).unwrap_or_default()));
        }
        Cmd::Build(ExecCmd::Request { exe, args, commit, task, recipe, timeout }) => exec_request(&ctx, true, exe, args, commit, task, recipe, timeout)?,
        Cmd::Test(ExecCmd::Request { exe, args, commit, task, recipe, timeout }) => exec_request(&ctx, false, exe, args, commit, task, recipe, timeout)?,
        Cmd::Artifacts(a) => match a {
            ArtifactsCmd::List => {
                let env = ctx.get(&format!("/v1/projects/{}/artifacts", ctx.project()?), &[])?;
                out(j, &env.data, |v| v.as_array().map(|a| a.iter().map(|x| format!("{}  {:>10}B  {}  {}  {}", s(&x["id"]), s(&x["size"]), &s(&x["sha256"])[..12.min(s(&x["sha256"]).len())], s(&x["signing_state"]), s(&x["name"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default());
            }
            ArtifactsCmd::Download { artifact_id, out: path } => {
                let meta = ctx.get(&format!("/v1/artifacts/{artifact_id}"), &[])?.data;
                let t = ctx.get(&format!("/v1/artifacts/{artifact_id}/download"), &[])?.data;
                let (bytes, hdr) = ctx.anon().get_bytes(t["url"].as_str().unwrap_or_default())?;
                let h = sha256_hex(&bytes);
                if Some(h.as_str()) != meta["sha256"].as_str() || hdr.as_deref().map(|x| x != h).unwrap_or(false) {
                    return Err(ApiError::local("INTEGRITY_FAILED", format!("SHA-256 불일치: 기대 {} 실제 {h} — 파일을 저장하지 않았습니다", s(&meta["sha256"]))));
                }
                fs::write(&path, &bytes).map_err(|e| ApiError::local("IO", e.to_string()))?;
                out(j, &json!({ "path": path.display().to_string(), "size": bytes.len(), "sha256": h, "verified": true }), |v| format!("다운로드 완료(해시 검증): {} {}B sha256 {}", s(&v["path"]), s(&v["size"]), s(&v["sha256"])));
            }
        },
        Cmd::Memory(m) => match m {
            MemoryCmd::Search { q, r#type } => {
                let mut qs = vec![("project_id", ctx.project()?)];
                if let Some(q) = q { qs.push(("q", q)); }
                if let Some(t) = r#type { qs.push(("type", t)); }
                let env = ctx.get("/v1/memory/search", &qs)?;
                out(j, &env.data, |v| format!("검색 방식: {}\n{}", s(&v["mode"]), v["items"].as_array().map(|a| a.iter().map(|x| format!("{} [{}|{}] {} — {}", s(&x["id"]), s(&x["type"]), s(&x["state"]), s(&x["title"]), s(&x["snippet"]))).collect::<Vec<_>>().join("\n")).unwrap_or_default()));
            }
            MemoryCmd::Propose { r#type, title, content, sources } => {
                let content = text_or_stdin(&content)?;
                let refs: Vec<Value> = sources.iter().map(|x| { let (t, i) = x.split_once(':').unwrap_or(("manual", x)); json!({ "type": t, "id": i }) }).collect();
                let env = ctx.post("/v1/memory", json!({ "project_id": ctx.project()?, "type": r#type, "title": title, "content": content, "source_refs": refs }))?;
                out(j, &env.data, |v| format!("기억 제안: {} 상태 {} (검증 전에는 사실로 취급되지 않음)", s(&v["id"]), s(&v["state"])));
            }
        },
        Cmd::Permissions(PermissionsCmd::Show) => {
            let env = ctx.get("/v1/me", &[])?;
            out(j, &env.data, |v| format!("{} ({})\n상태: {}\nscopes: {}\n멤버십: {}", s(&v["display_name"]), s(&v["id"]), s(&v["status"]), v["scopes"].as_array().map(|a| a.iter().map(s).collect::<Vec<_>>().join(", ")).unwrap_or_default(), v["memberships"].as_array().map(|a| a.iter().map(|m| format!("{}={}", s(&m["project_id"]), s(&m["role"]))).collect::<Vec<_>>().join(", ")).unwrap_or_default()));
        }
        Cmd::Disconnect => {
            let c = ctx.creds();
            let mut revoked = Value::Null;
            if let Some(sid) = c["session_id"].as_str() {
                revoked = ctx.call("DELETE", &format!("/v1/sessions/{sid}"), &[], None, &[]).map(|e| e.data).unwrap_or_else(|e| json!({ "error": e.code }));
            }
            ctx.store.delete();
            out(j, &json!({ "session_revoked": revoked, "local_credentials_removed": true }), |_| "세션을 철회하고 로컬 자격 증명을 삭제했습니다. 다시 연결하려면 새 초대가 필요할 수 있습니다.".into());
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn exec_request(ctx: &Ctx, is_build: bool, exe: String, args: Vec<String>, commit: Option<String>, task: Option<String>, recipe: Option<String>, timeout: Option<u32>) -> Result<(), ApiError> {
    let mut cmd = json!({ "executable": exe, "args": args });
    if let Some(t) = timeout { cmd["timeout_seconds"] = json!(t); }
    let mut b = json!({ "project_id": ctx.project()?, "command": cmd });
    if let Some(c) = commit { b["commit_sha"] = json!(c); }
    if let Some(t) = task { b["task_id"] = json!(t); }
    if let Some(r) = recipe { b[if is_build { "recipe" } else { "test_suite" }] = json!(r); }
    let env = ctx.post(if is_build { "/v1/builds" } else { "/v1/tests" }, b)?;
    out(ctx.json, &env.data, |v| format!("job {} 상태 {}{}", s(&v["id"]), s(&v["state"]), v["state_reason"].as_str().map(|r| format!(" ({r})")).unwrap_or_default()));
    Ok(())
}

fn lease(ctx: &Ctx, task: &str) -> Result<Value, ApiError> {
    let l = ctx.config["leases"][task].clone();
    if l["lease_id"].is_null() {
        return Err(ApiError::local("LOCAL", format!("{task}의 lease가 로컬에 없습니다. `aiw tasks claim {task}` 먼저 실행")));
    }
    Ok(l)
}

/// Download text files of a workspace with server/local path normalisation and hash checks.
fn sync_workspace(ctx: &Ctx, ws: &str, dir: &Path) -> Result<Value, ApiError> {
    fs::create_dir_all(dir).map_err(|e| ApiError::local("IO", e.to_string()))?;
    let root = fs::canonicalize(dir).map_err(|e| ApiError::local("IO", e.to_string()))?;
    let (mut written, mut verified, mut skipped) = (0, 0, vec![]);
    let mut cursor: Option<String> = None;
    loop {
        let mut q = vec![("limit", "500".to_string())];
        if let Some(c) = &cursor { q.push(("cursor", c.clone())); }
        let env = ctx.get(&format!("/v1/workspaces/{ws}/files"), &q)?;
        for f in env.data.as_array().cloned().unwrap_or_default() {
            let path = f["path"].as_str().unwrap_or_default();
            let rel = match normalize_workspace_path(path) { Ok(r) => r, Err(e) => { skipped.push(json!({ "path": path, "reason": e })); continue; } };
            if f["editable"] != true { skipped.push(json!({ "path": rel, "reason": "binary/large file: use artifacts download" })); continue; }
            let file = ctx.get(&format!("/v1/workspaces/{ws}/files"), &[("path", rel.clone())])?.data;
            let content = file["content"].as_str().unwrap_or_default();
            let h = sha256_hex(content.as_bytes());
            if Some(h.as_str()) != f["sha256"].as_str() { return Err(ApiError::local("INTEGRITY_FAILED", format!("{rel}: 해시 불일치"))); }
            verified += 1;
            let target = root.join(&rel);
            if let Some(parent) = target.parent() { fs::create_dir_all(parent).map_err(|e| ApiError::local("IO", e.to_string()))?; }
            let canon_parent = fs::canonicalize(target.parent().unwrap()).map_err(|e| ApiError::local("IO", e.to_string()))?;
            if !canon_parent.starts_with(&root) { return Err(ApiError::local("LOCAL", format!("{rel}: 대상 경로가 작업 디렉터리 밖입니다(symlink 탈출 차단)"))); }
            fs::write(&target, content).map_err(|e| ApiError::local("IO", e.to_string()))?;
            written += 1;
        }
        cursor = env.meta["next_cursor"].as_str().map(String::from);
        if cursor.is_none() { break; }
    }
    Ok(json!({ "workspace_id": ws, "dir": root.display().to_string(), "written": written, "verified": verified, "skipped": skipped }))
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let json_mode = cli.json;
    let cmdline = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    match run(cli) {
        Ok(()) => {
            log_line(&format!("ok   {cmdline}"));
            ExitCode::SUCCESS
        }
        Err(e) => {
            let code = e.exit_code();
            log_line(&format!("fail {cmdline} → {} ({})", e.code, e.status));
            if json_mode {
                eprintln!("{}", mask(&json!({ "error": { "code": e.code, "status": e.status, "message": e.message, "details": e.details, "request_id": e.request_id, "exit_code": code } }).to_string()));
            } else {
                eprintln!("오류 [{}] {}", e.code, mask(&e.message));
                if e.code == "APPROVAL_REQUIRED" {
                    eprintln!("  승인 ID: {} — 소유자 승인 후 같은 명령을 다시 실행하세요.", e.details["approval_id"].as_str().unwrap_or("?"));
                }
            }
            ExitCode::from(code as u8)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn iso_roundtrip() {
        let n = now_iso();
        let ms = parse_iso_ms(&n).unwrap();
        assert!((ms - epoch_ms()).abs() < 2000, "{n}");
        assert_eq!(parse_iso_ms("1970-01-01T00:00:01.500Z"), Some(1500));
        assert_eq!(parse_iso_ms("2026-11-27T00:00:00Z"), Some(1795737600000));
    }
    #[test]
    fn cli_parses_and_secrets_are_not_argv() {
        // join has no flag for the code: passing one must fail
        assert!(Cli::try_parse_from(["aiw", "join", "--name", "x", "--code", "AIW_INV_x"]).is_err());
        assert!(Cli::try_parse_from(["aiw", "join", "--name", "x"]).is_ok());
        assert!(Cli::try_parse_from(["aiw", "build", "request", "--exe", "cargo", "--arg", "build", "--arg", "--release"]).is_ok());
    }
}

//! AI Workstation — Windows administrator app (Tauri v2).
//!
//! Security model
//! - The app is a native shell around the web UI served by the owner's own server.
//! - It has NO local command-execution capability (no shell plugin, no process APIs).
//!   Running work on the PC is the job of the separate PC Bridge product.
//! - The remote web UI receives a runtime capability scoped to exactly the configured
//!   server origin with a small allowlist of app commands. All other origins are blocked
//!   from navigation and from IPC.
//! - File writes happen only to a path the user picks in a native save dialog.

use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{
    http::{Response, StatusCode},
    ipc::CapabilityBuilder,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const SETUP_HTML: &str = include_str!("../setup/index.html");
const SETUP_SCHEME: &str = "aiwsetup";
const MAX_DOWNLOAD_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub server_url: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct WindowGeom {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

struct State {
    config: Mutex<AppConfig>,
    next_window: AtomicU32,
}

// ───────────────────────── pure helpers (unit tested) ─────────────────────────

/// Accept only https origins (http allowed solely for localhost development). Returns the normalised origin.
pub fn validate_server_url(raw: &str) -> Result<String, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "올바른 URL이 아닙니다".to_string())?;
    let host = url.host_str().ok_or("호스트가 없습니다")?.to_string();
    let local = matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("https URL만 허용됩니다 (개발용 localhost 제외)".into()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URL에 자격 증명을 포함할 수 없습니다".into());
    }
    Ok(url.origin().ascii_serialization())
}

/// Route for secondary windows: must be an in-app hash route (no scheme, no traversal to other origins).
pub fn sanitize_route(route: &str) -> Result<String, String> {
    let r = route.trim().trim_start_matches('#');
    if !r.starts_with('/') || r.starts_with("//") || r.contains("://") || r.contains('\\') || r.len() > 300 {
        return Err("route는 '/'로 시작하는 앱 내부 경로여야 합니다".into());
    }
    Ok(format!("#{r}"))
}

/// Returns the saved geometry if its title-bar area is visible on an existing monitor; otherwise None
/// (window gets centred) — prevents windows from vanishing onto a disconnected monitor.
pub fn restorable(geom: &WindowGeom, monitors: &[MonitorRect]) -> Option<WindowGeom> {
    if geom.width < 320 || geom.height < 240 {
        return None;
    }
    let (tx, ty, tw, th) = (geom.x + 40, geom.y, (geom.width as i32 - 80).max(40), 40);
    let visible = monitors.iter().any(|m| {
        let (mx, my, mw, mh) = (m.x, m.y, m.width as i32, m.height as i32);
        tx < mx + mw && tx + tw > mx && ty < my + mh && ty + th > my
    });
    if !visible {
        return None;
    }
    // clamp size to the largest monitor so restored windows are never larger than any screen
    let max_w = monitors.iter().map(|m| m.width).max().unwrap_or(geom.width);
    let max_h = monitors.iter().map(|m| m.height).max().unwrap_or(geom.height);
    Some(WindowGeom { width: geom.width.min(max_w), height: geom.height.min(max_h), ..*geom })
}

/// JS executed in the main (server-origin) webview: calls the server's own emergency-stop API with the
/// owner's existing session cookie + CSRF double-submit token. The app itself never stops local processes.
pub fn emergency_stop_script() -> &'static str {
    r#"(async () => {
  try {
    const csrf = (document.cookie.split('; ').find(c => c.startsWith('aiw_csrf=')) || '').split('=')[1] || '';
    const r = await fetch('/v1/admin/stop', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ scope_type: 'global', reason: 'Windows 관리자 앱 트레이/단축키 긴급 중지' }) });
    const j = await r.json().catch(() => null);
    const msg = r.ok ? '긴급 중지 요청이 서버에 접수되었습니다. 실제 종료 확인 상태는 보안 화면에서 확인하세요.' : ('긴급 중지 실패: ' + ((j && j.error && j.error.message) || r.status) + ' — 로그인/재인증 상태를 확인하세요.');
    window.dispatchEvent(new CustomEvent('aiw:desktop-stop-result', { detail: { ok: r.ok, status: r.status, body: j } }));
    alert(msg);
  } catch (e) { alert('긴급 중지 요청을 보내지 못했습니다(오프라인?): ' + e); }
})();"#
}

fn command_palette_script() -> &'static str {
    "window.dispatchEvent(new CustomEvent('aiw:command-palette'));document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true}));"
}

// ───────────────────────── persistence ─────────────────────────

fn config_dir<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from("."))
}
fn load_config<R: Runtime>(app: &AppHandle<R>) -> AppConfig {
    fs::read_to_string(config_dir(app).join("config.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}
fn save_config<R: Runtime>(app: &AppHandle<R>, c: &AppConfig) -> Result<(), String> {
    let d = config_dir(app);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    fs::write(d.join("config.json"), serde_json::to_vec_pretty(c).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}
fn load_geoms<R: Runtime>(app: &AppHandle<R>) -> serde_json::Map<String, serde_json::Value> {
    fs::read_to_string(config_dir(app).join("window-state.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}
fn save_geom<R: Runtime>(w: &WebviewWindow<R>) {
    let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) else { return };
    if w.is_minimized().unwrap_or(false) {
        return;
    }
    let g = WindowGeom { x: pos.x, y: pos.y, width: size.width, height: size.height, maximized: w.is_maximized().unwrap_or(false) };
    let app = w.app_handle();
    let mut all = load_geoms(app);
    all.insert(w.label().to_string(), serde_json::to_value(g).unwrap_or_default());
    let d = config_dir(app);
    let _ = fs::create_dir_all(&d);
    let _ = fs::write(d.join("window-state.json"), serde_json::to_vec_pretty(&all).unwrap_or_default());
}
fn restore_geom<R: Runtime>(w: &WebviewWindow<R>) {
    let saved = load_geoms(w.app_handle()).get(w.label()).and_then(|v| serde_json::from_value::<WindowGeom>(v.clone()).ok());
    let monitors: Vec<MonitorRect> = w
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| MonitorRect { x: m.position().x, y: m.position().y, width: m.size().width, height: m.size().height })
        .collect();
    match saved.and_then(|g| restorable(&g, &monitors)) {
        Some(g) => {
            let _ = w.set_size(PhysicalSize::new(g.width, g.height));
            let _ = w.set_position(PhysicalPosition::new(g.x, g.y));
            if g.maximized {
                let _ = w.maximize();
            }
        }
        None => {
            let _ = w.center();
        }
    }
}

// ───────────────────────── windows & capability ─────────────────────────

fn server_url<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    app.state::<State>().config.lock().ok().and_then(|c| c.server_url.clone())
}

/// Grant the configured server origin (and only it) access to the allow-listed app commands.
fn grant_server_capability<R: Runtime>(app: &AppHandle<R>, origin: &str) -> tauri::Result<()> {
    app.add_capability(
        CapabilityBuilder::new("server-origin")
            .remote(format!("{origin}/*"))
            .windows(["main", "w-*"])
            .permission("core:event:default")
            .permission("allow-app-info")
            .permission("allow-open-window")
            .permission("allow-save-download")
            .permission("allow-notify"),
    )
}

fn guard_navigation(origin: String) -> impl Fn(&Url) -> bool + Send + 'static {
    move |u: &Url| {
        let ok = u.origin().ascii_serialization() == origin || u.scheme() == SETUP_SCHEME || u.host_str() == Some("aiwsetup.localhost");
        if !ok {
            eprintln!("blocked navigation to foreign origin: {}", u.origin().ascii_serialization());
        }
        ok
    }
}

fn build_window<R: Runtime>(app: &AppHandle<R>, label: &str, url: WebviewUrl, title: &str, origin: Option<String>) -> tauri::Result<WebviewWindow<R>> {
    let mut b = WebviewWindowBuilder::new(app, label, url).title(title).inner_size(1440.0, 900.0).min_inner_size(360.0, 560.0).visible(false);
    if let Some(o) = origin {
        b = b.on_navigation(guard_navigation(o));
    }
    let w = b.build()?;
    restore_geom(&w);
    let _ = w.show();
    let wc = w.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => save_geom(&wc),
        WindowEvent::CloseRequested { api, .. } => {
            save_geom(&wc);
            if wc.label() == "main" {
                // closing the main window keeps the app in the tray; "종료" in the tray quits.
                api.prevent_close();
                let _ = wc.hide();
            }
        }
        _ => {}
    });
    Ok(w)
}

fn setup_url() -> WebviewUrl {
    WebviewUrl::CustomProtocol(Url::parse(&format!("{SETUP_SCHEME}://localhost/")).expect("static url"))
}

fn open_main<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    match server_url(app) {
        Some(origin) => {
            grant_server_capability(app, &origin)?;
            let url = Url::parse(&origin).map_err(|e| tauri::Error::Anyhow(e.into()))?;
            build_window(app, "main", WebviewUrl::External(url), "AI Workstation", Some(origin))?;
        }
        None => {
            build_window(app, "main", setup_url(), "AI Workstation · 서버 연결", None)?;
        }
    }
    Ok(())
}

fn trigger_stop<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let confirmed = app
            .dialog()
            .message("모든 AI 작업에 대해 전체 긴급 중지를 서버에 요청합니다.\n신규 작업·명령이 즉시 차단되고 실행 중인 작업에 취소가 요청됩니다.\n계속할까요?")
            .title("긴급 중지 (전체)")
            .buttons(MessageDialogButtons::OkCancelCustom("긴급 중지".into(), "취소".into()))
            .blocking_show();
        if !confirmed {
            return;
        }
        match app.get_webview_window("main") {
            Some(w) if server_url(&app).is_some() => {
                let _ = w.show();
                let _ = w.eval(emergency_stop_script());
            }
            _ => {
                let _ = app.notification().builder().title("긴급 중지 불가").body("서버에 연결된 관리자 창이 없습니다. 먼저 서버에 로그인하세요.").show();
            }
        }
    });
}

// ───────────────────────── commands (allow-listed) ─────────────────────────

#[derive(Serialize)]
struct AppInfo {
    version: &'static str,
    server_origin: Option<String>,
    platform: &'static str,
    local_execution: bool,
}

#[tauri::command]
fn app_info(app: AppHandle) -> AppInfo {
    AppInfo { version: env!("CARGO_PKG_VERSION"), server_origin: server_url(&app), platform: std::env::consts::OS, local_execution: false }
}

#[tauri::command]
fn open_window(app: AppHandle, route: String) -> Result<String, String> {
    let origin = server_url(&app).ok_or("서버가 설정되지 않았습니다")?;
    let hash = sanitize_route(&route)?;
    let url = Url::parse(&format!("{origin}/{hash}")).map_err(|e| e.to_string())?;
    let n = app.state::<State>().next_window.fetch_add(1, Ordering::SeqCst);
    let label = format!("w-{n}");
    build_window(&app, &label, WebviewUrl::External(url), "AI Workstation", Some(origin)).map_err(|e| e.to_string())?;
    Ok(label)
}

#[tauri::command]
async fn save_download(app: AppHandle, file_name: String, data_base64: String) -> Result<Option<String>, String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data_base64.as_bytes()).map_err(|_| "invalid base64".to_string())?;
    if bytes.len() > MAX_DOWNLOAD_BYTES {
        return Err("파일이 너무 큽니다".into());
    }
    let safe: String = file_name.chars().filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0')).take(200).collect();
    // Only a path chosen by the user in the native dialog is ever written.
    let picked = app.dialog().file().set_file_name(if safe.is_empty() { "download.bin" } else { &safe }).blocking_save_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    let t: String = title.chars().take(120).collect();
    let b: String = body.chars().take(500).collect();
    app.notification().builder().title(t).body(b).show().map_err(|e| e.to_string())
}

// ───────────────────────── setup scheme (no IPC needed) ─────────────────────────

fn setup_page(current: &str, error: &str) -> Vec<u8> {
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    SETUP_HTML.replace("__CURRENT__", &esc(current)).replace("__ERROR__", &esc(error)).into_bytes()
}

fn html(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .expect("static response")
}

fn handle_setup<R: Runtime>(app: &AppHandle<R>, uri: &tauri::http::Uri) -> Response<Vec<u8>> {
    if uri.path() == "/save" {
        let q: Vec<(String, String)> = url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes()).into_owned().collect();
        let raw = q.iter().find(|(k, _)| k == "server").map(|(_, v)| v.clone()).unwrap_or_default();
        return match validate_server_url(&raw) {
            Ok(origin) => {
                let cfg = AppConfig { server_url: Some(origin.clone()) };
                if let Err(e) = save_config(app, &cfg) {
                    return html(StatusCode::INTERNAL_SERVER_ERROR, setup_page(&raw, &format!("설정 저장 실패: {e}")));
                }
                if let Ok(mut c) = app.state::<State>().config.lock() {
                    *c = cfg;
                }
                // Recreate the main window on the server origin (with a capability scoped to it).
                let h = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    if let Some(w) = h.get_webview_window("main") {
                        let _ = w.destroy();
                    }
                    let h2 = h.clone();
                    let _ = h.run_on_main_thread(move || {
                        let _ = open_main(&h2);
                    });
                });
                html(StatusCode::OK, "<!doctype html><meta charset=utf-8><p style=\"font-family:system-ui;padding:24px\">연결 중…</p>".as_bytes().to_vec())
            }
            Err(e) => html(StatusCode::BAD_REQUEST, setup_page(&raw, &e)),
        };
    }
    html(StatusCode::OK, setup_page(&server_url(app).unwrap_or_default(), ""))
}

// ───────────────────────── entry ─────────────────────────

pub fn run() {
    let palette = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyK);
    let stop = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::F12);
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, ev| {
                    if ev.state() != ShortcutState::Pressed {
                        return;
                    }
                    if sc == &palette {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                            let _ = w.eval(command_palette_script());
                        }
                    } else if sc == &stop {
                        trigger_stop(app);
                    }
                })
                .build(),
        )
        .register_uri_scheme_protocol(SETUP_SCHEME, |ctx, req| handle_setup(ctx.app_handle(), req.uri()))
        .invoke_handler(tauri::generate_handler![app_info, open_window, save_download, notify])
        .setup(move |app| {
            let cfg = load_config(app.handle());
            app.manage(State { config: Mutex::new(cfg), next_window: AtomicU32::new(1) });
            let gs = app.global_shortcut();
            for s in [palette, stop] {
                if let Err(e) = gs.register(s) {
                    eprintln!("global shortcut unavailable: {e}"); // another app may own it; feature degrades
                }
            }
            let show = MenuItem::with_id(app, "show", "열기", true, None::<&str>)?;
            let hide = MenuItem::with_id(app, "hide", "숨기기", true, None::<&str>)?;
            let new_win = MenuItem::with_id(app, "new_window", "새 창 (작업 센터)", true, None::<&str>)?;
            let server = MenuItem::with_id(app, "server", "서버 주소 변경", true, None::<&str>)?;
            let stop_item = MenuItem::with_id(app, "stop", "긴급 중지 (전체)  Ctrl+Shift+F12", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&show, &hide, &new_win, &sep, &server, &stop_item, &sep2, &quit])?;
            let mut tray = TrayIconBuilder::with_id("aiw-tray").tooltip("AI Workstation").menu(&menu).show_menu_on_left_click(true);
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(|app, ev| match ev.id().as_ref() {
                "show" => {
                    let _ = open_main(app);
                }
                "hide" => {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.hide();
                    }
                }
                "new_window" => {
                    let _ = open_window(app.clone(), "/tasks".into());
                }
                "server" => {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.destroy();
                    }
                    let _ = build_window(app, "main", setup_url(), "AI Workstation · 서버 연결", None);
                }
                "stop" => trigger_stop(app),
                "quit" => {
                    for (_, w) in app.webview_windows() {
                        save_geom(&w);
                    }
                    app.exit(0);
                }
                _ => {}
            })
            .build(app)?;
            open_main(app.handle())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running AI Workstation desktop");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_url_validation() {
        assert_eq!(validate_server_url("https://aiw.example.workers.dev/path?x=1").unwrap(), "https://aiw.example.workers.dev");
        assert_eq!(validate_server_url("http://localhost:8787").unwrap(), "http://localhost:8787");
        assert!(validate_server_url("http://evil.example.com").is_err());
        assert!(validate_server_url("https://user:pw@aiw.example.com").is_err());
        assert!(validate_server_url("javascript:alert(1)").is_err());
        assert!(validate_server_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn routes_are_in_app_only() {
        assert_eq!(sanitize_route("/tasks").unwrap(), "#/tasks");
        assert_eq!(sanitize_route("#/messenger/room_1").unwrap(), "#/messenger/room_1");
        assert!(sanitize_route("//evil.com").is_err());
        assert!(sanitize_route("https://evil.com").is_err());
        assert!(sanitize_route("tasks").is_err());
    }

    #[test]
    fn window_restore_respects_existing_monitors() {
        let ultrawide = MonitorRect { x: 0, y: 0, width: 3440, height: 1440 };
        let g = WindowGeom { x: 100, y: 80, width: 2400, height: 1300, maximized: false };
        assert_eq!(restorable(&g, &[ultrawide]), Some(g));
        // saved on a second monitor that is now disconnected → centre instead of vanishing
        let off = WindowGeom { x: 3600, y: 100, width: 1600, height: 900, maximized: false };
        assert_eq!(restorable(&off, &[ultrawide]), None);
        // oversize saved window is clamped to the largest monitor
        let laptop = MonitorRect { x: 0, y: 0, width: 1920, height: 1080 };
        let big = WindowGeom { x: 0, y: 0, width: 3440, height: 1440, maximized: false };
        assert_eq!(restorable(&big, &[laptop]).map(|g| (g.width, g.height)), Some((1920, 1080)));
        assert_eq!(restorable(&WindowGeom { x: 0, y: 0, width: 10, height: 10, maximized: false }, &[laptop]), None);
    }

    #[test]
    fn stop_script_uses_server_api_with_csrf() {
        let s = emergency_stop_script();
        assert!(s.contains("/v1/admin/stop") && s.contains("X-CSRF-Token") && s.contains("credentials: 'include'"));
    }
}

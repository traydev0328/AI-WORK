fn main() {
    // Generate `allow-<command>` permissions for exactly these app commands (strict IPC allowlist).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["app_info", "open_window", "save_download", "notify"]),
    ))
    .expect("failed to run tauri-build");
}

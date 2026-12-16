// The app's commands get permissions of their own (allow-<command>), so a
// capability names which page may call which: the bundled connect page calls
// servers, connect and forget; a lasso server's page only desktop-info,
// switch-server and notify (lib.rs, `grant`).
fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "servers",
            "connect",
            "forget",
            "desktop_info",
            "switch_server",
            "notify",
        ]),
    ))
    .expect("tauri build");
}

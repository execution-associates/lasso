// Lasso, the desktop app: one window on a lasso server. The server serves the
// whole UI; the app adds what a browser tab cannot: it stays running in the
// tray with its window closed, raises the Inbox as native notifications,
// opens lasso:// links, and updates itself.
//
// The page the window shows is remote, so what it may ask of the app is held
// to the server the person chose: a capability added at runtime for that one
// origin grants notifications and this app's two page commands, nothing else.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{Menu, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WindowEvent};
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[cfg(target_os = "macos")]
mod mac_notify;

const MAIN: &str = "main";
/// How many servers the connect page offers again.
const RECENT: usize = 8;

/// What the app remembers between launches, in its config folder.
#[derive(Default, Serialize, Deserialize, Clone)]
struct Saved {
    /// The server the window opens, its origin and nothing more.
    current: Option<String>,
    /// Servers connected to before, newest first.
    recent: Vec<String>,
}

struct State {
    saved: Mutex<Saved>,
    file: PathBuf,
    /// The origins a remote capability was added for this run.
    granted: Mutex<Vec<String>>,
}

impl State {
    fn load(file: PathBuf) -> Self {
        let saved = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        State {
            saved: Mutex::new(saved),
            file,
            granted: Mutex::new(Vec::new()),
        }
    }

    fn store(&self, saved: &Saved) {
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(bytes) = serde_json::to_vec_pretty(saved) {
            let _ = std::fs::write(&self.file, bytes);
        }
    }
}

/// A server's origin from what the person typed: `lasso.example.com`,
/// `http://127.0.0.1:8390/agent/t1`. Plain http only for a loopback or
/// tailnet address; anything else must be https.
fn origin_of(input: &str) -> Result<Url, String> {
    let input = input.trim();
    if input.is_empty() {
        return Err("Type the address of a lasso.".into());
    }
    let with_scheme = if input.contains("://") {
        input.to_string()
    } else {
        format!("https://{input}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| format!("{input} is not an address."))?;
    let host = url
        .host_str()
        .ok_or_else(|| format!("{input} has no host."))?;
    match url.scheme() {
        "https" => {}
        "http" if plain_http_ok(host) => {}
        "http" => return Err("Use https:// for a lasso that is not on this machine.".into()),
        other => return Err(format!("{other}:// is not a web address.")),
    }
    let mut origin = Url::parse(&url.origin().ascii_serialization())
        .map_err(|_| format!("{input} is not an address."))?;
    origin.set_path("/");
    Ok(origin)
}

/// Loopback, a .local name, or a tailnet address (100.64.0.0/10, *.ts.net).
fn plain_http_ok(host: &str) -> bool {
    if host == "localhost" || host.ends_with(".local") || host.ends_with(".ts.net") {
        return true;
    }
    match host.trim_matches(['[', ']']).parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => {
            ip.is_loopback() || (ip.octets()[0] == 100 && (ip.octets()[1] & 0xC0) == 64)
        }
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => false,
    }
}

/// The bundled connect page's own address.
fn connect_url(pick: bool) -> Url {
    let base = if cfg!(windows) {
        "http://tauri.localhost/index.html"
    } else {
        "tauri://localhost/index.html"
    };
    let mut url = Url::parse(base).expect("a fixed address");
    if pick {
        url.set_query(Some("pick"));
    }
    url
}

/// Lets the page from this origin, and only it, raise notifications and call
/// the page commands. Added once per origin per run.
fn grant(app: &AppHandle, origin: &Url) -> Result<(), String> {
    let state = app.state::<State>();
    let key = origin.as_str().to_string();
    let mut granted = state.granted.lock().unwrap();
    if granted.contains(&key) {
        return Ok(());
    }
    let pattern = format!("{}*", origin.as_str());
    let capability = CapabilityBuilder::new(format!("server-{}", granted.len()))
        .remote(pattern)
        .window(MAIN)
        .permission("notification:default")
        .permission("allow-desktop-info")
        .permission("allow-switch-server")
        .permission("allow-notify");
    app.add_capability(capability).map_err(|e| e.to_string())?;
    granted.push(key);
    Ok(())
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

fn show(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Opens `path` on the current server, or the connect page when there is none.
pub(crate) fn open_path(app: &AppHandle, path: &str) {
    let current = app.state::<State>().saved.lock().unwrap().current.clone();
    let Some(window) = main_window(app) else {
        return;
    };
    let target = current
        .and_then(|origin| Url::parse(&origin).ok())
        .map(|origin| on_server(&origin, path))
        .unwrap_or_else(|| connect_url(false));
    let _ = window.navigate(target);
    show(app);
}

/// `path` on `origin`, never anywhere else: a link (`lasso:https://…`,
/// `lasso:/\\host`, `lasso:javascript:…`) must not take the window, which has
/// no address bar, to another site. Anything that is not a plain path on the
/// server opens the server's root.
fn on_server(origin: &Url, path: &str) -> Url {
    let path = path.trim_start_matches('/');
    let before_query = path.split(['?', '#']).next().unwrap_or("");
    if before_query.contains([':', '\\']) || path.starts_with("//") {
        return origin.clone();
    }
    match origin.join(path) {
        Ok(target)
            if target.origin() == origin.origin()
                && matches!(target.scheme(), "http" | "https") =>
        {
            target
        }
        _ => origin.clone(),
    }
}

/// The connect page's view of what is saved.
#[tauri::command]
fn servers(state: tauri::State<State>) -> Saved {
    state.saved.lock().unwrap().clone()
}

/// Opens a lasso: checks the address, remembers it, lets its page talk to the
/// app, and takes the window there.
#[tauri::command]
fn connect(app: AppHandle, address: String) -> Result<String, String> {
    let origin = origin_of(&address)?;
    let state = app.state::<State>();
    let saved = {
        let mut saved = state.saved.lock().unwrap();
        let key = origin.as_str().to_string();
        saved.current = Some(key.clone());
        saved.recent.retain(|one| one != &key);
        saved.recent.insert(0, key);
        saved.recent.truncate(RECENT);
        saved.clone()
    };
    state.store(&saved);
    grant(&app, &origin)?;
    if let Some(window) = main_window(&app) {
        window.navigate(origin.clone()).map_err(|e| e.to_string())?;
    }
    Ok(origin.to_string())
}

/// Forgets a server the connect page offered.
#[tauri::command]
fn forget(state: tauri::State<State>, address: String) -> Saved {
    let saved = {
        let mut saved = state.saved.lock().unwrap();
        saved.recent.retain(|one| one != &address);
        if saved.current.as_deref() == Some(address.as_str()) {
            saved.current = None;
        }
        saved.clone()
    };
    state.store(&saved);
    saved
}

#[derive(Serialize)]
struct Info {
    version: String,
    platform: &'static str,
}

/// Tells the lasso page it runs in the desktop app, and which.
#[tauri::command]
fn desktop_info(app: AppHandle) -> Info {
    Info {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS,
    }
}

/// Raises one notification for the page; a click opens `url` on the server.
/// macOS gets it through UserNotifications (mac_notify.rs), the others
/// through the notification plugin, whose click `on_action` in `run` handles.
#[tauri::command]
#[cfg_attr(target_os = "macos", allow(unused_variables))]
fn notify(app: AppHandle, title: String, body: String, url: Option<String>, tag: Option<String>) {
    #[cfg(target_os = "macos")]
    mac_notify::notify(&title, &body, url.as_deref(), tag.as_deref());
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_notification::NotificationExt;
        // The plugin has no tags: a notice that changes comes as a new one.
        let _ = tag;
        let mut builder = app.notification().builder().title(title).body(body);
        if let Some(url) = url {
            builder = builder.extra("url", url);
        }
        let _ = builder.show();
    }
}

/// Back to the connect page, to pick another lasso.
#[tauri::command]
fn switch_server(app: AppHandle) {
    if let Some(window) = main_window(&app) {
        let _ = window.navigate(connect_url(true));
    }
    show(&app);
}

/// A browser's user agent, so a sign-in page (Cloudflare Access, its identity
/// provider) treats the window as the browser it is and not as an embedded view.
fn user_agent(version: &str) -> String {
    let browser = if cfg!(target_os = "macos") {
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    } else if cfg!(windows) {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
    } else {
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    };
    format!("{browser} Lasso/{version}")
}

fn build_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let current = app.state::<State>().saved.lock().unwrap().current.clone();
    let start = match current.as_deref().map(origin_of) {
        Some(Ok(origin)) => {
            if let Err(error) = grant(app, &origin) {
                eprintln!("lasso: {error}");
            }
            WebviewUrl::External(origin)
        }
        _ => WebviewUrl::App("index.html".into()),
    };
    let opener = app.clone();
    let version = app.package_info().version.to_string();
    tauri::WebviewWindowBuilder::new(app, MAIN, start)
        .title("Lasso")
        .inner_size(1280.0, 820.0)
        .min_inner_size(420.0, 480.0)
        .user_agent(&user_agent(&version))
        // A link that opens a new window (target=_blank, window.open) goes to
        // the person's browser; the window itself stays on lasso.
        .on_new_window(move |url, _features| {
            let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            NewWindowResponse::Deny
        })
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let _ = window.emit("lasso://loaded", payload.url().as_str());
            }
        })
        .build()
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let switch = MenuItem::with_id(
        app,
        "switch",
        "Switch Server…",
        true,
        Some("CmdOrCtrl+Shift+O"),
    )?;
    let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
    let server = SubmenuBuilder::new(app, "Server")
        .item(&switch)
        .item(&reload)
        .build()?;
    let menu = Menu::default(app)?;
    menu.append(&server)?;
    Ok(menu)
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let tray_menu = MenuBuilder::new(app)
        .text("show", "Show Lasso")
        .text("switch", "Switch Server…")
        .separator()
        .text("quit", "Quit Lasso")
        .build()?;
    let mut builder = TrayIconBuilder::with_id("lasso")
        .tooltip("Lasso")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "show" => show(app),
        "switch" => switch_server(app.clone()),
        "reload" => {
            if let Some(window) = main_window(app) {
                let _ = window.reload();
            }
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// `lasso://agent/t7` opens /agent/t7 on the current server.
fn on_deep_link(app: &AppHandle, urls: &[Url]) {
    if let Some(url) = urls.iter().find(|url| url.scheme() == "lasso") {
        let path = format!(
            "{}{}{}",
            url.host_str().unwrap_or(""),
            url.path(),
            url.query().map(|q| format!("?{q}")).unwrap_or_default()
        );
        open_path(app, &path);
    }
}

/// The page a clicked notification opens: the `url` the page stored on it
/// (an Inbox item's page, like /agent/t7), for a click on the notification
/// itself. Its buttons and dismissals open nothing.
fn clicked_path(
    action: &str,
    extra: &std::collections::HashMap<String, serde_json::Value>,
) -> Option<String> {
    (action == "tap")
        .then(|| extra.get("url")?.as_str().map(str::to_owned))
        .flatten()
}

/// Checks for a new version at launch and every six hours, and installs it;
/// it runs from the next launch on.
fn updates(app: &AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match app.updater() {
                Ok(updater) => match updater.check().await {
                    Ok(Some(update)) => {
                        let version = update.version.clone();
                        match update.download_and_install(|_, _| {}, || {}).await {
                            Ok(()) => {
                                let _ = app.emit("lasso://updated", version);
                                return;
                            }
                            Err(error) => eprintln!("lasso: update {version}: {error}"),
                        }
                    }
                    Ok(None) => {}
                    Err(error) => eprintln!("lasso: update check: {error}"),
                },
                Err(error) => {
                    eprintln!("lasso: no updater: {error}");
                    return;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(6 * 60 * 60)).await;
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // A second launch (or a lasso:// link while running) shows this one.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let urls: Vec<Url> = argv.iter().filter_map(|arg| Url::parse(arg).ok()).collect();
            on_deep_link(app, &urls);
            show(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            servers,
            connect,
            forget,
            desktop_info,
            switch_server,
            notify
        ])
        .setup(|app| {
            let file = app.path().app_config_dir()?.join("servers.json");
            app.manage(State::load(file));
            let handle = app.handle().clone();
            if cfg!(target_os = "macos") {
                app.set_menu(menu(&handle)?)?;
            }
            app.on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
            tray(&handle)?;
            build_window(&handle)?;
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let links = handle.clone();
                app.deep_link()
                    .on_open_url(move |event| on_deep_link(&links, &event.urls()));
                #[cfg(any(windows, target_os = "linux"))]
                let _ = app.deep_link().register_all();
                // A link that started the app is not an open-url event.
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    on_deep_link(&handle, &urls);
                }
            }
            {
                use tauri_plugin_notification::NotificationExt;
                let clicks = handle.clone();
                app.notification().on_action(move |performed| {
                    let path = performed
                        .notification()
                        .and_then(|n| clicked_path(performed.action_id(), n.extra()));
                    if let Some(path) = path {
                        let app = clicks.clone();
                        let _ = clicks.run_on_main_thread(move || open_path(&app, &path));
                    }
                })?;
            }
            #[cfg(target_os = "macos")]
            mac_notify::init(&handle);
            updates(&handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps lasso running in the tray, so the
            // Inbox still reaches the person; Quit ends it.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("lasso: could not start");

    app.run(|app, event| {
        // The Dock icon brings the hidden window back.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show(app);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_opens_the_page_the_notification_names() {
        let extra = std::collections::HashMap::from([(
            "url".to_owned(),
            serde_json::Value::from("/agent/t7"),
        )]);
        assert_eq!(clicked_path("tap", &extra).as_deref(), Some("/agent/t7"));
        assert_eq!(clicked_path("dismiss", &extra), None);
        assert_eq!(clicked_path("tap", &Default::default()), None);
    }

    #[test]
    fn origins() {
        assert_eq!(
            origin_of("lasso.example.com").unwrap().as_str(),
            "https://lasso.example.com/"
        );
        assert_eq!(
            origin_of("https://lasso.example.com/agent/t1?x=1")
                .unwrap()
                .as_str(),
            "https://lasso.example.com/"
        );
        assert_eq!(
            origin_of("http://127.0.0.1:8390/").unwrap().as_str(),
            "http://127.0.0.1:8390/"
        );
        assert_eq!(
            origin_of("http://100.86.22.100:8390").unwrap().as_str(),
            "http://100.86.22.100:8390/"
        );
        assert_eq!(
            origin_of("http://titan.tail1234.ts.net").unwrap().as_str(),
            "http://titan.tail1234.ts.net/"
        );
        assert!(origin_of("http://lasso.example.com").is_err());
        assert!(origin_of("http://100.200.1.1").is_err());
        assert!(origin_of("file:///etc/passwd").is_err());
        assert!(origin_of("").is_err());
    }

    #[test]
    fn links_stay_on_the_server() {
        let server = Url::parse("https://lasso.example.com/").unwrap();
        let on = |path: &str| on_server(&server, path).to_string();
        assert_eq!(on("agent/t7"), "https://lasso.example.com/agent/t7");
        assert_eq!(
            on("/settings/notifications?x=a:b"),
            "https://lasso.example.com/settings/notifications?x=a:b"
        );
        for evil in [
            "https://evil.example/login",
            "//evil.example",
            "/\\evil.example",
            "\\\\evil.example",
            "javascript:alert(1)",
            "data:text/html,hi",
        ] {
            assert_eq!(on_server(&server, evil).origin(), server.origin(), "{evil}");
        }
    }
}

// Throne, the desktop app: one window on a throne server. The server serves the
// whole UI; the app adds what a browser tab cannot: it stays running in the
// tray with its window closed, raises the Inbox as native notifications,
// opens throne:// links, and updates itself.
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
    /// The window's zoom, where the person set one (View › Zoom In on macOS).
    zoom: Option<f64>,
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

/// A server's origin from what the person typed: `throne.example.com`,
/// `http://127.0.0.1:8390/agent/t1`. Plain http only for a loopback or
/// tailnet address; anything else must be https.
fn origin_of(input: &str) -> Result<Url, String> {
    let input = input.trim();
    if input.is_empty() {
        return Err("Type the address of a throne.".into());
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
        "http" => return Err("Use https:// for a throne that is not on this machine.".into()),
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
        .permission("allow-notify")
        .permission("allow-notify-permission")
        .permission("allow-open-notification-settings")
        // Ctrl +/- on Linux is a script in the page that sets the zoom.
        .permission("core:webview:allow-set-webview-zoom");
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

/// `path` on `origin`, never anywhere else: a link (`throne:https://…`,
/// `throne:/\\host`, `throne:javascript:…`) must not take the window, which has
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

/// Opens a throne: checks the address, remembers it, lets its page talk to the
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

/// Tells the throne page it runs in the desktop app, and which.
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

/// Whether the system lets this app notify: "allowed", "blocked" (turned off
/// in the system's settings, which no prompt undoes) or "unasked". Async, so
/// waiting on macOS's answer never holds the main thread.
#[tauri::command]
async fn notify_permission() -> String {
    permission_state().to_string()
}

#[cfg(target_os = "macos")]
fn permission_state() -> &'static str {
    mac_notify::permission()
}

// The notification plugin asks nothing on Windows and Linux.
#[cfg(not(target_os = "macos"))]
fn permission_state() -> &'static str {
    "allowed"
}

/// Opens the system's notification settings, at this app's page where there is one.
#[tauri::command]
fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    let url = settings_url(&app).ok_or("this system has no notification settings to open")?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn settings_url(app: &AppHandle) -> Option<String> {
    Some(format!(
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}",
        app.config().identifier
    ))
}

#[cfg(target_os = "windows")]
fn settings_url(_app: &AppHandle) -> Option<String> {
    Some("ms-settings:notifications".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn settings_url(_app: &AppHandle) -> Option<String> {
    None
}

/// Back to the connect page, to pick another throne.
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
    format!("{browser} Throne/{version}")
}

fn build_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let current = app.state::<State>().saved.lock().unwrap().current.clone();
    let start = match current.as_deref().map(origin_of) {
        Some(Ok(origin)) => {
            if let Err(error) = grant(app, &origin) {
                eprintln!("throne: {error}");
            }
            WebviewUrl::External(origin)
        }
        _ => WebviewUrl::App("index.html".into()),
    };
    let opener = app.clone();
    let version = app.package_info().version.to_string();
    let window = tauri::WebviewWindowBuilder::new(app, MAIN, start)
        .title("Throne")
        .inner_size(1280.0, 820.0)
        .min_inner_size(420.0, 480.0)
        .user_agent(&user_agent(&version))
        // window.open goes to the person's browser; the window itself stays on
        // throne. macOS's webview never asks about a clicked target=_blank
        // link, so the page turns those into window.open (linksToBrowser in
        // packages/ui/src/desktop.ts).
        .on_new_window(move |url, _features| {
            let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            NewWindowResponse::Deny
        })
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let _ = window.emit("throne://loaded", payload.url().as_str());
            }
        })
        // Ctrl +/- and Ctrl 0 zoom on Windows and Linux; macOS zooms from the
        // View menu, whose ⌘ keys reach the menu before the page.
        .zoom_hotkeys_enabled(!cfg!(target_os = "macos"))
        .build()?;
    // A two-finger swipe goes back and forward through throne's pages, as it
    // does in a browser. Tauri's builder has no setting for it (wry has one,
    // which Tauri does not pass on), so it is set on the WKWebView itself.
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|webview| {
        let view = webview.inner().cast::<objc2::runtime::AnyObject>();
        if let Some(view) = unsafe { view.as_ref() } {
            let _: () =
                unsafe { objc2::msg_send![view, setAllowsBackForwardNavigationGestures: true] };
        }
    });
    let zoom = app.state::<State>().saved.lock().unwrap().zoom;
    if let Some(level) = zoom {
        let _ = window.set_zoom(level);
    }
    Ok(window)
}

/// Zoom levels a step moves between, as a browser's.
const ZOOMS: [f64; 13] = [
    0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0,
];

/// The level one step in from `level`: in (`steps` 1), out (-1) or back to 1 (0).
fn zoom_step(level: f64, steps: i32) -> f64 {
    match steps {
        0 => 1.0,
        s if s > 0 => ZOOMS
            .iter()
            .copied()
            .find(|z| *z > level + 0.001)
            .unwrap_or(ZOOMS[ZOOMS.len() - 1]),
        _ => ZOOMS
            .iter()
            .rev()
            .copied()
            .find(|z| *z < level - 0.001)
            .unwrap_or(ZOOMS[0]),
    }
}

/// Zooms the window one step and remembers the level for the next launch.
fn zoom(app: &AppHandle, steps: i32) {
    let state = app.state::<State>();
    let mut saved = state.saved.lock().unwrap();
    let level = zoom_step(saved.zoom.unwrap_or(1.0), steps);
    if let Some(window) = main_window(app) {
        let _ = window.set_zoom(level);
    }
    saved.zoom = (level != 1.0).then_some(level);
    state.store(&saved);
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
    let zoom_in = MenuItem::with_id(app, "zoom-in", "Zoom In", true, Some("CmdOrCtrl+="))?;
    let zoom_out = MenuItem::with_id(app, "zoom-out", "Zoom Out", true, Some("CmdOrCtrl+-"))?;
    let actual = MenuItem::with_id(app, "zoom-reset", "Actual Size", true, Some("CmdOrCtrl+0"))?;
    // The default menu has a View menu (Full Screen): zoom joins it.
    let view = menu.items()?.into_iter().find_map(|item| {
        item.as_submenu()
            .filter(|sub| sub.text().is_ok_and(|text| text == "View"))
            .cloned()
    });
    match view {
        Some(view) => view.prepend_items(&[&zoom_in, &zoom_out, &actual])?,
        None => menu.append(
            &SubmenuBuilder::new(app, "View")
                .item(&zoom_in)
                .item(&zoom_out)
                .item(&actual)
                .build()?,
        )?,
    }
    Ok(menu)
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let tray_menu = MenuBuilder::new(app)
        .text("show", "Show Throne")
        .text("switch", "Switch Server…")
        .separator()
        .text("quit", "Quit Throne")
        .build()?;
    let mut builder = TrayIconBuilder::with_id("throne")
        .tooltip("Throne")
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
        "zoom-in" => zoom(app, 1),
        "zoom-out" => zoom(app, -1),
        "zoom-reset" => zoom(app, 0),
        "quit" => app.exit(0),
        _ => {}
    }
}

/// `throne://agent/t7` opens /agent/t7 on the current server.
fn on_deep_link(app: &AppHandle, urls: &[Url]) {
    if let Some(url) = urls
        .iter()
        .find(|url| matches!(url.scheme(), "throne" | "lasso"))
    {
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

/// An update downloaded and waiting for the app to quit.
#[cfg(target_os = "macos")]
#[derive(Default)]
struct Waiting(Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>);

/// Puts the waiting update in place, as the app quits.
#[cfg(target_os = "macos")]
fn install_waiting(app: &AppHandle) {
    let waiting = app.state::<Waiting>().0.lock().unwrap().take();
    if let Some((update, bytes)) = waiting {
        if let Err(error) = update.install(bytes) {
            eprintln!("throne: update {}: {error}", update.version);
        }
    }
}

/// Downloads an update for `install_waiting`. Installing replaces the bundle,
/// and macOS refuses Accessibility on an app whose bundle is gone from under
/// it: window managers (BetterSnapTool, Rectangle) could not move the window
/// until the next launch. So it is never installed while the app runs.
#[cfg(target_os = "macos")]
async fn take_update(
    app: &AppHandle,
    update: tauri_plugin_updater::Update,
) -> tauri_plugin_updater::Result<()> {
    let held = |app: &AppHandle| {
        let waiting = app.state::<Waiting>();
        let waiting = waiting.0.lock().unwrap();
        waiting.as_ref().map(|(held, _)| held.version.clone())
    };
    if held(app).as_ref() == Some(&update.version) {
        return Ok(());
    }
    let bytes = update.download(|_, _| {}, || {}).await?;
    *app.state::<Waiting>().0.lock().unwrap() = Some((update, bytes));
    Ok(())
}

#[cfg(not(target_os = "macos"))]
async fn take_update(
    _app: &AppHandle,
    update: tauri_plugin_updater::Update,
) -> tauri_plugin_updater::Result<()> {
    update.download_and_install(|_, _| {}, || {}).await
}

/// Checks for a new version at launch and every six hours, and takes it;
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
                        match take_update(&app, update).await {
                            Ok(()) => {
                                let _ = app.emit("throne://updated", version);
                                // macOS keeps looking: a newer one replaces what waits.
                                if !cfg!(target_os = "macos") {
                                    return;
                                }
                            }
                            Err(error) => eprintln!("throne: update {version}: {error}"),
                        }
                    }
                    Ok(None) => {}
                    Err(error) => eprintln!("throne: update check: {error}"),
                },
                Err(error) => {
                    eprintln!("throne: no updater: {error}");
                    return;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(6 * 60 * 60)).await;
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    // The release build asks the finished app which version it was built as.
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("{}", context.package_info().version);
        return;
    }
    let app = tauri::Builder::default()
        // A second launch (or a throne:// link while running) shows this one.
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
            notify,
            notify_permission,
            open_notification_settings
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
            {
                mac_notify::init(&handle);
                app.manage(Waiting::default());
            }
            updates(&handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps throne running in the tray, so the
            // Inbox still reaches the person; Quit ends it.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("throne: could not start");

    app.run(|app, event| {
        // The Dock icon brings the hidden window back; quitting installs an update.
        #[cfg(target_os = "macos")]
        match event {
            tauri::RunEvent::Reopen { .. } => show(app),
            tauri::RunEvent::Exit => install_waiting(app),
            _ => {}
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_moves_a_step_at_a_time_and_stops_at_the_ends() {
        assert_eq!(zoom_step(1.0, 1), 1.1);
        assert_eq!(zoom_step(1.0, -1), 0.9);
        assert_eq!(zoom_step(1.3, -1), 1.25);
        assert_eq!(zoom_step(3.0, 1), 3.0);
        assert_eq!(zoom_step(0.5, -1), 0.5);
        assert_eq!(zoom_step(2.5, 0), 1.0);
    }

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
            origin_of("throne.example.com").unwrap().as_str(),
            "https://throne.example.com/"
        );
        assert_eq!(
            origin_of("https://throne.example.com/agent/t1?x=1")
                .unwrap()
                .as_str(),
            "https://throne.example.com/"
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
        assert!(origin_of("http://throne.example.com").is_err());
        assert!(origin_of("http://100.200.1.1").is_err());
        assert!(origin_of("file:///etc/passwd").is_err());
        assert!(origin_of("").is_err());
    }

    #[test]
    fn links_stay_on_the_server() {
        let server = Url::parse("https://throne.example.com/").unwrap();
        let on = |path: &str| on_server(&server, path).to_string();
        assert_eq!(on("agent/t7"), "https://throne.example.com/agent/t7");
        assert_eq!(
            on("/settings/notifications?x=a:b"),
            "https://throne.example.com/settings/notifications?x=a:b"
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

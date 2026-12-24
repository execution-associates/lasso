//! Notifications on macOS through UserNotifications (UNUserNotificationCenter).
//!
//! The notification plugin posts through NSUserNotification, which current
//! macOS no longer delivers: nothing reaches Notification Center. This posts
//! the same notice through the framework macOS does deliver, asks for leave
//! once at launch, and opens the notice's page when it is clicked.

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_foundation::{ns_string, NSBundle, NSDictionary, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSettings, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use std::ptr::NonNull;
use tauri::AppHandle;

struct Ivars {
    app: AppHandle,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "ThroneNotificationDelegate"]
    #[ivars = Ivars]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        // Shown even while the app is in front: the page decides when to notify.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            done.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &block2::DynBlock<dyn Fn()>,
        ) {
            let info = response.notification().request().content().userInfo();
            let key: &AnyObject = ns_string!("url");
            let url = info
                .objectForKey(key)
                .and_then(|value| value.downcast::<NSString>().ok())
                .map(|value| value.to_string());
            if let Some(path) = url {
                let app = self.ivars().app.clone();
                let main = app.clone();
                let _ = main.run_on_main_thread(move || crate::open_path(&app, &path));
            }
            done.call(());
        }
    }
);

impl Delegate {
    fn new(app: AppHandle) -> Retained<Self> {
        let this = Self::alloc().set_ivars(Ivars { app });
        unsafe { msg_send![super(this), init] }
    }
}

/// Becomes the notification center's delegate and asks for leave to notify;
/// macOS asks the person once and remembers the answer.
pub fn init(app: &AppHandle) {
    // Outside an app bundle (`cargo tauri dev`) the center throws: no
    // notifications there, rather than a crash at launch.
    if !bundled() {
        return;
    }
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let delegate = Delegate::new(app.clone());
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center holds its delegate weakly; this one lives as long as the app.
    std::mem::forget(delegate);
    let answer = block2::RcBlock::new(|_granted: objc2::runtime::Bool, _error: *mut NSError| {});
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &answer,
    );
}

/// Posts one notification. A notice under the same tag replaces the one
/// before it; `url` is the page a click opens.
pub fn notify(title: &str, body: &str, url: Option<&str>, tag: Option<&str>) {
    if !bundled() {
        return;
    }
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    if let Some(url) = url {
        let value = NSString::from_str(url);
        let info = NSDictionary::from_slices(&[ns_string!("url")], &[&*value]);
        // userInfo is an untyped dictionary; this one maps strings to strings.
        let info: Retained<NSDictionary> = unsafe { Retained::cast_unchecked(info) };
        unsafe { content.setUserInfo(&info) };
    }
    let id = match tag {
        Some(tag) if !tag.is_empty() => NSString::from_str(tag),
        _ => NSString::from_str(&format!("throne-{}", std::process::id() as u128 ^ now())),
    };
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, None);
}

/// What macOS lets this app do: "allowed", "blocked" (Allow Notifications is
/// off in System Settings, where macOS shows no prompt again) or "unasked".
pub fn permission() -> &'static str {
    if !bundled() {
        return "unknown";
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let answer = block2::RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // The settings object lives for the duration of this call.
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        let _ = tx.send(status);
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .getNotificationSettingsWithCompletionHandler(&answer);
    match rx.recv_timeout(std::time::Duration::from_secs(3)) {
        Ok(UNAuthorizationStatus::Denied) => "blocked",
        Ok(UNAuthorizationStatus::NotDetermined) => "unasked",
        Ok(_) => "allowed",
        Err(_) => "unknown",
    }
}

/// Whether this runs as an app bundle, which UserNotifications requires.
fn bundled() -> bool {
    NSBundle::mainBundle().bundleIdentifier().is_some()
}

fn now() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default()
}

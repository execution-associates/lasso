import OSLog
import UIKit
import UserNotifications

/// What happens to notifications, in the device's log (Console, `log stream`); never the token.
let notificationLog = Logger(subsystem: "com.orangecountyai.Lasso.ios", category: "notifications")

/// Throne's notifications on this phone, through Apple's push service. The
/// server sends what it sends every device (its PushGate: only what is in the
/// Inbox, in @throne/protocol's words), to the APNs token this app registers
/// with each throne it opens. A tap opens the notification's page on the throne
/// that sent it; when that thing leaves the Inbox the server sends a silent
/// push that takes the notification away.
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifications()

    /// The device token in hex, once iOS has given one.
    private(set) var token: String?
    /// Told the token when it comes (the plugin registers it with the server).
    var onToken: ((String) -> Void)?
    /// Opens a tapped notification's page: the throne it came from, and the path.
    var onOpen: ((String?, String) -> Void)? {
        didSet {
            if let onOpen, let waiting {
                self.waiting = nil
                onOpen(waiting.origin, waiting.path)
            }
        }
    }
    private var waiting: (origin: String?, path: String)?
    private var asked = false

    /// Which of Apple's push environments this build's token belongs to.
    static var environment: String {
        #if DEBUG
        "development"
        #else
        "production"
        #endif
    }

    /// Set at launch, so a tap that launched the app reaches it.
    func install() {
        UNUserNotificationCenter.current().delegate = self
    }

    /// Asks once per launch, after a throne has opened; iOS shows its prompt
    /// only the first time, and the token comes again on every launch.
    func start() {
        guard !asked else { return }
        asked = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            notificationLog.info("permission: \(granted ? "granted" : "refused", privacy: .public) \(error?.localizedDescription ?? "", privacy: .public)")
            guard granted else { return }
            DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func received(token data: Data) {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        token = hex
        notificationLog.info("token received (\(Self.environment, privacy: .public))")
        onToken?(hex)
    }

    /// A silent push naming the tags whose things have left the Inbox.
    func close(_ userInfo: [AnyHashable: Any], done: @escaping () -> Void) {
        guard let tags = userInfo["close"] as? [String], !tags.isEmpty else {
            done()
            return
        }
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { delivered in
            let gone = delivered
                .filter { ($0.request.content.userInfo["tag"] as? String).map(tags.contains) ?? false }
                .map(\.request.identifier)
            center.removeDeliveredNotifications(withIdentifiers: gone)
            done()
        }
    }

    // MARK: - UNUserNotificationCenterDelegate

    /// While the app is open the notification still shows, as it does on a desk.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        let origin = info["origin"] as? String
        let path = info["url"] as? String ?? "/"
        DispatchQueue.main.async {
            if let onOpen = self.onOpen {
                onOpen(origin, path)
            } else {
                self.waiting = (origin, path)
            }
        }
        completionHandler()
    }
}

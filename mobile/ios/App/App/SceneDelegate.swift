import UIKit

/// The one window, and what reaches it from outside: lasso:// links and the
/// Home Screen icon's Switch Server quick action, at launch or later.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    static let switchServer = "com.orangecountyai.Lasso.switch-server"

    var window: UIWindow?
    private let shell = ShellViewController()

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = shell
        self.window = window
        window.makeKeyAndVisible()
        if let item = connectionOptions.shortcutItem {
            _ = handle(item)
        }
        if let url = connectionOptions.urlContexts.first?.url {
            shell.open(link: url)
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url {
            shell.open(link: url)
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(handle(shortcutItem))
    }

    private func handle(_ item: UIApplicationShortcutItem) -> Bool {
        guard item.type == Self.switchServer else { return false }
        shell.pickServer()
        return true
    }
}

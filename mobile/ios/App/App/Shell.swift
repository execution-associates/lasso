import UIKit
import WebKit
import Capacitor

/// The window's root. The page sits below the status bar and runs to the
/// bottom edge, as throne's Home Screen web app does on iOS (its status bar
/// style is "default"), so the UI's own safe-area padding fits unchanged; the
/// status bar's strip takes the page's theme-color, which the UI paints in
/// the active theme.
final class ShellViewController: UIViewController {
    private let page = ThroneBridgeViewController()
    private var themeObservation: NSKeyValueObservation?
    private var barStyle: UIStatusBarStyle = .lightContent

    override var preferredStatusBarStyle: UIStatusBarStyle { barStyle }

    override func viewDidLoad() {
        super.viewDidLoad()
        // The connect page's ink, until a page says otherwise.
        paint(UIColor(red: 0x1b / 255, green: 0x0a / 255, blue: 0x2c / 255, alpha: 1))
        addChild(page)
        let pageView: UIView = page.view
        pageView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(pageView)
        // The sides keep clear of a landscape notch (the UI pads only the
        // bottom); the bottom runs under the home indicator, which the UI pads.
        NSLayoutConstraint.activate([
            pageView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            pageView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            pageView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            pageView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
        ])
        page.didMove(toParent: self)
        if let webView = page.webView {
            themeObservation = webView.observe(\.themeColor, options: [.new]) { [weak self] webView, _ in
                guard let color = webView.themeColor else { return }
                DispatchQueue.main.async { self?.paint(color) }
            }
        }
    }

    private func paint(_ color: UIColor) {
        view.backgroundColor = color
        // What shows below the page while the keyboard is up, and past its
        // edges on a bounce.
        if let webView = page.webView {
            webView.backgroundColor = color
            webView.scrollView.backgroundColor = color
            webView.underPageBackgroundColor = color
        }
        var white: CGFloat = 0
        var alpha: CGFloat = 0
        color.resolvedColor(with: traitCollection).getWhite(&white, alpha: &alpha)
        let style: UIStatusBarStyle = white < 0.55 ? .lightContent : .darkContent
        if style != barStyle {
            barStyle = style
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    /// Back to the connect page, to pick another throne.
    func pickServer() {
        page.shell.request(.pick)
    }

    /// A throne:// link: its path on the current server.
    func open(link: URL) {
        guard ["throne", "lasso"].contains(link.scheme?.lowercased()) else { return } // former-name
        let path = (link.host ?? "") + link.path + (link.query.map { "?\($0)" } ?? "")
        page.shell.request(.path(path))
    }

    /// A tapped notification: its page on the throne that sent it.
    func open(notification origin: String?, path: String) {
        page.shell.open(notification: origin, path: path)
    }
}

/// Capacitor's view controller with throne's shell plugin, and a page of its own
/// when a server cannot be reached.
final class ThroneBridgeViewController: CAPBridgeViewController {
    let shell = ThroneShellPlugin()
    private var failures: NavigationFailures?

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(shell)
        // Capacitor's bridge makes itself the notification center's delegate
        // unless ios.handleApplicationNotifications is false, and its delegate
        // drops taps: the app's own (Notifications.swift) must hold the center.
        Notifications.shared.install()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        guard let webView, let inner = webView.navigationDelegate else { return }
        let failures = NavigationFailures(inner: inner, failed: { [weak self] url in
            self?.shell.failed(url)
        }, finished: { [weak self] url in
            self?.shell.loaded(url)
        })
        self.failures = failures
        webView.navigationDelegate = failures
    }
}

/// Stands in front of Capacitor's navigation delegate, passing everything on,
/// to notice when a server's page does not load at all (no network, a wrong
/// address, a throne that is down): the window would otherwise stay blank. It
/// also says when a page has loaded, so the app registers for notifications
/// with the throne it shows.
final class NavigationFailures: NSObject, WKNavigationDelegate {
    private let inner: WKNavigationDelegate
    private let failed: (URL?) -> Void
    private let finished: (URL?) -> Void

    init(inner: WKNavigationDelegate, failed: @escaping (URL?) -> Void, finished: @escaping (URL?) -> Void) {
        self.inner = inner
        self.failed = failed
        self.finished = finished
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        inner.webView?(webView, didFinish: navigation)
        finished(webView.url)
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || inner.responds(to: selector)
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        inner.responds(to: selector) ? inner : nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        inner.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
        let error = error as NSError
        // A load replaced by another (a tap during a redirect) and one this app
        // stopped (a link sent to Safari) are not failures.
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
        let url = error.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        guard let scheme = url?.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return }
        failed(url)
    }
}

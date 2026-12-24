import Foundation
import UIKit
import WebKit
import Capacitor

/// The app's own commands for its bundled connect page (mobile/connect),
/// the same three the desktop app has: servers, connect, forget. Only that
/// page may call them; a server's page gets nothing from the app. It also
/// decides where a navigation goes: the chosen throne and its sign-in stay in
/// the window, anything else opens in Safari. And it registers this phone for
/// notifications with each throne it opens, and opens a tapped one.
@objc(ThroneShellPlugin)
public class ThroneShellPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ThroneShellPlugin"
    public let jsName = "ThroneShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "servers", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
    ]

    /// What the app was asked to do before the connect page was ready.
    enum Request {
        case pick
        case path(String)
    }

    /// How many servers the connect page offers again.
    private static let recentLimit = 8
    private static let currentKey = "lasso.current"
    private static let recentKey = "lasso.recent"

    private var pending: Request?
    /// Set once the connect page has asked for the servers: from then on a
    /// request acts at once.
    private var started = false

    // MARK: - Saved servers

    private var current: String? {
        get { UserDefaults.standard.string(forKey: Self.currentKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.currentKey) }
    }

    private var recent: [String] {
        get { UserDefaults.standard.stringArray(forKey: Self.recentKey) ?? [] }
        set { UserDefaults.standard.set(newValue, forKey: Self.recentKey) }
    }

    private func saved() -> [String: Any] {
        var result: [String: Any] = ["recent": recent]
        if let current { result["current"] = current }
        return result
    }

    // MARK: - The connect page's commands

    // Capacitor calls these on its own queue; the shell's state and the web
    // view live on the main thread, where a tapped notification or a link
    // reaches them too, so each command goes there first.
    @objc func servers(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.serversOnMain(call) }
    }

    @objc func connect(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connectOnMain(call) }
    }

    @objc func forget(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.forgetOnMain(call) }
    }

    private func serversOnMain(_ call: CAPPluginCall) {
        guard fromConnectPage(call) else { return }
        started = true
        var result = saved()
        switch pending {
        case .pick: result["pick"] = true
        case .path(let path): result["path"] = path
        case nil: break
        }
        pending = nil
        call.resolve(result)
    }

    /// Checks the address, remembers it and takes the window there.
    private func connectOnMain(_ call: CAPPluginCall) {
        guard fromConnectPage(call) else { return }
        let address = call.getString("address") ?? ""
        let origin: URL
        switch Self.origin(of: address) {
        case .success(let url): origin = url
        case .failure(let error):
            call.reject(error.message)
            return
        }
        let key = origin.absoluteString
        current = key
        recent = [key] + recent.filter { $0 != key }.prefix(Self.recentLimit - 1)
        let target = Self.onServer(origin, path: call.getString("path") ?? "")
        call.resolve(["origin": key])
        load(target)
    }

    private func forgetOnMain(_ call: CAPPluginCall) {
        guard fromConnectPage(call) else { return }
        let address = call.getString("address") ?? ""
        recent = recent.filter { $0 != address }
        if current == address { current = nil }
        call.resolve(saved())
    }

    /// The commands answer the bundled page only, never a server's page that
    /// Capacitor's script also reaches.
    private func fromConnectPage(_ call: CAPPluginCall) -> Bool {
        if let url = bridge?.webView?.url, isApp(url) { return true }
        call.reject("Only the app's own page may do that.")
        return false
    }

    // MARK: - Requests from outside (quick action, throne:// links)

    func request(_ request: Request) {
        guard started else {
            pending = request
            return
        }
        switch request {
        case .pick:
            load(connectPage(["pick": nil]))
        case .path(let path):
            if let origin = current.flatMap(URL.init(string:)) {
                load(Self.onServer(origin, path: path))
            } else {
                load(connectPage([:]))
            }
        }
    }

    /// A tapped notification: its page on the throne that sent it, when that is
    /// one of the saved ones; else on the current throne.
    func open(notification origin: String?, path: String) {
        if let origin, let sent = Self.saved(origin, among: [current].compactMap { $0 } + recent) {
            current = sent
            recent = [sent] + recent.filter { $0 != sent }
        }
        request(.path(path))
    }

    static func saved(_ origin: String, among servers: [String]) -> String? {
        guard let url = URL(string: origin) else { return nil }
        return servers.first { URL(string: $0).map { sameOrigin($0, url) } ?? false }
    }

    // MARK: - Notifications

    /// Thrones this phone's token went to since the app opened: each again on
    /// the next launch, which also brings a new token to them.
    private var registered: Set<String> = []

    /// A page finished loading. On the current throne: ask for notifications
    /// and register with it.
    func loaded(_ url: URL?) {
        guard let url, let origin = current, let server = URL(string: origin), Self.sameOrigin(url, server) else { return }
        notificationLog.info("loaded \(server.host ?? "", privacy: .public)")
        Notifications.shared.onToken = { [weak self] _ in
            DispatchQueue.main.async { self?.register() }
        }
        Notifications.shared.start()
        register()
    }

    /// Gives the throne on screen this phone's token, from its own page, so the
    /// request carries the page's sign-in (Cloudflare Access) as any of its
    /// own requests does. Tried again on the next load until it answers.
    private func register() {
        guard let token = Notifications.shared.token, let origin = current,
              let server = URL(string: origin), !registered.contains(origin),
              let webView = bridge?.webView, let showing = webView.url, Self.sameOrigin(showing, server)
        else {
            notificationLog.info("not registering: token \(Notifications.shared.token == nil ? "missing" : "known", privacy: .public), page \(self.bridge?.webView?.url?.host ?? "none", privacy: .public)")
            return
        }
        registered.insert(origin)
        let script = """
            const answer = await fetch("/api/push/apns", {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ token, environment, origin, name }),
            })
            return answer.status
            """
        webView.callAsyncJavaScript(
            script,
            arguments: [
                "token": token,
                "environment": Notifications.environment,
                "origin": origin,
                "name": UIDevice.current.name,
            ],
            in: nil,
            in: .defaultClient
        ) { [weak self] result in
            switch result {
            case .success(let status):
                notificationLog.info("registered with \(server.host ?? "", privacy: .public): HTTP \(String(describing: status), privacy: .public)")
                if let status = status as? Int, (200..<300).contains(status) { return }
            case .failure(let error):
                notificationLog.error("registering with \(server.host ?? "", privacy: .public) failed: \(error.localizedDescription, privacy: .public)")
            }
            self?.registered.remove(origin)
        }
    }

    /// A server's page would not load: back to the connect page, which says so.
    func failed(_ url: URL?) {
        load(connectPage(["failed": url?.host ?? ""]))
    }

    private func load(_ url: URL) {
        _ = bridge?.webView?.load(URLRequest(url: url))
    }

    private func connectPage(_ query: [String: String?]) -> URL {
        var parts = URLComponents()
        parts.scheme = appURL?.scheme ?? "capacitor"
        parts.host = appURL?.host ?? "localhost"
        parts.path = "/index.html"
        if !query.isEmpty {
            parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        return parts.url!
    }

    private var appURL: URL? { bridge?.config.serverURL }

    private func isApp(_ url: URL) -> Bool {
        guard let app = appURL else { return false }
        return url.scheme?.lowercased() == app.scheme?.lowercased() && url.host == app.host
    }

    // MARK: - Where a navigation goes

    @objc override public func shouldOverrideLoad(_ action: WKNavigationAction) -> NSNumber? {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return nil }
        // The bundled pages: Capacitor's own rules.
        if isApp(url) { return nil }
        // mailto:, tel:, an app's own scheme: the system handles them.
        guard scheme == "http" || scheme == "https" else {
            openOutside(url)
            return true
        }
        // A new window (target=_blank, window.open) goes to Safari.
        guard let frame = action.targetFrame else {
            openOutside(url)
            return true
        }
        // Frames inside the page load as they would in a browser.
        if !frame.isMainFrame { return false }
        // A link tapped on throne's page that leaves the server goes to Safari,
        // since the window has no address bar to come back from it. Links on
        // other pages (Cloudflare Access, its identity provider) and redirects
        // stay, so sign-in completes and returns to throne.
        if action.navigationType == .linkActivated, !onCurrentServer(url),
           let showing = bridge?.webView?.url, onCurrentServer(showing) {
            openOutside(url)
            return true
        }
        return false
    }

    private func onCurrentServer(_ url: URL) -> Bool {
        guard let origin = current.flatMap(URL.init(string:)) else { return false }
        return Self.sameOrigin(url, origin)
    }

    private func openOutside(_ url: URL) {
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }

    // MARK: - Addresses (as the desktop app checks them, desktop/src-tauri/src/lib.rs)

    struct AddressError: Error {
        let message: String
    }

    /// A server's origin from what the person typed: `throne.example.com`,
    /// `http://100.86.22.100:8390/agent/t1`. Plain http only for a loopback,
    /// .local or tailnet address; anything else must be https.
    static func origin(of input: String) -> Result<URL, AddressError> {
        let input = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if input.isEmpty { return .failure(AddressError(message: "Type the address of a throne.")) }
        let withScheme = input.contains("://") ? input : "https://\(input)"
        guard let parts = URLComponents(string: withScheme), let scheme = parts.scheme?.lowercased() else {
            return .failure(AddressError(message: "\(input) is not an address."))
        }
        guard let host = parts.host, !host.isEmpty else {
            return .failure(AddressError(message: "\(input) has no host."))
        }
        switch scheme {
        case "https": break
        case "http" where plainHTTPAllowed(host): break
        case "http": return .failure(AddressError(message: "Use https:// for a throne that is not on your tailnet."))
        default: return .failure(AddressError(message: "\(scheme):// is not a web address."))
        }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host.lowercased()
        origin.port = parts.port
        origin.path = "/"
        guard let url = origin.url else { return .failure(AddressError(message: "\(input) is not an address.")) }
        return .success(url)
    }

    /// Loopback, a .local name, or a tailnet address (100.64.0.0/10, *.ts.net).
    static func plainHTTPAllowed(_ host: String) -> Bool {
        let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if host == "localhost" || host.hasSuffix(".local") || host.hasSuffix(".ts.net") || host == "::1" {
            return true
        }
        let octets = host.split(separator: ".").compactMap { UInt8($0) }
        guard octets.count == 4, host.split(separator: ".").count == 4 else { return false }
        return octets[0] == 127 || (octets[0] == 100 && (octets[1] & 0xC0) == 64)
    }

    /// `path` on `origin`, never anywhere else: a link (`throne:https://…`,
    /// `throne:/\\host`, `throne:javascript:…`) must not take the window to
    /// another site. Anything that is not a plain path opens the server's root.
    static func onServer(_ origin: URL, path: String) -> URL {
        let path = String(path.drop(while: { $0 == "/" }))
        let beforeQuery = path.split(whereSeparator: { $0 == "?" || $0 == "#" }).first.map(String.init) ?? ""
        if beforeQuery.contains(":") || beforeQuery.contains("\\") || path.hasPrefix("//") {
            return origin
        }
        guard let target = URL(string: path, relativeTo: origin)?.absoluteURL,
              sameOrigin(target, origin) else { return origin }
        return target
    }

    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        func port(_ url: URL) -> Int? { url.port ?? (url.scheme?.lowercased() == "https" ? 443 : url.scheme?.lowercased() == "http" ? 80 : nil) }
        return a.scheme?.lowercased() == b.scheme?.lowercased()
            && a.host?.lowercased() == b.host?.lowercased()
            && port(a) == port(b)
    }
}

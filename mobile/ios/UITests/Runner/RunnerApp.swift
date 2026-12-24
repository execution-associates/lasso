import SwiftUI

// Host for the UI-test bundle; the tests drive the installed Throne app by bundle ID.
@main
struct RunnerApp: App {
    var body: some Scene { WindowGroup { Text("UI test runner") } }
}

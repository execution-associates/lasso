import XCTest

// The app on a phone with the software keyboard: the connect page's field stays
// above the keyboard, an address it refuses says why, and (with
// THRONE_TEST_SERVER) a real throne opens below the status bar with its fields
// above the keyboard. scripts/simulator.ts test installs the app fresh first,
// so it starts on the connect page.
//
// Waits are bounded: a failed assertion snapshots the accessibility tree, which
// can hang a headless simulator.
final class ShellTests: XCTestCase {
    let env = ProcessInfo.processInfo.environment

    func launch() throws -> XCUIApplication {
        let bundleId = try XCTUnwrap(env["APP_BUNDLE_ID"], "set TEST_RUNNER_APP_BUNDLE_ID")
        let app = XCUIApplication(bundleIdentifier: bundleId)
        app.launch()
        return app
    }

    func keyboardTop(_ app: XCUIApplication) -> CGFloat {
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10), "no software keyboard (hardware keyboard connected?)")
        sleep(2)  // the page settles after the keyboard's animation
        return keyboard.frame.minY
    }

    func address(_ app: XCUIApplication) -> XCUIElement {
        app.webViews.textFields["Throne address"].firstMatch
    }

    func test1ConnectPageRefusesPlainHTTP() throws {
        let app = try launch()
        let field = address(app)
        XCTAssertTrue(field.waitForExistence(timeout: 20), "the connect page's address field is missing")
        field.tap()
        let top = keyboardTop(app)
        let open = app.webViews.buttons["Open"].firstMatch
        print("FRAMES keyboardTop=\(top) field=\(field.frame) open=\(open.frame) window=\(app.windows.firstMatch.frame)")
        XCTAssertGreaterThanOrEqual(field.frame.minY, 0, "the field went off the top")
        XCTAssertLessThanOrEqual(field.frame.maxY, top, "the keyboard covers the field")
        XCTAssertLessThanOrEqual(open.frame.maxY, top, "the keyboard covers Open")

        field.typeText("http://example.com\n")
        let refusal = app.webViews.staticTexts["Use https:// for a throne that is not on your tailnet."].firstMatch
        XCTAssertTrue(refusal.waitForExistence(timeout: 10), "no refusal for a plain-http public address")
    }

    func test2RealThroneOpens() throws {
        guard let server = env["THRONE_TEST_SERVER"], !server.isEmpty else {
            throw XCTSkip("THRONE_TEST_SERVER is not set")
        }
        let app = try launch()
        // test2A has already opened it: the app goes straight there.
        let field = address(app)
        if field.waitForExistence(timeout: 10) {
            field.tap()
            field.typeText(server + "\n")
        }

        // throne's own page: its Settings tab.
        let settings = app.webViews.descendants(matching: .any)["Settings"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 60), "throne's page did not open")
        let web = app.webViews.firstMatch
        let window = app.windows.firstMatch
        print("FRAMES webView=\(web.frame) window=\(window.frame) settings=\(settings.frame)")
        XCTAssertGreaterThan(web.frame.minY, 0, "the page runs under the status bar")
        XCTAssertEqual(web.frame.maxY, window.frame.maxY, accuracy: 1, "the page stops short of the bottom edge")

        // throne's Search: its field stays above the keyboard. Nothing is sent.
        let search = app.webViews.descendants(matching: .any)["Search"].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10), "throne's Search is missing")
        search.tap()
        let fields = app.webViews.descendants(matching: .any).matching(
            NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.searchField.rawValue, XCUIElement.ElementType.textView.rawValue]))
        let input = fields.firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 10), "Search opened no field")
        input.tap()
        let top = keyboardTop(app)
        print("FRAMES keyboardTop=\(top) input=\(input.frame)")
        XCTAssertGreaterThanOrEqual(input.frame.minY, web.frame.minY - 1, "the field went under the status bar")
        XCTAssertLessThanOrEqual(input.frame.maxY, top, "the keyboard covers throne's field")
    }

    func test3AgentComposerAboveKeyboard() throws {
        guard let server = env["THRONE_TEST_SERVER"], !server.isEmpty else {
            throw XCTSkip("THRONE_TEST_SERVER is not set")
        }
        // test2 saved the server, so the app opens it at launch.
        let app = try launch()
        let any = app.webViews.descendants(matching: .any)
        let agents = any["Agents"].firstMatch
        XCTAssertTrue(agents.waitForExistence(timeout: 60), "throne's page did not open")
        // The page can show its tabs before its script handles a tap: retry
        // until the Agents view's own New agent button is there.
        let newAgent = app.webViews.buttons["New agent"].firstMatch
        for _ in 0..<5 where !newAgent.exists {
            agents.tap()
            _ = newAgent.waitForExistence(timeout: 4)
        }
        XCTAssertTrue(newAgent.exists, "the Agents view did not open")
        // The first agent row (its label starts with the agent's state).
        let row = app.webViews.links.matching(NSPredicate(
            format: "label BEGINSWITH 'working ' OR label BEGINSWITH 'quiet ' OR label BEGINSWITH 'done ' OR label BEGINSWITH 'blocked '")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "no agents listed")
        print("ROW \(row.label)")
        row.tap()
        // Its composer, pinned to the bottom. Focused only: nothing is typed or sent.
        let composer = app.webViews.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 20), "the agent's composer is missing")
        composer.tap()
        let top = keyboardTop(app)
        let web = app.webViews.firstMatch
        print("FRAMES keyboardTop=\(top) composer=\(composer.frame) webView=\(web.frame)")
        XCTAssertGreaterThanOrEqual(composer.frame.minY, web.frame.minY - 1, "the composer went under the status bar")
        XCTAssertLessThanOrEqual(composer.frame.maxY, top + 1, "the keyboard covers the composer")
        // HOLD=<seconds> keeps the keyboard up, for a screenshot from outside.
        if let hold = env["HOLD"].flatMap(UInt32.init) { sleep(hold) }
    }

    /// With THRONE_TEST_SERVER: a throne opens, iOS asks about notifications
    /// and is allowed; the app then registers with that throne (its log says so).
    func test2AAllowsNotifications() throws {
        guard let server = env["THRONE_TEST_SERVER"], !server.isEmpty else {
            throw XCTSkip("THRONE_TEST_SERVER is not set")
        }
        let app = try launch()
        let field = address(app)
        if field.waitForExistence(timeout: 10) {
            field.tap()
            field.typeText(server + "\n")
        }
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow"].firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 30), "iOS did not ask about notifications")
        allow.tap()
        sleep(15)  // the token, then the page's request to throne
    }
}

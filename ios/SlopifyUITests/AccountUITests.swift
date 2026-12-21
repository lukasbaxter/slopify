import XCTest

/// Walks the account drawer and its pages against a real server: the drawer's gestures,
/// Settings (quality, theme, name, devices), Listening history, Profile, Downloads and
/// Quick Connect. Needs a server with a library and some plays, and a debug build:
///   SLOPIFY_ACCOUNT_UITEST_SERVER, SLOPIFY_ACCOUNT_UITEST_USER, SLOPIFY_ACCOUNT_UITEST_PASSWORD
/// (pass each as `TEST_RUNNER_<NAME>` to xcodebuild); skipped without them.
/// Optional: SLOPIFY_ACCOUNT_UITEST_SHOTS (a folder for the screenshots).
final class AccountUITests: XCTestCase {
    private var app: XCUIApplication!
    private var shots: String?
    private var step = 0
    private var server = ""
    private var user = ""
    private var token = ""

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let server = env["SLOPIFY_ACCOUNT_UITEST_SERVER"], !server.isEmpty,
              let user = env["SLOPIFY_ACCOUNT_UITEST_USER"], let password = env["SLOPIFY_ACCOUNT_UITEST_PASSWORD"] else {
            throw XCTSkip("SLOPIFY_ACCOUNT_UITEST_SERVER / _USER / _PASSWORD not set")
        }
        self.server = server
        self.user = user
        shots = env["SLOPIFY_ACCOUNT_UITEST_SHOTS"]
        let signIn = try call("POST", "/auth/login", body: ["username": user, "password": password, "device": "Account UI test"], auth: false)
        token = try XCTUnwrap(signIn["token"] as? String, "the test could not sign in to the server")
        app = XCUIApplication()
        app.launchEnvironment["SLOPIFY_DEBUG_SERVER"] = server
        app.launchEnvironment["SLOPIFY_DEBUG_USER"] = user
        app.launchEnvironment["SLOPIFY_DEBUG_PASSWORD"] = password
        app.launch()
    }

    override func tearDown() {
        // The name is what the account signs in with: never leave it changed.
        if !token.isEmpty, let me = try? call("GET", "/auth/me"), me["name"] as? String != user {
            _ = try? call("PUT", "/auth/name", body: ["name": user])
        }
        if !token.isEmpty { _ = try? call("POST", "/auth/logout") }
        super.tearDown()
    }

    // MARK: helpers

    /// A call to the server's API as this test's own device.
    @discardableResult
    private func call(_ method: String, _ path: String, body: [String: Any]? = nil, auth: Bool = true) throws -> [String: Any] {
        var request = URLRequest(url: try XCTUnwrap(URL(string: server + "/api/v1" + path)))
        request.httpMethod = method
        if auth { request.setValue("Bearer " + token, forHTTPHeaderField: "authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        var out: Result<[String: Any], Error> = .success([:])
        let done = expectation(description: path)
        URLSession.shared.dataTask(with: request) { data, _, error in
            if let error { out = .failure(error) }
            else if let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { out = .success(json) }
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 15)
        return try out.get()
    }

    /// The test's part of a screenshot's file name: "testDrawerOpens..." -> "drawer".
    private var group: String {
        let n = name.components(separatedBy: " ").last?.dropLast() ?? ""
        if n.contains("Drawer") { return "1-drawer" }
        if n.contains("Settings") { return "2-settings" }
        if n.contains("History") { return "3-pages" }
        return "4-quickconnect"
    }

    private func shot(_ name: String) {
        step += 1
        let image = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: image); a.name = name; a.lifetime = .keepAlways; add(a)
        guard let shots else { return }
        try? FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
        try? image.pngRepresentation.write(to: URL(fileURLWithPath: shots).appendingPathComponent(String(format: "%@-%02d-%@.png", group, step, name)))
    }

    private func waitGone(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter().wait(for: [gone], timeout: timeout) == .completed
    }

    private func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
    }

    private var drawerMark: XCUIElement { app.descendants(matching: .any)["drawer.scrim"].firstMatch }

    /// The Search tab's root, where the avatar opens the drawer.
    private func goToSearch() {
        let tab = app.buttons["Search"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30), "the shell did not come up")
        tab.tap()
        XCTAssertTrue(app.staticTexts["Start browsing"].waitForExistence(timeout: 10))
    }

    private func openDrawer() {
        if drawerMark.exists { return }
        // The avatar: the 32 pt disc left of the page title.
        let head = app.staticTexts["Start browsing"].firstMatch
        XCTAssertTrue(head.waitForExistence(timeout: 10))
        let field = app.textFields["search.field"].frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: field.minX + 16, dy: field.minY - 28)).tap()
        XCTAssertTrue(drawerMark.waitForExistence(timeout: 5), "the avatar did not open the drawer")
        Thread.sleep(forTimeInterval: 0.4) // slide in
    }

    private func drawerRow(_ title: String) {
        openDrawer()
        app.buttons[title].firstMatch.tap()
        XCTAssertTrue(waitGone(drawerMark), "the drawer stayed open after \(title)")
    }

    private func back() {
        let b = app.buttons.matching(NSPredicate(format: "label == 'Back' OR label == 'Go back'")).firstMatch
        XCTAssertTrue(b.waitForExistence(timeout: 5), "no back button")
        // On a page with a fading bar the button answers for the whole bar: tap the chevron itself.
        let f = b.frame
        if f.width > 100 { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.minX + 32, dy: f.maxY - 28)).tap() }
        else { b.tap() }
        Thread.sleep(forTimeInterval: 0.6)
    }

    /// Scrolls until `e` can be tapped above the tab bar.
    private func reveal(_ e: XCUIElement, swipes: Int = 8) {
        let low = app.frame.height * 0.78
        for _ in 0..<swipes where !(e.exists && e.isHittable && e.frame.midY < low) {
            point(0.5, 0.6).press(forDuration: 0.05, thenDragTo: point(0.5, 0.35))
            Thread.sleep(forTimeInterval: 0.3)
        }
        XCTAssertTrue(e.exists && e.isHittable, "could not scroll to \(e)")
    }

    private func row(startingWith label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }

    // MARK: tests

    func testDrawerOpensAndClosesByTapAndDrag() throws {
        goToSearch()
        shot("search-root")

        // Avatar tap opens; a drag back to the left closes.
        openDrawer()
        for title in ["Listening history", "Downloads", "Quick Connect", "Settings", "Log out"] {
            XCTAssertTrue(app.buttons[title].firstMatch.exists, "no \(title) row")
        }
        shot("drawer-open")
        point(0.6, 0.5).press(forDuration: 0.05, thenDragTo: point(0.1, 0.5))
        XCTAssertTrue(waitGone(drawerMark), "dragging left did not close the drawer")
        shot("drawer-closed-by-drag")

        // A drag from the left edge of a root page opens it; a short drag back springs open again.
        point(0.01, 0.5).press(forDuration: 0.05, thenDragTo: point(0.7, 0.5))
        XCTAssertTrue(drawerMark.waitForExistence(timeout: 5), "the edge drag did not open the drawer")
        Thread.sleep(forTimeInterval: 0.4)
        shot("drawer-open-by-edge-drag")
        point(0.5, 0.5).press(forDuration: 0.3, thenDragTo: point(0.42, 0.5), withVelocity: .slow, thenHoldForDuration: 0.3)
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertTrue(drawerMark.exists, "a short drag closed the drawer")

        // The scrim closes it.
        point(0.95, 0.5).tap()
        XCTAssertTrue(waitGone(drawerMark), "the scrim did not close the drawer")
    }

    func testSettingsQualityThemeNameAndDevices() throws {
        goToSearch()
        drawerRow("Settings")
        XCTAssertTrue(app.staticTexts["Playback"].waitForExistence(timeout: 5), "Settings did not open")
        Thread.sleep(forTimeInterval: 0.6)
        shot("settings-top")

        // Streaming quality: the pick shows on the row and reaches the server's preferences.
        for (label, id) in [("Low (96 kbps)", "low"), ("Normal (160 kbps)", "normal")] {
            row(startingWith: "Streaming quality on phones").tap()
            let option = app.buttons[label].firstMatch
            XCTAssertTrue(option.waitForExistence(timeout: 5), "the quality sheet did not open")
            Thread.sleep(forTimeInterval: 0.4)
            if id == "low" { shot("settings-quality-sheet") }
            option.tap()
            XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: 5), "the row does not show \(label)")
            Thread.sleep(forTimeInterval: 1)
            XCTAssertEqual(try call("GET", "/prefs")["phoneQuality"] as? String, id, "the server did not get the quality")
        }
        shot("settings-quality-changed")

        // Theme: a preset repaints the page; Reset brings Classic back.
        let theme = row(startingWith: "Theme")
        reveal(theme)
        theme.tap()
        let midnight = app.buttons["Midnight"].firstMatch
        XCTAssertTrue(midnight.waitForExistence(timeout: 5), "the theme sheet did not open")
        Thread.sleep(forTimeInterval: 0.4)
        shot("settings-theme-sheet")
        midnight.tap()
        XCTAssertTrue(app.staticTexts["Midnight"].waitForExistence(timeout: 5), "the row does not show Midnight")
        Thread.sleep(forTimeInterval: 1)
        shot("settings-theme-midnight")
        let reset = app.buttons["Reset to default"].firstMatch
        reveal(reset)
        reset.tap()
        XCTAssertTrue(app.staticTexts["Classic"].waitForExistence(timeout: 5), "Reset did not bring Classic back")
        Thread.sleep(forTimeInterval: 0.6)
        shot("settings-appearance")

        // Name: change it and change it back; the server says the same each time.
        let other = user + "2"
        for name in [other, user] {
            let nameRow = row(startingWith: "Name")
            reveal(nameRow)
            nameRow.tap()
            let field = app.textFields.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 5), "the name dialog did not open")
            Thread.sleep(forTimeInterval: 0.5)
            if name == other { shot("settings-name-dialog") }
            // The dialog opens with the name selected: typing replaces it.
            let old = (field.value as? String) ?? ""
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count + 1) + name)
            app.buttons["Save"].firstMatch.tap()
            XCTAssertTrue(waitGone(field), "the name dialog stayed open")
            Thread.sleep(forTimeInterval: 1)
            XCTAssertEqual(try call("GET", "/auth/me")["name"] as? String, name, "the server did not get the name")
            XCTAssertTrue(app.staticTexts[name].firstMatch.waitForExistence(timeout: 5), "the row does not show \(name)")
        }
        shot("settings-account")

        // Devices: this phone is in the list, marked as this device.
        let security = row(startingWith: "Sign-in and security")
        reveal(security)
        security.tap()
        XCTAssertTrue(app.staticTexts["Devices"].waitForExistence(timeout: 5), "the security page did not open")
        let here = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "(this device)")).firstMatch
        XCTAssertTrue(here.waitForExistence(timeout: 10), "this device is not in the list")
        XCTAssertTrue(app.buttons["Sign out everywhere else"].firstMatch.exists)
        shot("settings-security")
        point(0.5, 0.7).press(forDuration: 0.05, thenDragTo: point(0.5, 0.3))
        Thread.sleep(forTimeInterval: 0.5)
        shot("settings-devices")
        back()

        // The other pages behind Settings rows open.
        for (title, mark) in [("Email and password", "Change password"), ("Shared links", ""), ("Server address", "Home network address"), ("Logs", "Report a problem")] {
            let r = row(startingWith: title)
            reveal(r)
            r.tap()
            if !mark.isEmpty {
                XCTAssertTrue(app.descendants(matching: .any)[mark].firstMatch.waitForExistence(timeout: 5), "\(title) did not open")
            }
            Thread.sleep(forTimeInterval: 0.8)
            shot("settings-" + title.lowercased().replacingOccurrences(of: " ", with: "-"))
            back()
        }
        let scrobbling = row(startingWith: "Scrobbling")
        if scrobbling.exists && scrobbling.isHittable { scrobbling.tap() } else {
            for _ in 0..<6 where !(scrobbling.exists && scrobbling.isHittable) {
                point(0.5, 0.4).press(forDuration: 0.05, thenDragTo: point(0.5, 0.7))
            }
            scrobbling.tap()
        }
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'listenbrainz'")).firstMatch.waitForExistence(timeout: 5), "Scrobbling did not open")
        Thread.sleep(forTimeInterval: 0.8)
        shot("scrobbling")
        back()

        // The end of the page: help, log out and the about block.
        for _ in 0..<6 { point(0.5, 0.7).press(forDuration: 0.05, thenDragTo: point(0.5, 0.2)) }
        Thread.sleep(forTimeInterval: 0.5)
        shot("settings-end")
    }

    func testHistoryProfileAndDownloads() throws {
        goToSearch()
        drawerRow("Listening history")
        let lifetime = app.buttons["lifetime"].firstMatch
        XCTAssertTrue(lifetime.waitForExistence(timeout: 10), "Listening history did not open")
        XCTAssertTrue(app.staticTexts["Top tracks"].firstMatch.waitForExistence(timeout: 15), "no statistics")
        Thread.sleep(forTimeInterval: 1.5)
        shot("history-4-weeks")
        // The chips scroll sideways: bring the last one in.
        lifetime.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: -150, dy: 16))
            .press(forDuration: 0.05, thenDragTo: point(0.1, 0).withOffset(CGVector(dx: 0, dy: lifetime.frame.midY)))
        Thread.sleep(forTimeInterval: 0.6)
        shot("history-chips-scrolled")
        lifetime.tap()
        Thread.sleep(forTimeInterval: 2.5)
        XCTAssertTrue(app.staticTexts["Top tracks"].firstMatch.waitForExistence(timeout: 15), "no lifetime statistics")
        shot("history-lifetime")
        for name in ["history-top", "history-artists", "history-charts", "history-clocks", "history-recent"] {
            point(0.5, 0.75).press(forDuration: 0.05, thenDragTo: point(0.5, 0.15))
            Thread.sleep(forTimeInterval: 1)
            shot(name)
        }
        for _ in 0..<4 { point(0.5, 0.75).press(forDuration: 0.05, thenDragTo: point(0.5, 0.15)) }
        Thread.sleep(forTimeInterval: 1)
        shot("history-end")
        XCTAssertTrue(app.staticTexts["Recent streams"].firstMatch.exists || app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "ago")).firstMatch.exists,
                      "no recent streams")
        back()
        shot("history-back")

        // Profile, from the drawer's head.
        openDrawer()
        app.staticTexts["View profile"].firstMatch.tap()
        XCTAssertTrue(waitGone(drawerMark))
        XCTAssertTrue(app.buttons["Edit"].firstMatch.waitForExistence(timeout: 10), "Profile did not open")
        XCTAssertTrue(app.staticTexts["Top tracks this month"].firstMatch.waitForExistence(timeout: 15), "no top tracks on the profile")
        Thread.sleep(forTimeInterval: 1.5)
        shot("profile")
        app.buttons["More options"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Change name"].firstMatch.waitForExistence(timeout: 5), "the profile menu did not open")
        Thread.sleep(forTimeInterval: 0.4)
        shot("profile-menu")
        point(0.5, 0.15).tap()
        XCTAssertTrue(waitGone(app.buttons["Change name"].firstMatch))
        point(0.5, 0.75).press(forDuration: 0.05, thenDragTo: point(0.5, 0.2))
        Thread.sleep(forTimeInterval: 1)
        shot("profile-lower")
        back()

        // Downloads: what is on this phone.
        drawerRow("Downloads")
        XCTAssertTrue(app.staticTexts["Download quality"].waitForExistence(timeout: 10), "Downloads did not open")
        Thread.sleep(forTimeInterval: 0.8)
        shot("downloads")
    }

    func testQuickConnectLetsAnotherDeviceIn() throws {
        // A second device asks to be let in and shows six digits.
        let asked = try call("POST", "/auth/quick-connect", body: ["device": "Living room TV", "kind": "tv"], auth: false)
        let code = try XCTUnwrap(asked["code"] as? String)
        let secret = try XCTUnwrap(asked["secret"] as? String)
        XCTAssertEqual(try call("POST", "/auth/quick-connect/finish", body: ["secret": secret], auth: false)["approved"] as? Bool, false)

        goToSearch()
        drawerRow("Quick Connect")
        let field = app.textFields["quickconnect.code"]
        XCTAssertTrue(field.waitForExistence(timeout: 5), "Quick Connect did not open")
        Thread.sleep(forTimeInterval: 0.6)
        shot("quick-connect")
        field.tap()
        field.typeText(code)
        shot("quick-connect-typed")
        app.buttons["Continue"].firstMatch.tap()
        let allow = app.buttons["Let it in"].firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 10), "the code was not found")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Living room TV")).firstMatch.exists, "the device is not named")
        shot("quick-connect-found")
        allow.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the page did not go back to the code field")
        shot("quick-connect-done")

        // The second device is signed in to the same account.
        let done = try call("POST", "/auth/quick-connect/finish", body: ["secret": secret], auth: false)
        XCTAssertEqual(done["approved"] as? Bool, true)
        XCTAssertFalse((done["token"] as? String ?? "").isEmpty, "the device got no token")
        XCTAssertEqual((done["user"] as? [String: Any])?["name"] as? String, user)
    }
}

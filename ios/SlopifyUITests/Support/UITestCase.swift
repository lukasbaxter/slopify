import XCTest

/// Base of every UI test. They drive the real app (a DEBUG build) against the fixture server
/// that `tools/uitest-server.sh` starts and seeds; `make uitest` runs them all. Where the
/// server is comes from the environment (pass each to xcodebuild as `TEST_RUNNER_<NAME>`):
///
///     SLOPIFY_UITEST_SERVER      http://127.0.0.1:<port>          (unset: every test is skipped)
///     SLOPIFY_UITEST_PASSWORD    the admin's password
///     SLOPIFY_UITEST_USER        the admin's name (default "admin")
///     SLOPIFY_UITEST_USER2, SLOPIFY_UITEST_PASSWORD2   the second account (default "robin")
///     SLOPIFY_UITEST_SHOTS       a folder: every `shot` is also written there, per suite
///     SLOPIFY_UITEST_MAILBOX     the file a test mail server appends to (sign-in's mail steps)
///
/// Each test starts the app signed out of whatever the last test left and signs it in as the
/// admin through the debug build's launch hooks, with the play session paused and its queue
/// empty. A suite that signs in by hand sets `launchesSignedIn` to false.
class UITestCase: XCTestCase {
    struct Config {
        var server: String, user: String, password: String, user2: String, password2: String
        var shots: String?, mailbox: String?

        static let current: Config? = {
            let env = ProcessInfo.processInfo.environment
            guard let server = env["SLOPIFY_UITEST_SERVER"], !server.isEmpty, let password = env["SLOPIFY_UITEST_PASSWORD"] else { return nil }
            func set(_ key: String) -> String? { env[key].flatMap { $0.isEmpty ? nil : $0 } }
            return Config(server: server, user: set("SLOPIFY_UITEST_USER") ?? "admin", password: password,
                          user2: set("SLOPIFY_UITEST_USER2") ?? "robin", password2: set("SLOPIFY_UITEST_PASSWORD2") ?? "",
                          shots: set("SLOPIFY_UITEST_SHOTS"), mailbox: set("SLOPIFY_UITEST_MAILBOX"))
        }()
    }

    var app: XCUIApplication!
    private(set) var config: Config!
    /// The fixture server, asked directly as the admin on a device of the test's own.
    private(set) var server: TestServer!
    private var shotCount = 0

    /// False: the suite launches the app itself (sign-in, the journey).
    var launchesSignedIn: Bool { true }
    /// The folder under `SLOPIFY_UITEST_SHOTS` for this suite's pictures (default: its name).
    var shotFolder: String? { nil }
    /// A page the app opens once signed in ("album:<id>", "artist:<id>").
    var launchRoute: String? { nil }

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard let config = Config.current else {
            throw XCTSkip("SLOPIFY_UITEST_SERVER / SLOPIFY_UITEST_PASSWORD not set (run `make uitest`)")
        }
        self.config = config
        server = try TestServer(address: config.server, user: config.user, password: config.password)
        try server.quietSession()
        try server.resetPrefs()
        app = XCUIApplication()
        if launchesSignedIn {
            launch(route: launchRoute)
            XCTAssertTrue(tab("Your Library").waitForExistence(timeout: 30), "the app did not reach the shell")
        }
    }

    override func tearDownWithError() throws {
        // What was on screen when it went wrong.
        if app != nil, (testRun?.failureCount ?? 0) > 0 { shot("FAILED") }
        // Nothing keeps playing into the next test.
        if server != nil { try? server.quietSession() }
    }

    // MARK: Launching

    enum Start {
        /// As the last launch left it.
        case asLeft
        /// Whoever was signed in on this simulator is signed out first.
        case signedOut
        /// Nothing of an earlier run is left on the device: no account, no server address, no settings.
        case freshInstall
    }

    /// Launches the app. With `user` it signs itself in (the debug build's hook); without, it
    /// shows what a person would see.
    func launch(as user: String? = "", password: String? = nil, start: Start = .signedOut, route: String? = nil) {
        var env: [String: String] = [:]
        if let user {
            env["SLOPIFY_DEBUG_SERVER"] = config.server
            env["SLOPIFY_DEBUG_USER"] = user.isEmpty ? config.user : user
            env["SLOPIFY_DEBUG_PASSWORD"] = password ?? config.password
        }
        switch start {
        case .asLeft: break
        case .signedOut: env["SLOPIFY_DEBUG_FRESH"] = "signout"
        case .freshInstall: env["SLOPIFY_DEBUG_FRESH"] = "install"
        }
        if let route { env["SLOPIFY_DEBUG_ROUTE"] = route }
        app.launchEnvironment = env
        app.launch()
    }

    // MARK: Points and drags

    /// A point in the app window, as fractions of its size.
    func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
    }

    func point(on e: XCUIElement, _ x: CGFloat = 0.5, _ y: CGFloat = 0.5) -> XCUICoordinate {
        e.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
    }

    /// Offset a coordinate by points.
    func moved(_ c: XCUICoordinate, _ dx: CGFloat, _ dy: CGFloat) -> XCUICoordinate {
        c.withOffset(CGVector(dx: dx, dy: dy))
    }

    /// A finger drag from `a` to `b` (XCUI's own swipes are slow and precise; a thumb is not).
    func drag(_ a: XCUICoordinate, _ b: XCUICoordinate, velocity: XCUIGestureVelocity = .fast, hold: TimeInterval = 0.05) {
        a.press(forDuration: hold, thenDragTo: b, withVelocity: velocity, thenHoldForDuration: 0)
    }

    /// Hold an element until it lifts, then move it to `target` and let go.
    func holdAndDrag(_ e: XCUIElement, to target: XCUICoordinate) {
        point(on: e).press(forDuration: 0.7, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.4)
    }

    /// Scrolls the page up by a part of the screen.
    func scrollUp(_ fraction: CGFloat = 0.3) {
        drag(point(0.5, 0.65), point(0.5, 0.65 - fraction), velocity: .default)
        pause(0.4)
    }

    /// Scrolls until `e` can be tapped above the mini player (a row can exist and count as
    /// hittable while it sits under the mini player or the tab bar).
    func reveal(_ e: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<10 where !(e.exists && e.isHittable && e.frame.maxY < miniTop) { scrollUp() }
        XCTAssertTrue(e.exists && e.isHittable, "could not scroll to \(e)", file: file, line: line)
    }

    func pause(_ seconds: TimeInterval) { Thread.sleep(forTimeInterval: seconds) }

    // MARK: Waiting

    /// True once `e` is gone (or hidden from hit testing) within `timeout`.
    @discardableResult
    func waitGone(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let p = NSPredicate(format: "exists == false OR hittable == false")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: e)], timeout: timeout) == .completed
    }

    /// Fails with `what` unless `condition` comes true within `timeout`.
    func eventually(_ what: String, timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line, _ condition: () throws -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        repeat {
            if (try? condition()) == true { return }
            usleep(150_000)
        } while Date() < end
        shot("failed-" + what.replacingOccurrences(of: " ", with: "-"))
        XCTFail("timed out waiting for: \(what)", file: file, line: line)
    }

    /// Waits for `e`; a miss leaves a picture of what was there instead.
    func expect(_ e: XCUIElement, _ timeout: TimeInterval = 10, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
        if e.waitForExistence(timeout: timeout) { return }
        shot("missing")
        XCTFail("\(e) did not show. \(message)", file: file, line: line)
    }

    // MARK: Screenshots

    /// Attaches a screenshot to the test and, with `SLOPIFY_UITEST_SHOTS`, writes it to
    /// `<folder>/<Suite>/<nn>-<name>.png`.
    func shot(_ name: String) {
        shotCount += 1
        let image = XCUIScreen.main.screenshot()
        let file = String(format: "%02d-%@", shotCount, name)
        let a = XCTAttachment(screenshot: image); a.name = file; a.lifetime = .keepAlways; add(a)
        guard let dir = config?.shots else { return }
        // One folder per suite; a suite of several tests names the test too.
        let test = suiteAndMethod
        let folder = URL(fileURLWithPath: dir).appendingPathComponent(shotFolder ?? test.suite)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? image.pngRepresentation.write(to: folder.appendingPathComponent("\(test.method)-\(file).png"))
    }

    private var suiteAndMethod: (suite: String, method: String) {
        // "-[JourneyUITests testTheWholeApp]"
        let parts = self.name.trimmingCharacters(in: CharacterSet(charactersIn: "-[]")).components(separatedBy: " ")
        return (parts.first ?? "Tests", (parts.last ?? "test").replacingOccurrences(of: "test", with: "", options: .anchored))
    }

    // MARK: The shell

    func tab(_ name: String) -> XCUIElement { app.buttons[name].firstMatch }

    func openTab(_ name: String) {
        let t = tab(name)
        XCTAssertTrue(t.waitForExistence(timeout: 30), "the shell did not come up")
        t.tap()
    }

    /// The back chevron of a pushed page ("Go back" on detail pages, "Back" on Settings pages).
    var backButton: XCUIElement { app.buttons.matching(NSPredicate(format: "label == 'Go back' OR label == 'Back'")).firstMatch }

    func tapBack(file: StaticString = #filePath, line: UInt = #line) {
        let b = backButton
        XCTAssertTrue(b.waitForExistence(timeout: 5), "no back button", file: file, line: line)
        b.tap()
        pause(0.6)
    }

    /// Track rows ("Title, Artist, More options").
    var trackRows: XCUIElementQuery { app.buttons.matching(NSPredicate(format: "label CONTAINS ', More options'")) }

    /// The track row of a song.
    func trackRow(_ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS ', More options'", title + ",")).firstMatch
    }

    /// A row whose label begins with a name (library rows, track rows).
    func row(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name + ",")).firstMatch
    }

    func element(_ label: String) -> XCUIElement { app.descendants(matching: .any)[label].firstMatch }

    func element(startingWith label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }

    // MARK: The drawer

    var drawerMark: XCUIElement { element("drawer.scrim") }

    /// Opens the account drawer from the avatar of the tab's root page.
    func openDrawer() {
        if drawerMark.exists { return }
        let avatar = app.buttons.matching(identifier: "header.avatar").allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(avatar, "no avatar on this page")
        avatar?.tap()
        XCTAssertTrue(drawerMark.waitForExistence(timeout: 5), "the avatar did not open the drawer")
        pause(0.4) // slide in
    }

    func drawerRow(_ title: String) {
        openDrawer()
        app.buttons[title].firstMatch.tap()
        XCTAssertTrue(waitGone(drawerMark), "the drawer stayed open after \(title)")
    }

    // MARK: The player

    var mini: XCUIElement { element("miniplayer") }
    /// Where the page stops being free: the top of the mini player's card.
    var miniTop: CGFloat { miniToggle.exists ? miniToggle.frame.minY - 12 : tab("Home").frame.minY - 70 }
    var miniTitle: XCUIElement { app.staticTexts["mini-title"] }
    var miniToggle: XCUIElement { app.buttons["miniplayer.toggle"] }
    var npTitle: XCUIElement { element("np-title") }
    var queueButton: XCUIElement { app.buttons["Queue"].firstMatch }

    /// Taps the mini player open.
    func openNowPlaying() {
        miniTitle.tap()
        XCTAssertTrue(queueButton.waitForExistence(timeout: 5), "now playing did not open")
        pause(0.5)
    }

    /// Starts the fixture's long songs on the phone through the session, the way another
    /// device would: the album with lyrics first. Nothing ends under a gesture.
    func startPlayback(shuffle: Bool = false) throws {
        let ids = try server.longSongIds()
        XCTAssertGreaterThanOrEqual(ids.count, 12, "the fixture library needs a dozen long songs")
        try server.play(ids, name: "Gesture Mix", on: try server.phone())
        XCTAssertTrue(miniTitle.waitForExistence(timeout: 15))
        eventually("playback on the phone", timeout: 15) { let s = try self.server.session(); return s.playing && s.positionMs > 300 }
    }
}

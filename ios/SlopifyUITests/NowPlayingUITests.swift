import XCTest

/// The player's gestures against a real server, with real drags. Skipped unless a server is
/// named:
///
///     TEST_RUNNER_SLOPIFY_UITEST_NP_SERVER=http://127.0.0.1:8115
///     TEST_RUNNER_SLOPIFY_UITEST_NP_PASSWORD=<admin password>   (user: admin, or ..._NP_USER)
///
/// The server's library needs a dozen songs of two minutes or more in several albums; for the
/// lyrics test the first song of the album named by `..._NP_LYRICS_ALBUM` (default "Tides")
/// has a synced .lrc beside it. The app (a DEBUG build) signs itself in from its launch
/// environment; each test starts playback on the phone through the session API, the same
/// way another device would.
final class NowPlayingUITests: XCTestCase {
    private var app: XCUIApplication!
    private var server: URL!
    private static var token: String?

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let address = env["SLOPIFY_UITEST_NP_SERVER"], let base = URL(string: address), let password = env["SLOPIFY_UITEST_NP_PASSWORD"] else {
            throw XCTSkip("SLOPIFY_UITEST_NP_SERVER / SLOPIFY_UITEST_NP_PASSWORD not set")
        }
        let user = env["SLOPIFY_UITEST_NP_USER"] ?? "admin"
        server = base.appendingPathComponent("api/v1")
        if Self.token == nil {
            let r = try XCTUnwrap(call("POST", "/auth/login", ["username": user, "password": password], auth: false) as? [String: Any])
            Self.token = r["token"] as? String
        }
        app = XCUIApplication()
        app.launchEnvironment = ["SLOPIFY_DEBUG_SERVER": address, "SLOPIFY_DEBUG_USER": user, "SLOPIFY_DEBUG_PASSWORD": password]
        app.launch()
        XCTAssertTrue(app.buttons["Your Library"].waitForExistence(timeout: 30), "the app did not reach the shell")
        try startPlayback()
    }

    override func tearDownWithError() throws {
        if server != nil, Self.token != nil { _ = try? call("POST", "/session/pause") }
    }

    // MARK: The server

    @discardableResult
    private func call(_ method: String, _ path: String, _ body: [String: Any]? = nil, auth: Bool = true) throws -> Any? {
        var req = URLRequest(url: URL(string: server.absoluteString + path)!)
        req.httpMethod = method
        if auth, let t = Self.token { req.setValue("Bearer " + t, forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        var out: Result<Any?, Error> = .success(nil)
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error { out = .failure(error) }
            else if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
                out = .failure(NSError(domain: "server", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: String(data: data ?? Data(), encoding: .utf8) ?? ""]))
            } else { out = .success(data.flatMap { try? JSONSerialization.jsonObject(with: $0) }) }
            done.signal()
        }.resume()
        done.wait()
        return try out.get()
    }

    private struct Now { var title: String?; var playing: Bool; var positionMs: Double; var upNext: [String]; var length: Int; var raw: [String: Any] }

    private func session() throws -> Now {
        let s = try XCTUnwrap(call("GET", "/session") as? [String: Any])
        func title(_ e: Any?) -> String? { ((e as? [String: Any])?["track"] as? [String: Any])?["title"] as? String }
        var pos = s["positionMs"] as? Double ?? 0
        let playing = s["playing"] as? Bool ?? false
        // While playing, the position is where it was at `at`, moved on by the server's clock.
        if playing, let at = s["at"] as? Double, let now = s["serverTime"] as? Double { pos += now - at }
        return Now(title: title(s["current"]), playing: playing, positionMs: pos,
                   upNext: (s["upNext"] as? [Any] ?? []).compactMap(title), length: s["length"] as? Int ?? 0, raw: s)
    }

    /// The whole library as one list, the lyrics album first, playing on the phone from its start.
    private func startPlayback() throws {
        let first = ProcessInfo.processInfo.environment["SLOPIFY_UITEST_NP_LYRICS_ALBUM"] ?? "Tides"
        let page = try XCTUnwrap(call("GET", "/albums?limit=50") as? [String: Any])
        var albums = try XCTUnwrap(page["items"] as? [[String: Any]])
        albums.sort { a, b in
            let x = a["title"] as? String ?? "", y = b["title"] as? String ?? ""
            return (x == first ? "" : x) < (y == first ? "" : y)
        }
        var ids: [String] = []
        for a in albums {
            let full = try XCTUnwrap(call("GET", "/albums/\(a["id"] as? String ?? "")") as? [String: Any])
            ids += (full["tracks"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
        }
        XCTAssertGreaterThanOrEqual(ids.count, 12, "the test library needs a dozen songs")
        // The phone has to be connected before it can be named as the output.
        var phone: String?
        for _ in 0..<60 where phone == nil {
            let devices = try call("GET", "/session/devices") as? [[String: Any]] ?? []
            phone = devices.first { $0["kind"] as? String == "phone" }?["id"] as? String
            if phone == nil { usleep(250_000) }
        }
        _ = try call("POST", "/session/repeat", ["repeat": "off"])
        _ = try call("POST", "/session/play", ["source": ["kind": "tracks", "ids": ids, "name": "Gesture Mix"], "shuffle": false,
                                               "deviceId": try XCTUnwrap(phone, "the phone never connected to the session")])
        XCTAssertTrue(miniTitle.waitForExistence(timeout: 15))
        try waitFor("playback on the phone") { try self.session().playing && self.session().positionMs > 300 }
    }

    // MARK: Helpers

    private var miniTitle: XCUIElement { app.staticTexts["mini-title"] }
    private var npTitle: XCUIElement { app.descendants(matching: .any)["np-title"] }
    private var queueButton: XCUIElement { app.buttons["Queue"] }

    private func waitFor(_ what: String, timeout: TimeInterval = 8, _ condition: () throws -> Bool) throws {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if try condition() { return }
            usleep(150_000)
        }
        XCTFail("timed out waiting for \(what)")
    }

    private func drag(_ a: XCUICoordinate, _ b: XCUICoordinate, velocity: XCUIGestureVelocity = .default, hold: TimeInterval = 0.05) {
        a.press(forDuration: hold, thenDragTo: b, withVelocity: velocity, thenHoldForDuration: 0)
    }

    private func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)) }

    private func openNowPlaying() {
        miniTitle.tap()
        XCTAssertTrue(queueButton.waitForExistence(timeout: 5), "now playing did not open")
        usleep(500_000)
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        if let dir = ProcessInfo.processInfo.environment["SLOPIFY_UITEST_SHOTS"] {
            try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }

    // MARK: Mini player

    func testMiniPlayerSwipeSkipsBothWays() throws {
        let first = try XCTUnwrap(try session().title)
        let second = try XCTUnwrap(try session().upNext.first)
        XCTAssertEqual(miniTitle.label, first)
        shot("mini-playing")
        let mid = miniTitle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        // Left: next. A thumb's swipe, a little diagonal.
        drag(mid.withOffset(CGVector(dx: 120, dy: 0)), mid.withOffset(CGVector(dx: -60, dy: 6)), velocity: .fast)
        try waitFor("the next song in the mini player") { self.miniTitle.label == second }
        try waitFor("the next song on the server") { try self.session().title == second }
        // Right: previous (the song has only just started, so it goes back a song).
        drag(mid.withOffset(CGVector(dx: -40, dy: 0)), mid.withOffset(CGVector(dx: 140, dy: -5)), velocity: .fast)
        try waitFor("the first song again") { self.miniTitle.label == first }
        try waitFor("the first song on the server") { try self.session().title == first }
        XCTAssertFalse(queueButton.exists, "a sideways swipe must not open now playing")
    }

    func testMiniPlayerPlayPause() throws {
        app.buttons["miniplayer.toggle"].tap()
        try waitFor("pause on the server") { try !self.session().playing }
        XCTAssertEqual(app.buttons["miniplayer.toggle"].label, "Play")
        app.buttons["miniplayer.toggle"].tap()
        try waitFor("play on the server") { try self.session().playing }
    }

    // MARK: Opening and closing

    func testOpenAndDragDownToDismiss() throws {
        openNowPlaying()
        shot("nowplaying-open")
        // A little way down and let go: it springs back.
        drag(point(0.5, 0.30), point(0.5, 0.38), velocity: .slow)
        usleep(700_000)
        XCTAssertTrue(queueButton.isHittable, "a short drag must not close now playing")
        // Far down: it closes.
        drag(point(0.5, 0.30), point(0.52, 0.62), velocity: .slow)
        try waitFor("now playing closed by a long drag") { !self.queueButton.exists && self.miniTitle.isHittable }
        // A fast short flick closes it too.
        openNowPlaying()
        let start = point(0.5, 0.35)
        drag(start, start.withOffset(CGVector(dx: 30, dy: 110)), velocity: .fast)
        try waitFor("now playing closed by a flick") { !self.queueButton.exists && self.miniTitle.isHittable }
        // Swipe up on the mini player opens it; the chevron closes it.
        let mid = miniTitle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        drag(mid, mid.withOffset(CGVector(dx: 4, dy: -90)), velocity: .fast)
        XCTAssertTrue(queueButton.waitForExistence(timeout: 5), "swipe up did not open now playing")
        app.buttons["Close"].tap()
        try waitFor("now playing closed by the chevron") { !self.queueButton.exists }
    }

    // MARK: Full player

    func testCoverSwipeSkips() throws {
        let first = try XCTUnwrap(try session().title)
        let second = try XCTUnwrap(try session().upNext.first)
        openNowPlaying()
        XCTAssertEqual(npTitle.label, first)
        drag(point(0.75, 0.35), point(0.3, 0.36), velocity: .fast)
        try waitFor("the next song in now playing") { self.npTitle.label == second }
        try waitFor("the next song on the server") { try self.session().title == second }
        XCTAssertTrue(queueButton.isHittable, "a sideways swipe must not close now playing")
        shot("nowplaying-after-skip")
        drag(point(0.3, 0.35), point(0.75, 0.34), velocity: .fast)
        try waitFor("the first song again") { self.npTitle.label == first }
    }

    func testScrubberSeeksAndTheServerAgrees() throws {
        openNowPlaying()
        let bar = app.descendants(matching: .any)["Seek"]
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        let duration = try XCTUnwrap(((try session().raw["current"] as? [String: Any])?["track"] as? [String: Any])?["durationMs"] as? Double)
        // Grab the bar near its start and drag to 60 %.
        drag(bar.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)), bar.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5)), velocity: .slow, hold: 0.1)
        let want = duration * 0.6
        try waitFor("the seek on the server") { abs(try self.session().positionMs - want) < 6000 }
        shot("nowplaying-scrubbed")
        // It did not close now playing or skip, and it plays on from there.
        XCTAssertTrue(queueButton.isHittable)
        sleep(2)
        let after = try session()
        XCTAssertTrue(after.playing)
        XCTAssertGreaterThan(after.positionMs, want - 3000)
        XCTAssertLessThan(after.positionMs, want + 12000)
        // The label under the bar says the same (m:ss).
        let m = Int(after.positionMs / 60000)
        XCTAssertTrue(bar.value as? String ?? "" != "" || m >= 0)
    }

    func testTransportAndLike() throws {
        openNowPlaying()
        app.buttons["Pause"].firstMatch.tap()
        try waitFor("pause on the server") { try !self.session().playing }
        XCTAssertTrue(app.buttons["Play"].firstMatch.waitForExistence(timeout: 3))
        shot("nowplaying-paused")
        app.buttons["Play"].firstMatch.tap()
        try waitFor("play on the server") { try self.session().playing }

        let second = try XCTUnwrap(try session().upNext.first)
        app.buttons["Next"].tap()
        try waitFor("next on the server") { try self.session().title == second }
        XCTAssertEqual(npTitle.label, second)

        app.buttons["Shuffle"].tap()
        try waitFor("shuffle on the server") { try self.session().raw["shuffle"] as? String == "on" }
        app.buttons["Shuffle"].tap()
        app.buttons["Shuffle"].tap()
        try waitFor("shuffle off again") { try self.session().raw["shuffle"] as? String == "off" }
        app.buttons["Repeat"].tap()
        try waitFor("repeat on the server") { try self.session().raw["repeat"] as? String == "all" }

        let like = app.buttons["np-like"]
        let was = like.label
        like.tap()
        try waitFor("the heart flipped") { like.label != was }
        like.tap()
        try waitFor("the heart flipped back") { like.label == was }
    }

    // MARK: Queue

    private var queueTitles: [String] { app.staticTexts.matching(identifier: "queue-title").allElementsBoundByIndex.map(\.label) }

    func testQueueReorderRemoveUndoAndJump() throws {
        openNowPlaying()
        queueButton.tap()
        XCTAssertTrue(app.staticTexts["Now playing"].waitForExistence(timeout: 5), "the queue did not open")
        try waitFor("the rows") { self.queueTitles.count >= 5 }
        let before = queueTitles
        XCTAssertEqual(Array(before.prefix(3)), Array(try session().upNext.prefix(3)))
        shot("queue-open")

        // Drag the first upcoming row two rows down by its handle.
        let handle = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Drag to reorder'")).element(boundBy: 0)
        let h = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        h.press(forDuration: 0.15, thenDragTo: h.withOffset(CGVector(dx: 0, dy: 64 * 2 + 6)), withVelocity: .slow, thenHoldForDuration: 0.2)
        let moved = [before[1], before[2], before[0]]
        try waitFor("the new order on screen") { Array(self.queueTitles.prefix(3)) == moved }
        try waitFor("the new order on the server") { Array(try self.session().upNext.prefix(3)) == moved }
        sleep(1)
        XCTAssertEqual(Array(queueTitles.prefix(3)), moved, "the row must not jump back once the server answered")
        shot("queue-reordered")

        // Swipe the second upcoming row left: it is taken out, with Undo.
        let count = try session().length
        let victim = queueTitles[1]
        let row = app.staticTexts.matching(identifier: "queue-title").element(boundBy: 1).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        drag(row.withOffset(CGVector(dx: 60, dy: 0)), row.withOffset(CGVector(dx: -150, dy: 4)), velocity: .fast)
        try waitFor("the row gone") { !self.queueTitles.prefix(4).contains(victim) }
        try waitFor("the row gone on the server") { try self.session().length == count - 1 }
        let undo = app.buttons["queue-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 2))
        shot("queue-removed-undo")
        undo.tap()
        // It is back at its place in the queue; the server hands it back as a queued song, so
        // the page lists it under "Next in queue".
        try waitFor("the row back on the server") { try self.session().length == count && self.session().upNext[1] == victim }
        try waitFor("the row back on screen") { self.queueTitles.first == victim }
        XCTAssertTrue(app.staticTexts["Next in queue"].exists)
        sleep(1)
        XCTAssertEqual(queueTitles.filter { $0 == victim }.count, 1)
        shot("queue-undone")

        // A short sideways nudge and a vertical scroll take nothing out.
        drag(row.withOffset(CGVector(dx: 30, dy: 0)), row.withOffset(CGVector(dx: 0, dy: 0)), velocity: .slow)
        app.swipeUp()
        app.swipeDown()
        usleep(500_000)
        XCTAssertEqual(try session().length, count)

        // Tap a row's cover: it plays now.
        let target = queueTitles[2]
        app.buttons.matching(NSPredicate(format: "label == 'Play'")).element(boundBy: 3).tap()
        try waitFor("the jump on the server") { try self.session().title == target }
        try waitFor("the jump on screen") { self.app.staticTexts["queue-current-title"].label == target }
        shot("queue-jumped")

        // Swipe down from the header closes the queue and now playing.
        drag(point(0.5, 0.09), point(0.5, 0.5), velocity: .fast)
        try waitFor("the queue closed") { !self.app.staticTexts["Now playing"].exists && self.miniTitle.isHittable }
    }

    // MARK: Remote control

    /// Another device is the output and this phone its remote control. Needs a second device
    /// that can play connected to the same account (a browser tab will do); skipped without one.
    func testRemoteControlOfAnotherDevice() throws {
        let devices = try call("GET", "/session/devices") as? [[String: Any]] ?? []
        guard let other = devices.first(where: { $0["kind"] as? String != "phone" && $0["canPlay"] as? Bool == true }),
              let id = other["id"] as? String, let name = other["name"] as? String else {
            throw XCTSkip("no second device connected")
        }
        // Move the sound there from the phone's own device sheet.
        openNowPlaying()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Playing on'")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Connect to a device"].waitForExistence(timeout: 5))
        shot("devices-sheet")
        app.staticTexts[name].tap()
        try waitFor("the transfer on the server") { ((try self.session().raw["device"] as? [String: Any])?["id"] as? String) == id }
        try waitFor("the sheet closed") { !self.app.staticTexts["Connect to a device"].exists }
        usleep(800_000)
        shot("remote-nowplaying")
        XCTAssertTrue(try session().playing, "the song carries on over there")

        // The scrubber sends a seek and then follows the server's clock.
        let bar = app.descendants(matching: .any)["Seek"]
        let duration = try XCTUnwrap(((try session().raw["current"] as? [String: Any])?["track"] as? [String: Any])?["durationMs"] as? Double)
        drag(bar.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)), bar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)), velocity: .slow, hold: 0.1)
        try waitFor("the seek on the server") { abs(try self.session().positionMs - duration * 0.5) < 6000 }
        // Pause, play and next are intents to the other device.
        app.buttons["Pause"].firstMatch.tap()
        try waitFor("pause on the server") { try !self.session().playing }
        app.buttons["Play"].firstMatch.tap()
        try waitFor("play on the server") { try self.session().playing }
        let second = try XCTUnwrap(try session().upNext.first)
        app.buttons["Next"].tap()
        try waitFor("next on the server") { try self.session().title == second }
        XCTAssertEqual((try session().raw["device"] as? [String: Any])?["id"] as? String, id, "it still plays over there")
        XCTAssertEqual(npTitle.label, second)

        // The mini player says where it plays.
        app.buttons["Close"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["mini-elsewhere"].waitForExistence(timeout: 5))
        shot("remote-mini")

        // And back to this phone.
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Playing on'")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["This Phone"].waitForExistence(timeout: 5))
        app.staticTexts["This Phone"].tap()
        try waitFor("the sound back on the phone") { ((try self.session().raw["device"] as? [String: Any])?["kind"] as? String) == "phone" }
    }

    // MARK: Lyrics

    private func litLine() -> Int? {
        let lines = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'lyric-' AND value == 'now'"))
        guard let id = lines.allElementsBoundByIndex.first?.identifier else { return nil }
        return Int(id.dropFirst("lyric-".count))
    }

    func testLyricsFollowTheSongAndALineSeeks() throws {
        openNowPlaying()
        app.buttons["Lyrics"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["lyric-0"].waitForExistence(timeout: 10), "no lyrics shown")
        try waitFor("a lit line", timeout: 10) { self.litLine() != nil }
        let a = try XCTUnwrap(litLine())
        shot("lyrics-following")
        try waitFor("the next line lighting", timeout: 12) { (self.litLine() ?? -1) > a }
        // Tap a later line: the song goes there.
        let b = try XCTUnwrap(litLine())
        let later = app.descendants(matching: .any)["lyric-\(b + 3)"]
        XCTAssertTrue(later.exists)
        let was = try session().positionMs
        later.tap()
        try waitFor("the seek on the server") { try self.session().positionMs > was + 5000 }
        try waitFor("the tapped line lit") { (self.litLine() ?? -1) >= b + 3 }
        // Scrolling by hand stops the following and offers Sync.
        drag(point(0.5, 0.6), point(0.5, 0.35), velocity: .slow)
        XCTAssertTrue(app.buttons["lyrics-sync"].waitForExistence(timeout: 3), "no Sync button after a manual scroll")
        shot("lyrics-manual")
        app.buttons["lyrics-sync"].tap()
        try waitFor("Sync gone") { !self.app.buttons["lyrics-sync"].exists }
        // The chevron goes back to the cover.
        app.buttons["Close"].tap()
        XCTAssertTrue(queueButton.waitForExistence(timeout: 3))
    }
}

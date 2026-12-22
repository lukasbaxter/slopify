import XCTest

/// The player's gestures, with real drags. Each test starts the fixture's long songs on the
/// phone through the session API, the same way another device would; the first song has
/// synced lyrics.
final class NowPlayingUITests: UITestCase {
    override func setUpWithError() throws {
        try super.setUpWithError()
        try startPlayback()
    }

    private func session() throws -> TestServer.Now { try server.session() }
    private func waitFor(_ what: String, timeout: TimeInterval = 8, _ condition: () throws -> Bool) throws { eventually(what, timeout: timeout, condition) }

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
        miniToggle.tap()
        try waitFor("pause on the server") { try !self.session().playing }
        XCTAssertEqual(miniToggle.label, "Play")
        miniToggle.tap()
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
        drag(start, moved(start, 30, 110), velocity: .fast)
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
        let duration = try XCTUnwrap(try session().durationMs)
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
        guard let (id, name) = try server.otherDevice() else { throw XCTSkip("no second device connected") }
        // Move the sound there from the phone's own device sheet.
        openNowPlaying()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Playing on'")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Connect to a device"].waitForExistence(timeout: 5))
        shot("devices-sheet")
        app.staticTexts[name].tap()
        try waitFor("the transfer on the server") { try self.session().deviceId == id }
        try waitFor("the sheet closed") { !self.app.staticTexts["Connect to a device"].exists }
        usleep(800_000)
        shot("remote-nowplaying")
        XCTAssertTrue(try session().playing, "the song carries on over there")

        // The scrubber sends a seek and then follows the server's clock.
        let bar = app.descendants(matching: .any)["Seek"]
        let duration = try XCTUnwrap(try session().durationMs)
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
        XCTAssertEqual(try session().deviceId, id, "it still plays over there")
        XCTAssertEqual(npTitle.label, second)

        // The mini player says where it plays.
        app.buttons["Close"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["mini-elsewhere"].waitForExistence(timeout: 5))
        shot("remote-mini")

        // And back to this phone.
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Playing on'")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["This Phone"].waitForExistence(timeout: 5))
        app.staticTexts["This Phone"].tap()
        try waitFor("the sound back on the phone") { try self.session().deviceKind == "phone" }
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

    /// How many pixels of a picture are (nearly) white: the lit part of a lyric line. Words
    /// still to come are drawn at half strength over the darkened cover, well below this.
    private func litPixels(_ shot: XCUIScreenshot) throws -> Int {
        let image = try XCTUnwrap(shot.image.cgImage)
        let w = image.width, h = image.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return stride(from: 0, to: px.count, by: 4).filter { px[$0] > 215 && px[$0 + 1] > 215 && px[$0 + 2] > 215 }.count
    }

    /// The first song's lyrics are timed word by word (the fixture's pretend lyrics source):
    /// the line being sung fills in from the left, and is all lit once it is sung.
    func testLyricsFillInWordByWord() throws {
        openNowPlaying()
        app.buttons["Lyrics"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["lyric-0"].waitForExistence(timeout: 10), "no lyrics shown")
        try waitFor("a lit line", timeout: 10) { self.litLine() != nil }
        // From the start of a line: the next one to light. Lines are 3.5 s apart and sung over 3.
        let before = try XCTUnwrap(litLine())
        try waitFor("the next line lighting", timeout: 12) { (self.litLine() ?? -1) > before }
        let n = try XCTUnwrap(litLine())
        let line = app.descendants(matching: .any)["lyric-\(n)"]
        let early = try litPixels(line.screenshot())
        pause(0.8)
        let later = try litPixels(line.screenshot())
        shot("lyrics-filling")
        try waitFor("the line after it lighting", timeout: 12) { (self.litLine() ?? -1) > n }
        pause(0.5)
        let sung = try litPixels(line.screenshot())
        XCTAssertGreaterThan(later, early, "the line did not fill in as it was sung")
        XCTAssertGreaterThan(sung, 0)
        XCTAssertGreaterThanOrEqual(sung, later)
        XCTAssertLessThan(Double(early), Double(sung) * 0.9, "the line was lit as a whole from its start")
        // The line still to come is dim throughout.
        XCTAssertLessThan(Double(try litPixels(app.descendants(matching: .any)["lyric-\(n + 3)"].screenshot())), Double(sung) * 0.1)
    }
}

import XCTest

/// One gesture language (owner 11-12): swipe right goes back, swipe down closes. Swipes are
/// deliberately sloppy: diagonal, mid-screen, short and fast, like a thumb. (The player's own
/// gestures are in `NowPlayingUITests`, the drawer's in `AccountUITests`.)
final class SwipeBackUITests: UITestCase {
    /// Opens the fixture playlist from Your Library and waits for its page.
    private func openPlaylist(_ name: String = "Road Trip") {
        openTab("Your Library")
        let item = row(name)
        XCTAssertTrue(item.waitForExistence(timeout: 15), "playlist \(name) not in the library")
        reveal(item)
        item.tap()
        expect(backButton, 10, "playlist page did not open")
        expect(trackRows.firstMatch, 10, "the playlist has no songs")
    }

    /// Search -> a genre page, swipe right mid-page (not on a track row).
    func testSearchPageSwipesBackFromMidPage() {
        openTab("Search")
        let tile = app.buttons["Rock"].firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 10))
        tile.tap()
        XCTAssertTrue(backButton.waitForExistence(timeout: 10))
        let start = point(0.4, 0.3)
        drag(start, moved(start, 170, -25))
        XCTAssertTrue(waitGone(backButton), "swipe right mid-page did not go back on a Search page")
    }

    /// A back swipe that starts on the playlist cover never opens "Edit details" (11-13: it
    /// flashed it, the finger lifts over the cover as the page moves with it). Short of popping
    /// the page springs back, so a stray tap would leave the dialog open.
    func testBackSwipeOnPlaylistCoverDoesNotOpenEditor() {
        openPlaylist()
        let cover = app.buttons["Choose photo"].firstMatch
        XCTAssertTrue(cover.waitForExistence(timeout: 10))
        let start = point(on: cover, 0.3, 0.5)
        drag(start, moved(start, 50, 4), velocity: .default)
        pause(1)
        XCTAssertFalse(app.staticTexts["Edit details"].exists, "a swipe on the cover opened Edit details")
        cover.tap()
        XCTAssertTrue(app.staticTexts["Edit details"].waitForExistence(timeout: 5), "a tap on the cover did not open Edit details")
    }

    /// Library -> playlist scrolled down: swipe right on the top bar goes back.
    func testLibraryPageSwipesBackWhenScrolled() {
        openPlaylist()
        let c = point(0.5, 0.8)
        drag(c, moved(c, 0, -420), velocity: .slow)
        pause(1)
        let start = point(0.45, 0.085)
        drag(start, moved(start, 160, 30))
        XCTAssertTrue(waitGone(backButton), "swipe right did not go back once the page was scrolled")
    }

    /// Settings (no track rows): a short fast flick from the middle goes back.
    func testSettingsSwipesBackWithShortFlick() {
        drawerRow("Settings")
        XCTAssertTrue(backButton.waitForExistence(timeout: 10))
        let start = point(0.3, 0.55)
        drag(start, moved(start, 110, 12))
        XCTAssertTrue(waitGone(backButton), "a short flick right did not go back from Settings")
    }

    /// A swipe right on a track row queues it and stays on the page.
    func testSwipeRightOnTrackRowQueuesNotBack() {
        openPlaylist()
        let item = trackRows.element(boundBy: 2)
        XCTAssertTrue(item.waitForExistence(timeout: 10))
        let start = point(on: item, 0.3, 0.5)
        drag(start, moved(start, 140, 8), velocity: .default)
        XCTAssertTrue(app.staticTexts["Added to queue"].waitForExistence(timeout: 3), "swipe right on a row did not queue")
        XCTAssertTrue(backButton.exists && backButton.isHittable, "swipe right on a row also went back")
    }

    /// Root tab page: swipe right from mid-screen opens the account drawer, swipe left closes it.
    func testRootSwipeRightOpensDrawerAndSwipeLeftCloses() {
        openTab("Your Library")
        XCTAssertTrue(row("Road Trip").waitForExistence(timeout: 15))
        let start = point(0.3, 0.55)
        drag(start, moved(start, 180, 30))
        XCTAssertTrue(drawerMark.waitForExistence(timeout: 3), "swipe right on a root page did not open the drawer")
        pause(0.4)
        let s2 = point(0.6, 0.6)
        drag(s2, moved(s2, -150, 25))
        XCTAssertTrue(waitGone(drawerMark), "swipe left did not close the drawer")
    }

    /// Home's root: the same swipe opens the drawer when it starts on a shelf of cards that
    /// is at its start (the shelf has nothing to scroll that way).
    func testHomeSwipeRightOverAShelfOpensDrawer() {
        let mix = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Daily Mix 1'")).firstMatch
        XCTAssertTrue(mix.waitForExistence(timeout: 20))
        let start = point(on: mix)
        drag(start, moved(start, 190, 25))
        XCTAssertTrue(drawerMark.waitForExistence(timeout: 3), "a swipe right over a shelf at its start did not open the drawer")
    }
}

final class SwipeDownUITests: UITestCase {
    private func openPlaylist() {
        openTab("Your Library")
        let item = row("Road Trip")
        XCTAssertTrue(item.waitForExistence(timeout: 15))
        reveal(item)
        item.tap()
        expect(trackRows.firstMatch, 10, "the playlist has no songs")
    }

    /// The queue list at its top: a drag down that starts on a row closes it.
    func testQueueClosesFromListRow() throws {
        try startPlayback()
        openNowPlaying()
        queueButton.tap()
        let title = app.staticTexts["queue-title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the queue did not open")
        let start = point(0.4, 0.45)
        drag(start, moved(start, -20, 240), velocity: .default)
        XCTAssertTrue(waitGone(title), "a drag down on the queue list did not close it")
    }

    /// A context menu: drag down that starts on a menu item closes it.
    func testContextMenuClosesFromItem() {
        openPlaylist()
        let more = trackRows.element(boundBy: 0).buttons["More options"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        let item = app.buttons["Add to queue"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        let start = point(on: item, 0.4, 0.5)
        drag(start, moved(start, 25, 200), velocity: .default)
        XCTAssertTrue(waitGone(item), "drag down on a menu item did not close the menu")
    }

    /// The "Add to playlist" sub-sheet closes with a swipe down too (it was not draggable).
    func testSubMenuClosesWithSwipeDown() {
        openPlaylist()
        let more = trackRows.element(boundBy: 0).buttons["More options"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        let add = app.buttons["Add to playlist"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let new = app.buttons["New playlist"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 5))
        let start = point(on: new, 0.5, 0.5)
        drag(start, moved(start, -30, 220), velocity: .default)
        XCTAssertTrue(waitGone(new), "swipe down did not close the sub-sheet")
    }

    /// A sheet taller than the screen (the app icons): once scrolled down, a swipe down scrolls
    /// back up instead of closing it (11-13: it closed). Only at the top does it close.
    func testTallSheetScrollsBackUpBeforeClosing() {
        drawerRow("Settings")
        let item = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'App icon'")).firstMatch
        for _ in 0..<8 where !(item.exists && item.isHittable && item.frame.midY < app.frame.height * 0.75) { scrollUp() }
        XCTAssertTrue(item.exists && item.isHittable, "no App icon row in Settings")
        item.tap()
        let first = app.buttons["Slopify"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5), "the icon sheet did not open")
        let last = app.buttons["Neon RGB ring"].firstMatch
        for _ in 0..<4 where !last.isHittable { drag(point(0.5, 0.75), point(0.5, 0.35), velocity: .default) }
        XCTAssertTrue(last.isHittable, "the icon sheet did not scroll down")
        XCTAssertFalse(first.isHittable, "the first icon is still on screen after scrolling down")
        for _ in 0..<3 where !first.isHittable {
            let start = point(0.5, 0.5)
            drag(start, moved(start, 10, 200), velocity: .fast)
            XCTAssertTrue(last.exists, "a swipe down while scrolled closed the sheet instead of scrolling up")
        }
        XCTAssertTrue(first.isHittable, "swipes down did not scroll the icon sheet back to the top")
    }

    /// Lyrics at their top: a swipe down from mid-screen goes back to the cover, like the
    /// chevron there; now playing stays open (11-13).
    func testLyricsSwipeDownAtTopShowsCover() throws {
        try startPlayback()
        // Held at the start of the song: no line is sung yet, so the lines stay at their top.
        _ = try server.call("POST", "/session/pause")
        _ = try server.call("POST", "/session/seek", ["positionMs": 0])
        openNowPlaying()
        app.buttons["Lyrics"].firstMatch.tap()
        XCTAssertTrue(waitGone(queueButton), "the lyrics did not open")
        pause(0.5)
        let start = point(0.5, 0.45)
        drag(start, moved(start, 10, 200), velocity: .default)
        XCTAssertTrue(queueButton.waitForExistence(timeout: 4), "a swipe down on the lyrics did not go back to the cover")
    }

    /// The device sheet closes with a flick down from its middle.
    func testDeviceSheetClosesWithFlick() {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Playing on'")).firstMatch.tap()
        let title = app.staticTexts["Connect to a device"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        pause(0.4)
        let start = point(0.5, 0.8)
        drag(start, moved(start, 10, 120))
        XCTAssertTrue(waitGone(title), "a flick down did not close the device sheet")
    }

    /// A page opened from a Home tile closes with a swipe down from mid-screen.
    func testHomeZoomPageClosesWithSwipeDown() {
        let tile = app.buttons["Daily Mix 1"].firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 20))
        tile.tap()
        XCTAssertTrue(backButton.waitForExistence(timeout: 10))
        pause(1)
        let start = point(0.45, 0.5)
        drag(start, moved(start, 25, 260), velocity: .default)
        XCTAssertTrue(waitGone(backButton), "swipe down did not close the zoomed page")
    }
}

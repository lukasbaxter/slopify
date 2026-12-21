import XCTest

/// Home against a real server: a tile zooms into its page and back, and a mix page starts
/// playback. The server comes from the environment (a debug build signs in by itself):
///
///     TEST_RUNNER_SLOPIFY_UITEST_SERVER=http://127.0.0.1:<port>
///     TEST_RUNNER_SLOPIFY_UITEST_USER=<name>  TEST_RUNNER_SLOPIFY_UITEST_PASSWORD=<password>
///
/// The account needs some plays, so Home has a Daily Mix. Skipped when the server is not set.
/// With `TEST_RUNNER_SLOPIFY_UITEST_SHOTS=<folder>` it leaves screenshots of each step there.
final class HomeUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let server = env["SLOPIFY_UITEST_SERVER"], !server.isEmpty,
              let user = env["SLOPIFY_UITEST_USER"], let password = env["SLOPIFY_UITEST_PASSWORD"] else {
            throw XCTSkip("SLOPIFY_UITEST_SERVER / _USER / _PASSWORD not set")
        }
        app = XCUIApplication()
        app.launchEnvironment["SLOPIFY_DEBUG_SERVER"] = server
        app.launchEnvironment["SLOPIFY_DEBUG_USER"] = user
        app.launchEnvironment["SLOPIFY_DEBUG_PASSWORD"] = password
        app.launch()
        XCTAssertTrue(app.buttons["Liked Songs"].waitForExistence(timeout: 30), "Home did not show its shortcuts")
    }

    private var backButton: XCUIElement { app.buttons["Go back"].firstMatch }
    /// The button reports the whole top bar as its frame; the chevron is at its left, under the status bar.
    private func tapBack() { backButton.coordinate(withNormalizedOffset: CGVector(dx: 0.07, dy: 0.76)).tap() }
    private func element(_ label: String) -> XCUIElement { app.descendants(matching: .any)[label].firstMatch }

    private func shot(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["SLOPIFY_UITEST_SHOTS"], !dir.isEmpty else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }
    private var mixTile: XCUIElement { app.buttons["Daily Mix 1"].firstMatch }
    /// Track rows ("Title, Artist, More options").
    private var trackRows: XCUIElementQuery { app.buttons.matching(NSPredicate(format: "label CONTAINS ', More options'")) }

    private func waitGone(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let p = NSPredicate(format: "exists == false OR hittable == false")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: e)], timeout: timeout) == .completed
    }

    /// A Home tile opens its page (the zoom) and the page goes back into it: by the back
    /// button, and by a swipe right from mid-screen.
    func testTileOpensItsPageAndBack() {
        XCTAssertTrue(mixTile.waitForExistence(timeout: 20), "no Daily Mix on Home")
        sleep(2)
        shot("01-home")
        mixTile.tap()
        XCTAssertTrue(backButton.waitForExistence(timeout: 10), "the mix page did not open")
        XCTAssertTrue(app.staticTexts["Made for you"].waitForExistence(timeout: 5))
        XCTAssertTrue(trackRows.firstMatch.waitForExistence(timeout: 15), "the mix has no songs")
        shot("03-daily-mix")
        tapBack()
        XCTAssertTrue(waitGone(backButton), "Back did not close the mix page")
        XCTAssertTrue(app.buttons["Liked Songs"].waitForExistence(timeout: 5))
        XCTAssertTrue(mixTile.isHittable, "Home is not back under the page")

        mixTile.tap()
        XCTAssertTrue(backButton.waitForExistence(timeout: 10))
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.3))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 190, dy: 30)), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(waitGone(backButton), "a swipe right did not go back")
    }

    /// The chips filter Home in place.
    func testChipsFilterTheFeed() {
        XCTAssertTrue(mixTile.waitForExistence(timeout: 20))
        app.buttons["Artists"].firstMatch.tap()
        XCTAssertTrue(waitGone(app.buttons["Liked Songs"]), "Artists still shows the shortcuts")
        XCTAssertTrue(element("Your top artists").waitForExistence(timeout: 5))
        sleep(1)
        shot("05-artists-chip")
        app.buttons["Music"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Liked Songs"].waitForExistence(timeout: 5))
        XCTAssertFalse(element("Your top artists").exists, "Music still shows the artist shelves")
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(element("Made For You").waitForExistence(timeout: 5))
    }

    /// A tap on the lit Home tab scrolls Home back to its top.
    func testTabTapScrollsToTop() {
        XCTAssertTrue(mixTile.waitForExistence(timeout: 20))
        app.swipeUp()
        app.swipeUp()
        XCTAssertTrue(waitGone(app.buttons["Liked Songs"]), "Home did not scroll")
        app.buttons["Home"].firstMatch.tap()
        let top = NSPredicate(format: "exists == true AND hittable == true")
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: top, object: app.buttons["Liked Songs"].firstMatch)], timeout: 5), .completed,
                       "the Home tab did not scroll back to the top")
    }

    /// A shelf's heading opens its "Show all" grid; its All chip leads back to Home.
    func testHeadingOpensShowAll() {
        XCTAssertTrue(mixTile.waitForExistence(timeout: 20))
        app.swipeUp()
        sleep(2)
        shot("02-home-scrolled")
        let heading = element("Your top artists")
        XCTAssertTrue(heading.waitForExistence(timeout: 5))
        heading.tap()
        XCTAssertTrue(backButton.waitForExistence(timeout: 10), "the grid did not open")
        sleep(1)
        shot("06-top-artists")
        app.buttons["Artists"].firstMatch.tap()
        sleep(1)
        shot("07-all-artists")
        app.buttons["Music"].firstMatch.tap()
        sleep(1)
        shot("08-all-albums")
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(waitGone(backButton), "All did not lead back to Home")
    }

    /// The mix page's play button starts its first song, and the mini player shows it.
    func testMixPageStartsPlayback() throws {
        XCTAssertTrue(mixTile.waitForExistence(timeout: 20), "no Daily Mix on Home")
        mixTile.tap()
        let row = trackRows.element(boundBy: 0)
        XCTAssertTrue(row.waitForExistence(timeout: 15), "the mix has no songs")
        let title = try XCTUnwrap(row.label.components(separatedBy: ", ").first)
        app.buttons["Play"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Pause"].firstMatch.waitForExistence(timeout: 15), "playback did not start")
        // The song shows somewhere that is not its own row: the mini player.
        let elsewhere = app.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH %@ AND NOT (label CONTAINS ', More options')", title))
        XCTAssertTrue(elsewhere.firstMatch.waitForExistence(timeout: 10), "the mini player does not show \(title)")
        sleep(1)
        shot("04-daily-mix-playing")
        app.swipeUp()
        sleep(2)
        shot("04b-daily-mix-scrolled")
        // Pause again, so nothing keeps playing after the test.
        app.buttons["Pause"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Play"].firstMatch.waitForExistence(timeout: 10))
    }

    /// A Daily Mix's ⋯ leads to its artist's station, a page of the same kind that does not start by itself.
    func testDailyMixGoesToItsRadio() {
        XCTAssertTrue(mixTile.waitForExistence(timeout: 20), "no Daily Mix on Home")
        mixTile.tap()
        XCTAssertTrue(trackRows.firstMatch.waitForExistence(timeout: 15))
        app.buttons["More options"].firstMatch.tap()
        let radio = app.buttons["Go to radio"].firstMatch
        XCTAssertTrue(radio.waitForExistence(timeout: 5), "the page menu has no Go to radio")
        sleep(1)
        shot("09-mix-menu")
        radio.tap()
        let title = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH ' Radio'")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15), "the station did not open")
        XCTAssertTrue(trackRows.firstMatch.waitForExistence(timeout: 15), "the station has no songs")
        XCTAssertFalse(app.buttons["Pause"].exists, "the station started by itself")
        sleep(1)
        shot("10-radio")
    }

    /// A long press on a tile opens its menu; Your Top Songs opens like a mix.
    func testLongPressMenuAndTopSongs() {
        let tile = app.buttons["Liked Songs"].firstMatch
        tile.press(forDuration: 0.8)
        XCTAssertTrue(app.buttons["Add to queue"].firstMatch.waitForExistence(timeout: 5), "a long press did not open the menu")
        sleep(1)
        shot("11-tile-menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
        XCTAssertTrue(waitGone(app.buttons["Add to queue"].firstMatch))
        XCTAssertTrue(tile.isHittable, "the long press also opened the page")
        app.swipeUp()
        app.swipeUp()
        let top = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Top Songs '")).firstMatch
        XCTAssertTrue(top.waitForExistence(timeout: 5), "no Your Top Songs on Home")
        sleep(1)
        top.tap()
        XCTAssertTrue(trackRows.firstMatch.waitForExistence(timeout: 15), "the year has no songs")
        sleep(1)
        shot("12-top-songs")
    }
}

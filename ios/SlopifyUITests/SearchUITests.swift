import XCTest

/// Walks the Search tab against a real server: browse, a genre page, typing, the chips, a song
/// row, recent searches. Needs a server with the fixture library and a debug build:
///   SLOPIFY_SEARCH_UITEST_SERVER, SLOPIFY_SEARCH_UITEST_USER, SLOPIFY_SEARCH_UITEST_PASSWORD
/// (pass each as `TEST_RUNNER_<NAME>` to xcodebuild); skipped without them.
/// Optional: SLOPIFY_SEARCH_UITEST_QUERY (default "radio"), SLOPIFY_SEARCH_UITEST_SONG and
/// _OTHER_SONG (two songs it finds; default "Airbag", "Paranoid Android"),
/// SLOPIFY_SEARCH_UITEST_GENRE (default: the first tile), SLOPIFY_SEARCH_UITEST_SHOTS (a folder for the screenshots).
final class SearchUITests: XCTestCase {
    private var app: XCUIApplication!
    private var shots: String?
    private var query = "radio"
    private var step = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let server = env["SLOPIFY_SEARCH_UITEST_SERVER"], !server.isEmpty,
              let user = env["SLOPIFY_SEARCH_UITEST_USER"], let password = env["SLOPIFY_SEARCH_UITEST_PASSWORD"] else {
            throw XCTSkip("SLOPIFY_SEARCH_UITEST_SERVER / _USER / _PASSWORD not set")
        }
        shots = env["SLOPIFY_SEARCH_UITEST_SHOTS"]
        query = env["SLOPIFY_SEARCH_UITEST_QUERY"] ?? query
        app = XCUIApplication()
        app.launchEnvironment["SLOPIFY_DEBUG_SERVER"] = server
        app.launchEnvironment["SLOPIFY_DEBUG_USER"] = user
        app.launchEnvironment["SLOPIFY_DEBUG_PASSWORD"] = password
        app.launch()
    }

    private func shot(_ name: String) {
        step += 1
        let image = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: image); a.name = name; a.lifetime = .keepAlways; add(a)
        guard let shots else { return }
        try? FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
        try? image.pngRepresentation.write(to: URL(fileURLWithPath: shots).appendingPathComponent(String(format: "%02d-%@.png", step, name)))
    }

    private func element(startingWith label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }

    private func waitGone(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter().wait(for: [gone], timeout: timeout) == .completed
    }

    func testBrowseGenreTypeFilterOpenAndRecents() throws {
        // The Search tab: header, field, the start tiles and a tile per genre.
        let tab = app.buttons["Search"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30), "the shell did not come up")
        tab.tap()
        XCTAssertTrue(app.staticTexts["Start browsing"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Browse all"].exists)
        XCTAssertTrue(app.buttons["Liked Songs"].exists)
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.exists)
        let cancel = app.buttons["search.cancel"]
        XCTAssertFalse(cancel.exists)

        // A genre tile opens its page; back returns to the tiles.
        let env = ProcessInfo.processInfo.environment
        let tile: XCUIElement
        if let genre = env["SLOPIFY_SEARCH_UITEST_GENRE"] { tile = app.buttons[genre].firstMatch }
        else {
            // The first button below "Browse all".
            let head = app.staticTexts["Browse all"].frame.maxY
            let below = app.buttons.allElementsBoundByIndex.first { $0.frame.minY > head && $0.frame.height > 60 }
            tile = try XCTUnwrap(below, "no genre tile")
        }
        XCTAssertTrue(tile.waitForExistence(timeout: 10), "no genre tile")
        let genre = tile.label
        Thread.sleep(forTimeInterval: 1) // covers
        shot("browse")
        tile.tap()
        XCTAssertTrue(app.buttons["Shuffle"].waitForExistence(timeout: 10), "the genre page did not open")
        XCTAssertTrue(app.staticTexts[genre].firstMatch.exists)
        XCTAssertTrue(app.staticTexts["Albums"].waitForExistence(timeout: 10), "the genre has no albums")
        Thread.sleep(forTimeInterval: 1)
        shot("genre")
        goBack()
        XCTAssertTrue(app.staticTexts["Start browsing"].waitForExistence(timeout: 5))

        // Focus: the header folds away, Cancel slides in, the tiles go.
        field.tap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertTrue(waitGone(app.staticTexts["Start browsing"]))
        shot("focus")

        // Typing: results, with the chips.
        field.typeText(query)
        let songs = app.buttons["Songs"].firstMatch
        XCTAssertTrue(songs.waitForExistence(timeout: 10), "no results for \(query)")
        let artistRow = app.staticTexts["Artist"].firstMatch
        let songRow = element(startingWith: "\(Self.songTitle), Song")
        XCTAssertTrue(songRow.waitForExistence(timeout: 5), "no song row \(Self.songTitle)")
        Thread.sleep(forTimeInterval: 1)
        shot("results")

        // A chip narrows the list.
        let hadArtist = artistRow.exists
        songs.tap()
        if hadArtist { XCTAssertTrue(waitGone(artistRow), "the Songs chip kept an artist row") }
        XCTAssertTrue(songRow.exists)
        shot("songs-chip")
        app.buttons["Artists"].firstMatch.tap()
        XCTAssertTrue(waitGone(songRow), "the Artists chip kept a song row")
        shot("artists-chip")
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(songRow.waitForExistence(timeout: 5))

        // Swipe a song to the right: it joins the queue, and with nothing else there it is the
        // song in the mini player, its row's title in the accent colour.
        let start = songRow.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 200, dy: 6)), withVelocity: .fast, thenHoldForDuration: 0.1)
        XCTAssertTrue(app.staticTexts["Added to queue"].waitForExistence(timeout: 5), "the swipe did not queue the song")
        shot("queued")
        // Scrolling the list puts the keyboard away.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        XCTAssertTrue(waitGone(app.keyboards.firstMatch), "scrolling did not dismiss the keyboard")
        let mini = app.descendants(matching: .any)["miniplayer"].firstMatch
        if mini.waitForExistence(timeout: 5) {
            XCTAssertTrue(mini.staticTexts[Self.songTitle].exists || mini.label.contains(Self.songTitle), "the mini player shows another song")
        }
        Thread.sleep(forTimeInterval: 0.5)
        shot("mini-player")

        // A tap on a song opens its album and records it.
        let other = element(startingWith: "\(Self.otherSongTitle), Song")
        XCTAssertTrue(other.waitForExistence(timeout: 5), "no song row \(Self.otherSongTitle)")
        other.tap()
        XCTAssertTrue(waitGone(songs), "the song did not open its album")
        Thread.sleep(forTimeInterval: 0.6)
        shot("album-opened")
        goBack()
        XCTAssertTrue(songs.waitForExistence(timeout: 5), "the results were gone after coming back")

        // Cancel clears the field and brings the tiles back.
        cancel.tap()
        XCTAssertTrue(app.staticTexts["Start browsing"].waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, field.placeholderValue)
        shot("cancelled")

        // Focus again: the song is the recent search; its ✕ removes it.
        field.tap()
        XCTAssertTrue(app.staticTexts["Recent searches"].waitForExistence(timeout: 5), "no recent searches")
        XCTAssertTrue(app.staticTexts[Self.otherSongTitle].firstMatch.exists)
        shot("recents")
        app.buttons["Remove"].firstMatch.tap()
        XCTAssertTrue(waitGone(app.staticTexts["Recent searches"]), "the recent search was not removed")
        shot("recent-removed")
        cancel.tap()
    }

    /// The chevron of a detail page. Its accessibility frame is the whole top bar, so the tap
    /// goes where the chevron is drawn; a page with the system bar has the system's button.
    private func goBack() {
        let custom = app.buttons["Go back"].firstMatch
        if custom.exists { custom.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 1)).withOffset(CGVector(dx: 32, dy: -28)).tap() }
        else { app.navigationBars.buttons.firstMatch.tap() }
    }

    private static var otherSongTitle: String { ProcessInfo.processInfo.environment["SLOPIFY_SEARCH_UITEST_OTHER_SONG"] ?? "Paranoid Android" }
    private static var songTitle: String { ProcessInfo.processInfo.environment["SLOPIFY_SEARCH_UITEST_SONG"] ?? "Airbag" }
}

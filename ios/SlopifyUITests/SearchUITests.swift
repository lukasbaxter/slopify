import XCTest

/// Walks the Search tab: browse, a genre page, typing, the chips, a song row, recent searches.
final class SearchUITests: UITestCase {
    /// What is typed, and two songs and a genre of the fixture library that it finds.
    private let query = "tide"
    private static let songTitle = "Slack Tide", genre = "Rock"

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
        let tile = app.buttons[Self.genre].firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 10), "no genre tile")
        let genre = tile.label
        pause(1) // covers
        shot("browse")
        tile.tap()
        XCTAssertTrue(app.buttons["Shuffle"].waitForExistence(timeout: 10), "the genre page did not open")
        XCTAssertTrue(app.staticTexts[genre].firstMatch.exists)
        XCTAssertTrue(app.staticTexts["Albums"].waitForExistence(timeout: 10), "the genre has no albums")
        pause(1)
        shot("genre")
        tapBack()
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
        pause(1)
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

        // Swipe a song to the right: it joins the queue.
        let start = songRow.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 200, dy: 6)), withVelocity: .fast, thenHoldForDuration: 0.1)
        XCTAssertTrue(app.staticTexts["Added to queue"].waitForExistence(timeout: 5), "the swipe did not queue the song")
        shot("queued")
        // Scrolling the list puts the keyboard away.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        XCTAssertTrue(waitGone(app.keyboards.firstMatch), "scrolling did not dismiss the keyboard")
        eventually("the song in the server's queue") { try self.server.session().upNext.contains(Self.songTitle) || self.server.session().title == Self.songTitle }
        pause(0.5)
        shot("mini-player")

        // A tap on a song opens its album and records it.
        // (One that is in full view between the chips and the mini player.)
        let inView = app.buttons.matching(NSPredicate(format: "label CONTAINS ', Song'"))
            .allElementsBoundByIndex.first { $0.frame.minY > 170 && $0.frame.maxY < self.miniTop && !$0.label.hasPrefix(Self.songTitle) }
        let other = try XCTUnwrap(inView, "no song row in view")
        let otherTitle = other.label.components(separatedBy: ", Song")[0]
        other.tap()
        XCTAssertTrue(waitGone(songs), "the song did not open its album")
        pause(0.6)
        shot("album-opened")
        tapBack()
        XCTAssertTrue(songs.waitForExistence(timeout: 5), "the results were gone after coming back")

        // Cancel clears the field and brings the tiles back.
        cancel.tap()
        XCTAssertTrue(app.staticTexts["Start browsing"].waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, field.placeholderValue)
        shot("cancelled")

        // Focus again: the song is the recent search; its ✕ removes it.
        field.tap()
        XCTAssertTrue(app.staticTexts["Recent searches"].waitForExistence(timeout: 5), "no recent searches")
        XCTAssertTrue(app.staticTexts[otherTitle].firstMatch.exists, "the opened song (\(otherTitle)) is not the recent search")
        shot("recents")
        app.buttons["Remove"].firstMatch.tap()
        XCTAssertTrue(waitGone(app.staticTexts["Recent searches"]), "the recent search was not removed")
        shot("recent-removed")
        cancel.tap()
    }
}

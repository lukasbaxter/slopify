import XCTest

/// The album and artist pages. The app is started straight into the album (the debug
/// build's route hook), the way a widget tap starts it: the page is pushed before the tab's
/// root has been on screen, and the gestures still have to work there.
final class DetailUITests: UITestCase {
    private struct Fixture { var albumId, albumTitle, artistName: String; var firstTracks: [String] }
    override var launchesSignedIn: Bool { false }

    func testAlbumAndArtistPages() throws {
        let album = try server.album("Glass Rivers")
        let fx = Fixture(albumId: album["id"] as? String ?? "", albumTitle: "Glass Rivers",
                         artistName: (album["artist"] as? [String: Any])?["name"] as? String ?? "",
                         firstTracks: Array(try server.titles(ofAlbum: "Glass Rivers").prefix(2)))
        launch(route: "album:\(fx.albumId)")

        // 1. The album page.
        XCTAssertTrue(backButton.waitForExistence(timeout: 30), "the album page did not open")
        XCTAssertTrue(trackRow(fx.firstTracks[0]).waitForExistence(timeout: 15), "no track rows")
        XCTAssertTrue(app.staticTexts[fx.albumTitle].firstMatch.exists)
        XCTAssertTrue(app.buttons["Play"].exists && app.buttons["Enable shuffle"].exists && app.buttons["Save to Your Library"].exists
                      && app.buttons["Download for offline"].exists)
        sleep(1)
        shot("01-album")

        // 2. Scrolling: the bar and its title fade in; back at the top they are gone.
        app.swipeUp(velocity: .slow)
        sleep(1)
        shot("02-album-scrolled")
        // The title sits in the bar and in the hero now (the hero's has scrolled away).
        XCTAssertTrue(app.staticTexts.matching(identifier: fx.albumTitle).allElementsBoundByIndex.contains { $0.frame.midY < 120 }, "no title in the bar")
        app.swipeDown(velocity: .fast)
        app.swipeDown(velocity: .fast)
        sleep(1)

        // 3. A tap plays: the mini player shows the song, the page's button turns to pause.
        trackRow(fx.firstTracks[0]).tap()
        XCTAssertTrue(mini.waitForExistence(timeout: 15), "no mini player")
        XCTAssertTrue(app.buttons["Pause"].firstMatch.waitForExistence(timeout: 15), "the play button did not turn to pause")
        sleep(1)
        shot("03-playing")

        // 4. Swipe a row right: it goes to the queue.
        let second = trackRow(fx.firstTracks[1])
        second.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: second.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6)), withVelocity: .fast, thenHoldForDuration: 0.3)
        shot("04-swipe-queued")
        XCTAssertTrue(app.staticTexts["Added to queue"].waitForExistence(timeout: 4), "no queue toast after the swipe")

        // 5. The track menu.
        second.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["Add to queue"].waitForExistence(timeout: 5), "the track menu did not open")
        XCTAssertTrue(app.buttons["Go to album"].exists || app.buttons["Go to artist"].exists)
        sleep(1)
        shot("05-track-menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        XCTAssertTrue(waitGone(app.buttons["Add to queue"]), "the track menu did not close")

        // The page menu.
        app.buttons["More options for \(fx.albumTitle)"].tap()
        XCTAssertTrue(app.buttons["Go to radio"].waitForExistence(timeout: 5), "the page menu did not open")
        XCTAssertTrue(app.buttons["Share"].exists && app.buttons["Add to playlist"].exists)
        sleep(1)
        shot("06-page-menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        XCTAssertTrue(waitGone(app.buttons["Go to radio"]))

        // Save to Your Library.
        app.buttons["Save to Your Library"].tap()
        XCTAssertTrue(app.buttons["Remove from Your Library"].waitForExistence(timeout: 5))
        shot("07-saved")
        app.buttons["Remove from Your Library"].tap()
        XCTAssertTrue(app.buttons["Save to Your Library"].waitForExistence(timeout: 5))

        // 6. To the artist from the album's owner line.
        // (The mini player names the artist too: the owner line is the one highest on the page.)
        let owner = app.staticTexts.matching(identifier: fx.artistName).allElementsBoundByIndex.min { $0.frame.minY < $1.frame.minY }
        try XCTUnwrap(owner, "no owner line").tap()
        XCTAssertTrue(app.staticTexts["Popular"].waitForExistence(timeout: 15), "the artist page did not open")
        XCTAssertTrue(app.staticTexts["Verified Artist"].exists)
        sleep(2)
        shot("08-artist")
        app.buttons["Follow"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Unfollow"].waitForExistence(timeout: 5), "Follow did not turn to Following")
        shot("09-artist-following")
        app.buttons["Unfollow"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Follow"].waitForExistence(timeout: 5))

        // 7. An album from the artist page.
        app.swipeUp(velocity: .slow)
        sleep(1)
        shot("10-artist-scrolled")
        let releases = app.staticTexts["Popular releases"]
        if !releases.exists { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(releases.waitForExistence(timeout: 5), "no Popular releases")
        let release = app.buttons.matching(NSPredicate(format: "label CONTAINS ' • ' AND NOT (label CONTAINS 'More options')")).allElementsBoundByIndex.first { $0.isHittable }
        let releaseLabel = try XCTUnwrap(release, "no release row on screen").label
        release?.tap()
        XCTAssertTrue(app.buttons["Save to Your Library"].waitForExistence(timeout: 15), "the release did not open: \(releaseLabel)")
        sleep(1)
        shot("11-album-from-artist")

        // 8. Swipe back: the artist page again.
        // Mid-page, over the cover, a little diagonal: like a thumb.
        drag(point(0.3, 0.3), point(0.85, 0.34))
        sleep(1)
        shot("12-swiped-back")
        XCTAssertTrue(app.staticTexts["Popular releases"].waitForExistence(timeout: 5), "the swipe did not go back to the artist")
        XCTAssertTrue(waitGone(app.buttons["Save to Your Library"]))
        sleep(1)

        // The discography behind its pill.
        app.buttons["See discography"].tap()
        XCTAssertTrue(app.staticTexts["Discography"].waitForExistence(timeout: 5))
        app.swipeUp(velocity: .slow)
        sleep(1)
        shot("13-discography")
    }
}

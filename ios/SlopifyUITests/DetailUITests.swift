import XCTest

/// The album and artist pages against a real server, through the debug build's launch hooks
/// (`SLOPIFY_DEBUG_SERVER/USER/PASSWORD/ROUTE`). Skipped unless the runner is told where:
///
///     TEST_RUNNER_SLOPIFY_DETAIL_SERVER=http://127.0.0.1:8113
///     TEST_RUNNER_SLOPIFY_DETAIL_USER=admin  TEST_RUNNER_SLOPIFY_DETAIL_PASSWORD=...
///     TEST_RUNNER_SLOPIFY_DETAIL_ALBUM="Glass Rivers"   (optional: else the album with most songs)
///     TEST_RUNNER_SLOPIFY_DETAIL_SHOTS=/some/dir        (optional: a PNG per step)
///
/// The album's artist needs a second album for the last steps.
final class DetailUITests: XCTestCase {
    private var app: XCUIApplication!
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    private struct Fixture { var albumId, albumTitle, artistId, artistName: String; var firstTracks: [String] }

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard let server = env["SLOPIFY_DETAIL_SERVER"], !server.isEmpty else {
            throw XCTSkip("SLOPIFY_DETAIL_SERVER not set")
        }
    }

    func testAlbumAndArtistPages() throws {
        let server = env["SLOPIFY_DETAIL_SERVER"]!, user = env["SLOPIFY_DETAIL_USER"] ?? "admin", password = env["SLOPIFY_DETAIL_PASSWORD"] ?? ""
        let fx = try fixture(server: server, user: user, password: password)

        app = XCUIApplication()
        app.launchEnvironment = ["SLOPIFY_DEBUG_SERVER": server, "SLOPIFY_DEBUG_USER": user, "SLOPIFY_DEBUG_PASSWORD": password,
                                 "SLOPIFY_DEBUG_ROUTE": "album:\(fx.albumId)"]
        app.launch()

        // 1. The album page.
        XCTAssertTrue(backButton.waitForExistence(timeout: 30), "the album page did not open")
        XCTAssertTrue(row(fx.firstTracks[0]).waitForExistence(timeout: 15), "no track rows")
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
        row(fx.firstTracks[0]).tap()
        let mini = app.descendants(matching: .any)["miniplayer"]
        XCTAssertTrue(mini.waitForExistence(timeout: 15), "no mini player")
        XCTAssertTrue(app.buttons["Pause"].firstMatch.waitForExistence(timeout: 15), "the play button did not turn to pause")
        sleep(1)
        shot("03-playing")

        // 4. Swipe a row right: it goes to the queue.
        let second = row(fx.firstTracks[1])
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
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.3))
        from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.34)), withVelocity: .fast, thenHoldForDuration: 0)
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

    // MARK: Helpers

    private var backButton: XCUIElement { app.buttons["Go back"].firstMatch }

    /// A track row ("Title, Artist, More options").
    private func row(_ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS ', More options'", title + ",")).firstMatch
    }

    private func waitGone(_ e: XCUIElement, timeout: TimeInterval = 4) -> Bool {
        let p = NSPredicate(format: "exists == false OR hittable == false")
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: e)], timeout: timeout) == .completed
    }

    private func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let a = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        a.name = name; a.lifetime = .keepAlways
        add(a)
        if let dir = env["SLOPIFY_DETAIL_SHOTS"], !dir.isEmpty {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
    }

    /// Asks the server which album to open.
    private func fixture(server: String, user: String, password: String) throws -> Fixture {
        let base = try XCTUnwrap(URL(string: server)).appendingPathComponent("api/v1")
        let login = try json(base.appendingPathComponent("auth/login"), body: ["username": user, "password": password, "device": "DetailUITests"])
        let token = try XCTUnwrap(login["token"] as? String, "sign-in failed")
        let list = try json(base.appendingPathComponent("albums").appending(queryItems: [URLQueryItem(name: "limit", value: "500")]), token: token)
        let albums = try XCTUnwrap(list["items"] as? [[String: Any]])
        let wanted = env["SLOPIFY_DETAIL_ALBUM"]
        let pick = wanted.flatMap { w in albums.first { $0["title"] as? String == w } }
            ?? albums.max { ($0["trackCount"] as? Int ?? 0) < ($1["trackCount"] as? Int ?? 0) }
        let summary = try XCTUnwrap(pick, "the library has no albums")
        let id = try XCTUnwrap(summary["id"] as? String)
        let album = try json(base.appendingPathComponent("albums/\(id)"), token: token)
        let artist = try XCTUnwrap(album["artist"] as? [String: Any])
        let titles = (album["tracks"] as? [[String: Any]] ?? []).compactMap { $0["title"] as? String }
        XCTAssertGreaterThanOrEqual(titles.count, 2, "the album needs two songs")
        return Fixture(albumId: id, albumTitle: album["title"] as? String ?? "", artistId: artist["id"] as? String ?? "",
                       artistName: artist["name"] as? String ?? "", firstTracks: Array(titles.prefix(2)))
    }

    private func json(_ url: URL, body: [String: Any]? = nil, token: String? = nil) throws -> [String: Any] {
        var req = URLRequest(url: url)
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        var result: Result<Data, Error> = .failure(URLError(.timedOut))
        let done = expectation(description: url.path)
        URLSession.shared.dataTask(with: req) { data, _, error in
            result = data.map { .success($0) } ?? .failure(error ?? URLError(.badServerResponse))
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 20)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: result.get()) as? [String: Any], "not an object: \(url.path)")
    }
}

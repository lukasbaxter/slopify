import XCTest

/// The whole app in one sitting, the way a person uses it: from a first start to signing out
/// and back in, across every feature, with a picture of every step (`SLOPIFY_UITEST_SHOTS`,
/// folder `journey`). The other suites test one feature each; this one is about the seams
/// between them: what one screen changes shows on the next.
final class JourneyUITests: UITestCase {
    override var launchesSignedIn: Bool { false }
    override var shotFolder: String? { "journey" }

    private let made = "Journey Mix"

    func testTheWholeApp() throws {
        // Left over from a run that failed half way.
        for p in try server.list("/playlists") where p["name"] as? String == made {
            try server.call("DELETE", "/playlists/\(p["id"] as? String ?? "")")
        }
        let tides = try server.titles(ofAlbum: "Tides")
        for t in try server.tracks(ofAlbum: "Tides").dropFirst(2) { _ = try? server.call("DELETE", "/likes/tracks/\(t["id"] as? String ?? "")") }

        // Home shows what was played last: the suites before this one pushed Tides out of its
        // shortcuts, a play from the album now brings it back.
        if let album = try server.album("Tides")["id"] as? String, let track = try server.tracks(ofAlbum: "Tides").first?["id"] as? String {
            try server.call("POST", "/plays", ["trackId": track, "id": UUID().uuidString, "listenedMs": 60_000,
                                               "at": Int(Date().timeIntervalSince1970 * 1000), "client": "uitest",
                                               "from": ["kind": "album", "id": album]])
        }

        // The session the server keeps is parked on a song this walk never plays: a tap on
        // the row of the song that is already current would carry on with that old queue.
        launch()
        let parked = try server.tracks(ofAlbum: "Ember - Single").compactMap { $0["id"] as? String }
        try server.play(parked, name: "Before", on: try server.phone())
        try server.quietSession()
        app.terminate()

        // MARK: First start: the server's address, then the account.
        launch(as: nil, start: .freshInstall)
        expect(app.staticTexts["Your Slopify server"], 20, "a first start does not ask for the server")
        shot("first-start")
        let address = app.textFields.element(boundBy: 0)
        address.tap()
        address.typeText(config.server.replacingOccurrences(of: "http://", with: ""))
        shot("server-typed")
        address.typeText("\n")
        let logIn = app.buttons["Log in"]
        expect(logIn, 15, "no sign-in form")
        signIn()
        shot("home")

        // MARK: Home: a tile zooms into its page.
        let tile = app.buttons["Tides"].firstMatch
        expect(tile, 20, "Home has no Tides shortcut")
        tile.tap()
        pause(0.12)
        shot("home-zooming")
        expect(trackRow(tides[0]), 15, "the album did not open")
        expect(backButton, 5)
        pause(0.8)
        shot("album-from-home")

        // MARK: Play: the row is the playing one, the mini player has it.
        trackRow(tides[0]).tap()
        expect(miniTitle, 15)
        eventually("the song in the mini player") { self.miniTitle.label == tides[0] }
        eventually("playback on the server", timeout: 15) { try self.server.session().playing && self.server.session().positionMs > 500 }
        XCTAssertEqual(miniToggle.label, "Pause")
        pause(0.8)
        shot("playing-mini-player")

        // MARK: The full player.
        openNowPlaying()
        XCTAssertEqual(npTitle.label, tides[0])
        shot("now-playing")

        // Lyrics follow the song.
        app.buttons["Lyrics"].firstMatch.tap()
        expect(element("lyric-0"), 10, "no lyrics shown")
        pause(4)
        shot("lyrics")
        app.buttons["Close"].firstMatch.tap()
        expect(queueButton, 5)

        // Scrub to the middle; the server agrees and it keeps playing.
        let bar = element("Seek")
        let duration = try XCTUnwrap(try server.session().durationMs)
        drag(point(on: bar, 0.05, 0.5), point(on: bar, 0.5, 0.5), velocity: .slow, hold: 0.1)
        eventually("the seek on the server") { abs(try self.server.session().positionMs - duration * 0.5) < 8000 }
        pause(0.5)
        shot("scrubbed")

        // Swipe the cover: the next song.
        drag(point(0.75, 0.35), point(0.3, 0.36))
        eventually("the next song after the cover swipe") { self.npTitle.label == tides[1] }
        eventually("the next song on the server") { try self.server.session().title == tides[1] }
        pause(0.6)
        shot("cover-swiped-next")

        // The queue: reorder, remove, undo.
        queueButton.tap()
        expect(app.staticTexts["queue-title"].firstMatch, 5, "the queue did not open")
        var titles: [String] { app.staticTexts.matching(identifier: "queue-title").allElementsBoundByIndex.map(\.label) }
        eventually("the queue rows") { titles.count >= 2 }
        let before = titles
        XCTAssertEqual(Array(before.prefix(2)), [tides[2], tides[3]])
        pause(0.5)
        shot("queue")
        let handle = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Drag to reorder'")).element(boundBy: 0)
        let h = point(on: handle)
        h.press(forDuration: 0.15, thenDragTo: moved(h, 0, 64 + 8), withVelocity: .slow, thenHoldForDuration: 0.2)
        eventually("the new order on screen") { Array(titles.prefix(2)) == [before[1], before[0]] }
        eventually("the new order on the server") { Array(try self.server.session().upNext.prefix(2)) == [before[1], before[0]] }
        shot("queue-reordered")
        // (The second row: with one song left the server tops the queue up with more, so the
        // queue's length says nothing here; the row's place does.)
        pause(1)
        let victim = titles[1]
        let second = point(on: app.staticTexts.matching(identifier: "queue-title").element(boundBy: 1))
        drag(moved(second, 60, 0), moved(second, -150, 4))
        let undo = app.buttons["queue-undo"]
        expect(undo, 4, "no Undo after removing a row")
        eventually("the row gone on the server") { try self.server.session().upNext.dropFirst().first != victim }
        shot("queue-removed")
        undo.tap()
        // Undo gives it back as a queued song, so it comes up under "Next in queue".
        eventually("the row back on the server") { try self.server.session().upNext.prefix(2).contains(victim) }
        eventually("the row back on screen") { titles.prefix(2).contains(victim) }
        pause(0.5)
        shot("queue-undone")
        // The queue's chevron closes the queue and the player under it: back on the album.
        app.buttons["Close panel"].firstMatch.tap()
        eventually("the queue closed onto the page") { !self.queueButton.exists && self.miniTitle.isHittable }
        expect(trackRow(tides[1]), 5, "the album page is not under the closed queue")
        pause(0.5)
        shot("queue-closed")
        openNowPlaying()

        // Like the song here; the lists show it later.
        let heart = app.buttons["np-like"]
        if heart.label != "Remove from Liked Songs" { heart.tap() }
        eventually("the heart in the player") { heart.label == "Remove from Liked Songs" }

        // Drag down: closed, the mini player is back.
        pause(2.5) // the toast
        drag(point(0.5, 0.30), point(0.52, 0.66), velocity: .slow)
        eventually("now playing closed by the drag") { !self.queueButton.exists && self.miniTitle.isHittable }
        expect(trackRow(tides[1]), 5, "the album page is not under the closed player")
        pause(0.5)
        shot("player-dismissed")

        // MARK: From the player to the song's artist, an album there, and back.
        openNowPlaying()
        app.buttons["More"].firstMatch.tap()
        let goToArtist = app.buttons["Go to artist"].firstMatch
        expect(goToArtist, 5, "the player's menu has no Go to artist")
        pause(0.4)
        shot("player-menu")
        goToArtist.tap()
        expect(app.staticTexts["Popular"], 15, "the artist page did not open")
        XCTAssertFalse(queueButton.exists, "the player stayed open over the artist page")
        pause(1.5)
        shot("artist-from-player")
        var release: XCUIElement?
        for _ in 0..<6 where release == nil {
            release = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Tides' AND NOT (label CONTAINS 'More options')"))
                .allElementsBoundByIndex.first { $0.isHittable && $0.frame.minY > 120 && $0.frame.maxY < self.miniTop }
            if release == nil { scrollUp() }
        }
        pause(0.5)
        shot("artist-releases")
        try XCTUnwrap(release, "no Tides release on the artist page").tap()
        expect(app.buttons["Save to Your Library"], 15, "the album did not open from the artist")
        expect(trackRow(tides[3]), 10)
        pause(0.8)
        shot("album-from-artist")

        // Swipe a row to the right: queued, and the page stays.
        let queued = trackRow(tides[3])
        reveal(queued)
        drag(point(on: queued, 0.3, 0.5), point(on: queued, 0.85, 0.6), hold: 0.05)
        expect(app.staticTexts["Added to queue"], 4, "no toast after the swipe")
        shot("row-swiped-to-queue")
        // (Queued songs come before the rest of the album: behind the one Undo put back.)
        eventually("the song among the queued ones on the server") { try self.server.session().upNext.prefix(2).contains(tides[3]) }

        // Swipe back twice: the artist, then the album opened from Home.
        pause(2.5)
        drag(point(0.3, 0.3), point(0.85, 0.34))
        expect(app.staticTexts["Popular"], 5, "the first swipe back did not show the artist")
        pause(0.8)
        shot("swiped-back-to-artist")
        // (Not from a song row: there the swipe queues.)
        drag(point(0.45, 0.19), point(0.95, 0.22))
        eventually("the second swipe back") { !self.app.staticTexts["Popular"].exists && self.trackRow(tides[1]).exists }
        pause(0.8)
        shot("swiped-back-to-album")
        tapBack()
        expect(app.buttons["Liked Songs"].firstMatch, 5, "Back did not return to Home")

        // MARK: Search: type, open a result.
        openTab("Search")
        expect(app.staticTexts["Start browsing"], 10)
        pause(0.8)
        shot("search")
        let field = app.textFields["search.field"]
        field.tap()
        field.typeText("tide")
        let song = element(startingWith: "Slack Tide, Song")
        expect(song, 10, "no result for the song")
        pause(0.8)
        shot("search-results")
        song.tap()
        expect(app.buttons["Save to Your Library"], 10, "the result did not open its album")
        pause(0.8)
        shot("search-result-opened")
        tapBack()
        app.buttons["search.cancel"].tap()
        expect(app.staticTexts["Start browsing"], 5)

        // MARK: Library: a new playlist, the playing song into it from the player's menu.
        openTab("Your Library")
        expect(row("Road Trip"), 15)
        pause(0.8)
        shot("library")
        app.buttons["Create playlist"].firstMatch.tap()
        let item = app.buttons["Playlist"].firstMatch
        expect(item, 3)
        item.tap()
        expect(app.staticTexts["Give your playlist a name"], 5)
        app.textFields.firstMatch.typeText(made)
        shot("playlist-naming")
        app.buttons["Create"].tap()
        expect(row(made), 8, "the new playlist is not in the list")
        pause(2.5)

        for step in 0..<2 {
            let playing = try XCTUnwrap(try server.session().title)
            openNowPlaying()
            app.buttons["More"].firstMatch.tap()
            let add = app.buttons["Add to playlist"].firstMatch
            expect(add, 5)
            add.tap()
            let target = app.buttons[made].firstMatch
            expect(target, 5, "the new playlist is not offered in Add to playlist")
            if step == 0 { pause(1.2); shot("add-to-playlist-sheet") }
            target.tap()
            let id = try XCTUnwrap(try server.playlistId(made))
            eventually("the song in the playlist on the server") { try self.server.songTitles(ofPlaylist: id).contains(playing) }
            if step == 0 {
                app.buttons["Next"].firstMatch.tap()
                eventually("the next song") { try self.server.session().title != playing }
            }
            pause(2.5)
            app.buttons["Close"].firstMatch.tap()
            eventually("now playing closed") { !self.queueButton.exists && self.miniTitle.isHittable }
        }
        let id = try XCTUnwrap(try server.playlistId(made))
        let songs = try server.songTitles(ofPlaylist: id)
        XCTAssertEqual(songs.count, 2)

        // The library row counts both songs without a reload; its page lists them.
        eventually("the playlist row shows 2 songs") { self.row(self.made).label.contains("2") }
        shot("library-after-adding")
        row(made).tap()
        expect(trackRow(songs[0]), 10, "the playlist page does not list the added songs")
        expect(trackRow(songs[1]), 5)
        pause(0.8)
        shot("playlist")
        holdAndDrag(trackRow(songs[0]), to: point(on: trackRow(songs[1]), 0.5, 0.85))
        eventually("the songs' new order on the server") { try self.server.songTitles(ofPlaylist: id) == [songs[1], songs[0]] }
        pause(0.5)
        shot("playlist-reordered")

        // MARK: Likes: a row's menu here, the heart in the player, Liked Songs.
        let likeMe = songs[0] == tides[1] ? songs[1] : songs[0]
        XCTAssertFalse(try server.likedTitles().contains(likeMe), "\(likeMe) is liked already")
        trackRow(likeMe).buttons["More options"].tap()
        let like = app.buttons["Add to Liked Songs"].firstMatch
        expect(like, 5, "the row's menu has no Add to Liked Songs")
        pause(0.4)
        shot("row-menu")
        like.tap()
        eventually("the like on the server") { try self.server.likedTitles().contains(likeMe) }
        pause(2.5)
        tapBack()
        row("Liked Songs").tap()
        expect(app.buttons["Sort"], 8, "Liked Songs did not open")
        expect(trackRow(likeMe), 8, "the song liked from a row is not in Liked Songs")
        expect(trackRow(tides[1]), 5, "the song liked in the player is not in Liked Songs")
        pause(0.8)
        shot("liked-songs")
        // The song that is playing now is the one liked last or the one before: its heart in the player says so.
        let now = try XCTUnwrap(try server.session().title)
        openNowPlaying()
        XCTAssertEqual(app.buttons["np-like"].label, try server.likedTitles().contains(now) ? "Remove from Liked Songs" : "Save to Liked Songs")
        app.buttons["Close"].firstMatch.tap()
        eventually("now playing closed") { !self.queueButton.exists && self.miniTitle.isHittable }
        tapBack()

        // MARK: Downloads: an album, with its progress, then done.
        _ = try? server.call("POST", "/session/pause")
        openTab("Search")
        field.tap()
        field.typeText("glass rivers")
        let albumRow = element(startingWith: "Glass Rivers")
        expect(albumRow, 10, "no album result")
        albumRow.tap()
        let download = app.buttons["Download for offline"].firstMatch
        // An earlier run on this simulator left the album on the phone: take it off first.
        let had = app.buttons["Downloaded"].firstMatch
        if !download.waitForExistence(timeout: 4), had.exists {
            had.tap()
            let remove = app.buttons["Remove"].firstMatch
            expect(remove, 5, "no question before removing a download")
            remove.tap()
            pause(4.5)
        }
        expect(download, 10, "the album page has no download button")
        download.tap()
        pause(0.3)
        shot("album-downloading")
        tapBack()
        app.buttons["search.cancel"].tap()
        drawerRow("Downloads")
        expect(app.staticTexts["Download quality"], 10, "Downloads did not open")
        expect(element(startingWith: "Glass Rivers"), 10, "the album is not in Downloads")
        shot("downloads-in-progress")
        eventually("the download finished", timeout: 90) { self.app.staticTexts["Downloaded"].exists && !self.app.staticTexts["Downloading"].exists }
        pause(0.5)
        shot("downloads-done")
        tapBack()
        // Its rows carry the downloaded mark on the album page.
        openTab("Your Library")
        openTab("Search")
        field.tap()
        field.typeText("glass rivers")
        expect(albumRow, 10)
        albumRow.tap()
        expect(app.buttons["Downloaded"].firstMatch, 10, "the album page does not say it is downloaded")
        pause(0.8)
        shot("album-downloaded")
        tapBack()
        app.buttons["search.cancel"].tap()

        // MARK: Settings: the theme repaints everything, the quality reaches the server.
        drawerRow("Settings")
        expect(app.staticTexts["Playback"], 5, "Settings did not open")
        pause(0.6)
        shot("settings")
        settingsRow("Streaming quality on phones").tap()
        let low = app.buttons["Low (96 kbps)"].firstMatch
        expect(low, 5, "the quality sheet did not open")
        pause(0.4)
        shot("settings-quality-sheet")
        low.tap()
        eventually("the quality on the server") { try self.server.object("GET", "/prefs")["phoneQuality"] as? String == "low" }
        let theme = settingsRow("Theme")
        reveal(theme)
        theme.tap()
        let paper = app.buttons["Paper"].firstMatch
        expect(paper, 5, "the theme sheet did not open")
        pause(0.4)
        shot("settings-theme-sheet")
        paper.tap()
        expect(app.staticTexts["Paper"], 5, "the row does not show Paper")
        pause(1.2)
        shot("theme-paper-settings")
        tapBack()
        pause(0.8)
        shot("theme-paper-search")
        openTab("Home")
        pause(1)
        shot("theme-paper-home")
        openTab("Your Library")
        pause(1)
        shot("theme-paper-library")
        row("Road Trip").tap()
        expect(trackRows.firstMatch, 10)
        pause(1)
        shot("theme-paper-playlist")
        openNowPlaying()
        shot("theme-paper-now-playing")
        app.buttons["Close"].firstMatch.tap()
        eventually("now playing closed") { !self.queueButton.exists && self.miniTitle.isHittable }
        tapBack()
        drawerRow("Settings")
        let reset = app.buttons["Reset to default"].firstMatch
        reveal(reset)
        reset.tap()
        expect(app.staticTexts["Classic"], 5, "Reset did not bring Classic back")
        tapBack()
        pause(0.8)
        shot("theme-classic-again")

        // MARK: History and Profile.
        drawerRow("Listening history")
        expect(app.staticTexts["Top tracks"].firstMatch, 15, "no statistics")
        pause(1.5)
        shot("history")
        for _ in 0..<12 { scrollUp(0.45) }
        pause(0.8)
        shot("history-end")
        tapBack()
        openDrawer()
        shot("drawer")
        app.staticTexts["View profile"].firstMatch.tap()
        XCTAssertTrue(waitGone(drawerMark))
        expect(app.buttons["Edit"].firstMatch, 10, "Profile did not open")
        pause(1.5)
        shot("profile")
        tapBack()

        // MARK: Sign out, sign in again: playback is as the server has it.
        let was = try server.session()
        openDrawer()
        app.buttons["Log out"].firstMatch.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Log out'")).allElementsBoundByIndex.last
        if !logIn.waitForExistence(timeout: 2) { confirm?.tap() }
        expect(logIn, 15, "Log out did not show the sign-in form")
        pause(0.6)
        shot("signed-out")
        signIn()
        expect(miniTitle, 15)
        eventually("the server's song in the mini player") { self.miniTitle.label == was.title }
        XCTAssertEqual(miniToggle.label, "Play", "it is paused on the server")
        XCTAssertFalse(try server.session().playing, "signing in started playback")
        pause(1)
        shot("signed-in-again")
        openNowPlaying()
        shot("signed-in-again-now-playing")
        // The searches made before signing out are gone with the sign-out.
        app.buttons["Close"].firstMatch.tap()
        eventually("now playing closed") { !self.queueButton.exists && self.miniTitle.isHittable }
        openTab("Search")
        field.tap()
        pause(0.8)
        XCTAssertFalse(app.staticTexts["Recent searches"].exists, "the recent searches survived the sign-out")
        shot("search-after-sign-in")
    }

    // MARK: Helpers

    /// Types the admin's name and password into the sign-in form.
    private func signIn() {
        let user = app.textFields.element(boundBy: 0)
        expect(user, 10)
        user.tap()
        user.typeText(config.user)
        let secure = app.secureTextFields.firstMatch
        secure.tap()
        secure.typeText(config.password)
        shot("login-typed")
        secure.typeText("\n")
        expect(tab("Your Library"), 30, "sign-in did not reach the shell")
        expect(app.buttons["Liked Songs"].firstMatch, 30, "Home did not show its shortcuts")
        pause(1.5)
    }

    private func settingsRow(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    }
}

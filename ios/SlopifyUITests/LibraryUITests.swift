import XCTest

/// Walks Your Library against a real server: chips, grid, find, a folder, creating and renaming
/// a playlist, dragging rows into a new order and into a folder, a playlist page (play, reorder,
/// remove), deleting, Liked Songs. What the server holds afterwards is read back through its API.
/// Needs a debug build and a server with a few playlists (one of at least three songs), a
/// folder, a saved album and a followed artist:
///   SLOPIFY_LIBRARY_UITEST_SERVER, SLOPIFY_LIBRARY_UITEST_USER, SLOPIFY_LIBRARY_UITEST_PASSWORD
/// (pass each as `TEST_RUNNER_<NAME>` to xcodebuild); skipped without them.
/// Optional: SLOPIFY_LIBRARY_UITEST_PLAYLIST (the one to open, default "Road Trip"), _OTHER (one
/// to drag above it, default "Morning Coffee"), _INTO (one to drag into the folder, default
/// "Empty One"), _FOLDER (default "Workouts"), _ALBUM and _ARTIST (a saved album and a followed
/// artist, default "Discovery", "Daft Punk"), _SHOTS (a folder for the screenshots).
final class LibraryUITests: XCTestCase {
    private var app: XCUIApplication!
    private var shots: String?
    private var step = 0
    private var server = ""
    private var token = ""
    private var names = Names()

    private struct Names {
        var playlist = "Road Trip", other = "Morning Coffee", into = "Empty One", folder = "Workouts", album = "Discovery", artist = "Daft Punk"
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let server = env["SLOPIFY_LIBRARY_UITEST_SERVER"], !server.isEmpty,
              let user = env["SLOPIFY_LIBRARY_UITEST_USER"], let password = env["SLOPIFY_LIBRARY_UITEST_PASSWORD"] else {
            throw XCTSkip("SLOPIFY_LIBRARY_UITEST_SERVER / _USER / _PASSWORD not set")
        }
        self.server = server
        shots = env["SLOPIFY_LIBRARY_UITEST_SHOTS"]
        func name(_ key: String, _ fallback: String) -> String { env["SLOPIFY_LIBRARY_UITEST_" + key] ?? fallback }
        names = Names(playlist: name("PLAYLIST", names.playlist), other: name("OTHER", names.other), into: name("INTO", names.into),
                      folder: name("FOLDER", names.folder), album: name("ALBUM", names.album), artist: name("ARTIST", names.artist))
        let signedIn = try XCTUnwrap(request("POST", "/auth/login", body: ["username": user, "password": password]) as? [String: Any])
        token = try XCTUnwrap(signedIn["token"] as? String, "could not sign in to the server")
        app = XCUIApplication()
        app.launchEnvironment["SLOPIFY_DEBUG_SERVER"] = server
        app.launchEnvironment["SLOPIFY_DEBUG_USER"] = user
        app.launchEnvironment["SLOPIFY_DEBUG_PASSWORD"] = password
        app.launch()
    }

    // MARK: - The server, asked directly

    private func request(_ method: String, _ path: String, body: [String: Any]? = nil) -> Any? {
        var req = URLRequest(url: URL(string: server + "/api/v1" + path)!)
        req.httpMethod = method
        if !token.isEmpty { req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        var out: Any?
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { data, _, _ in
            out = data.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 15)
        return out
    }

    /// Your Library as the server has it: "Workouts[Gym Mix]", "Road Trip", …
    private func libraryNames() -> [String] {
        func names(_ items: [[String: Any]]) -> [String] {
            items.map { e in
                let kind = e["kind"] as? String ?? ""
                if kind == "folder" {
                    let inside = names(e["items"] as? [[String: Any]] ?? []).joined(separator: ",")
                    return "\((e["folder"] as? [String: Any])?["name"] as? String ?? "?")[\(inside)]"
                }
                let thing = e[kind] as? [String: Any]
                return (thing?["name"] ?? thing?["title"]) as? String ?? "?"
            }
        }
        return names((request("GET", "/your-library") as? [String: Any])?["items"] as? [[String: Any]] ?? [])
    }

    private func playlistId(_ name: String) -> String? {
        (request("GET", "/playlists") as? [[String: Any]])?.first { $0["name"] as? String == name }?["id"] as? String
    }

    private func songTitles(ofPlaylist id: String) -> [String] {
        let items = (request("GET", "/playlists/\(id)") as? [String: Any])?["items"] as? [[String: Any]] ?? []
        return items.compactMap { ($0["track"] as? [String: Any])?["title"] as? String }
    }

    private func eventually(_ what: String, timeout: TimeInterval = 8, _ condition: () -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end { if condition() { return }; Thread.sleep(forTimeInterval: 0.3) }
        XCTFail(what)
    }

    // MARK: - The screen

    private func shot(_ name: String) {
        step += 1
        let image = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: image); a.name = name; a.lifetime = .keepAlways; add(a)
        guard let shots else { return }
        try? FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
        try? image.pngRepresentation.write(to: URL(fileURLWithPath: shots).appendingPathComponent(String(format: "%02d-%@.png", step, name)))
    }

    /// A library row or track row: its label begins with its name.
    private func row(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name + ",")).firstMatch
    }

    private func waitGone(_ e: XCUIElement, timeout: TimeInterval = 6) -> Bool {
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter().wait(for: [gone], timeout: timeout) == .completed
    }

    /// Hold a row until it lifts, then move it to `target` and let go.
    private func holdAndDrag(_ e: XCUIElement, to target: XCUICoordinate) {
        e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.4)
    }

    /// Swipes the list up until a row is clear of the mini player and the tab bar.
    private func reveal(_ e: XCUIElement) {
        let limit = app.buttons["Your Library"].firstMatch.frame.minY - 72
        for _ in 0..<5 where e.frame.maxY > limit {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)), withVelocity: .fast, thenHoldForDuration: 0.3)
            Thread.sleep(forTimeInterval: 0.6)
        }
        XCTAssertLessThanOrEqual(e.frame.maxY, limit, "the swipe did not scroll the list")
    }

    /// The chevron of a detail page. Its accessibility frame is the whole top bar, so the tap
    /// goes where the chevron is drawn.
    private func goBack() {
        let custom = app.buttons["Go back"].firstMatch
        XCTAssertTrue(custom.waitForExistence(timeout: 5))
        if custom.frame.width > 100 { custom.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 1)).withOffset(CGVector(dx: 32, dy: -28)).tap() }
        else { custom.tap() }
    }

    func testYourLibraryPlaylistsAndLikedSongs() throws {
        let made = "UI Test List", renamed = "Renamed List"
        // Left over from a run that failed half way.
        for p in request("GET", "/playlists") as? [[String: Any]] ?? [] {
            guard let name = p["name"] as? String, let id = p["id"] as? String, name.contains(made) || name.contains(renamed) else { continue }
            _ = request("DELETE", "/playlists/\(id)")
        }

        // The tab: header, chips, the sort row, Liked Songs first, then the library.
        let tab = app.buttons["Your Library"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30), "the shell did not come up")
        tab.tap()
        let playlist = row(names.playlist), other = row(names.other), folder = row(names.folder)
        XCTAssertTrue(playlist.waitForExistence(timeout: 15), "no playlist \(names.playlist) in the library")
        XCTAssertTrue(row("Liked Songs").exists)
        XCTAssertTrue(app.staticTexts["Recents"].exists)
        XCTAssertTrue(folder.exists, "no folder \(names.folder)")
        Thread.sleep(forTimeInterval: 1) // covers
        shot("library")

        // A chip narrows the list to one kind, hides the other chips and shows the round ×.
        app.buttons["Albums"].firstMatch.tap()
        XCTAssertTrue(row(names.album).waitForExistence(timeout: 5), "the saved album is not under Albums")
        XCTAssertFalse(playlist.exists)
        XCTAssertFalse(app.buttons["Playlists"].exists)
        shot("chip-albums")
        app.buttons["Clear filter"].tap()
        app.buttons["Artists"].firstMatch.tap()
        XCTAssertTrue(row(names.artist).waitForExistence(timeout: 5), "the followed artist is not under Artists")
        shot("chip-artists")
        app.buttons["Artists"].firstMatch.tap() // the lit chip again clears it
        XCTAssertTrue(playlist.waitForExistence(timeout: 5))
        app.buttons["Playlists"].firstMatch.tap()
        XCTAssertTrue(row("Liked Songs").exists)
        XCTAssertFalse(folder.exists, "a filter shows no folders")
        shot("chip-playlists")
        app.buttons["Clear filter"].tap()

        // Grid and back.
        app.buttons["Grid view"].tap()
        XCTAssertTrue(app.buttons["List view"].waitForExistence(timeout: 3))
        Thread.sleep(forTimeInterval: 0.8)
        shot("grid")
        app.buttons["List view"].tap()

        // Find in Your Library.
        app.buttons["Find in Your Library"].firstMatch.tap()
        let find = app.textFields.firstMatch
        XCTAssertTrue(find.waitForExistence(timeout: 3))
        find.typeText(String(names.playlist.prefix(4)).lowercased())
        XCTAssertTrue(waitGone(other), "the find kept \(names.other)")
        XCTAssertTrue(playlist.exists)
        shot("find")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(other.waitForExistence(timeout: 5))

        // A folder opens in place; what it holds is set in.
        let before = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Playlist")).count
        folder.tap()
        eventually("the folder did not open") { self.app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Playlist")).count > before }
        shot("folder-open")
        folder.tap()
        eventually("the folder did not shut") { self.app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Playlist")).count == before }

        // +: the create sheet, the naming page, the new playlist.
        app.buttons["Create playlist"].firstMatch.tap()
        let item = app.buttons["Playlist"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["Generated playlist (AI)"].exists)
        shot("create-sheet")
        item.tap()
        XCTAssertTrue(app.staticTexts["Give your playlist a name"].waitForExistence(timeout: 5))
        let field = app.textFields.firstMatch
        field.typeText(made)
        shot("naming")
        app.buttons["Create"].tap()
        XCTAssertTrue(row(made).waitForExistence(timeout: 8), "the new playlist is not in the list")
        XCTAssertNotNil(playlistId(made), "the server has no playlist \(made)")
        shot("created")

        // Hold without moving: the row's menu. Edit details opens its page and then the dialog.
        row(made).press(forDuration: 0.9)
        let edit = app.buttons["Edit details"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 4), "the hold did not open the menu")
        XCTAssertTrue(app.buttons["Pin playlist"].exists)
        shot("row-menu")
        edit.tap()
        XCTAssertTrue(app.buttons["Save"].waitForExistence(timeout: 6), "Edit details did not open")
        // The field has the keyboard, the caret after the name.
        app.textFields.firstMatch.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: made.count + 2) + renamed)
        shot("edit-details")
        app.buttons["Save"].tap()
        eventually("the server did not rename the playlist") { self.playlistId(renamed) != nil }
        XCTAssertTrue(app.staticTexts[renamed].firstMatch.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 2.5) // the toast
        goBack()
        XCTAssertTrue(row(renamed).waitForExistence(timeout: 5))

        // A swipe on the rows scrolls (it is not a hold): the last rows come clear of the tab bar.
        reveal(other); reveal(playlist)

        // Hold and drag: one playlist above another.
        if other.frame.minY > playlist.frame.minY {
            holdAndDrag(other, to: playlist.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)))
        } else {
            holdAndDrag(playlist, to: other.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)))
        }
        eventually("the server did not get the new order") {
            let now = self.libraryNames()
            guard let a = now.firstIndex(of: self.names.other), let b = now.firstIndex(of: self.names.playlist) else { return false }
            return a + 1 == b
        }
        XCTAssertLessThan(other.frame.minY, playlist.frame.minY)
        shot("dragged-above")

        // Hold and drag onto the middle of a folder: into it.
        let into = row(names.into)
        XCTAssertTrue(into.isHittable)
        holdAndDrag(into, to: folder.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
        eventually("the server did not put it in the folder") {
            self.libraryNames().contains { $0.hasPrefix(self.names.folder + "[") && $0.contains(self.names.into) }
        }
        folder.tap()
        XCTAssertTrue(into.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        shot("dragged-into-folder")
        // And out again: let go on the folder's upper edge, it lands just above the folder.
        holdAndDrag(into, to: folder.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)))
        eventually("the server did not take it out of the folder") {
            let now = self.libraryNames()
            guard let a = now.firstIndex(of: self.names.into), let b = now.firstIndex(where: { $0.hasPrefix(self.names.folder + "[") }) else { return false }
            return a + 1 == b
        }
        shot("dragged-out")
        folder.tap()

        // A playlist page: hero, the songs; a tap plays from there.
        let id = try XCTUnwrap(playlistId(names.playlist))
        let songs = songTitles(ofPlaylist: id)
        XCTAssertGreaterThanOrEqual(songs.count, 3, "\(names.playlist) needs three songs")
        reveal(playlist)
        playlist.tap()
        let first = row(songs[0])
        XCTAssertTrue(first.waitForExistence(timeout: 10), "the playlist page did not show its songs")
        Thread.sleep(forTimeInterval: 1)
        shot("playlist")
        first.tap()
        let mini = app.descendants(matching: .any)["miniplayer"].firstMatch
        XCTAssertTrue(mini.waitForExistence(timeout: 10), "no mini player")
        eventually("the mini player shows another song") { mini.staticTexts[songs[0]].exists || mini.label.contains(songs[0]) }
        Thread.sleep(forTimeInterval: 1)
        shot("playing")
        app.buttons["Pause"].firstMatch.tap()

        // Hold and drag a song: the first below the second; the server has the new order.
        let second = row(songs[1])
        holdAndDrag(first, to: second.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85)))
        var expected = songs
        expected.swapAt(0, 1)
        eventually("the server did not get the songs' new order") { self.songTitles(ofPlaylist: id) == expected }
        XCTAssertLessThan(second.frame.minY, first.frame.minY)
        shot("songs-reordered")

        // Hold without moving: the song's menu, with "Remove from this playlist".
        reveal(row(expected[2]))
        row(expected[2]).press(forDuration: 0.9)
        let remove = app.buttons["Remove from this playlist"].firstMatch
        _ = remove.waitForExistence(timeout: 4)
        shot("song-menu")
        XCTAssertTrue(remove.exists, "the hold did not open the song's menu")
        remove.tap()
        expected.remove(at: 2)
        eventually("the server still has the removed song") { self.songTitles(ofPlaylist: id) == expected }
        XCTAssertTrue(waitGone(row(songs[2])) || songs.filter { $0 == songs[2] }.count > 1)
        shot("song-removed")
        Thread.sleep(forTimeInterval: 2.5) // the toast
        goBack()

        // Delete the playlist made above, from its row's menu.
        XCTAssertTrue(row(renamed).waitForExistence(timeout: 5))
        row(renamed).press(forDuration: 0.9)
        let delete = app.buttons["Delete"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 4))
        delete.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Delete'")).allElementsBoundByIndex.last
        XCTAssertTrue(app.staticTexts["Delete \"\(renamed)\"?"].waitForExistence(timeout: 4), "no confirm")
        shot("delete-confirm")
        confirm?.tap()
        XCTAssertTrue(waitGone(row(renamed)), "the deleted playlist is still in the list")
        eventually("the server still has the playlist") { self.playlistId(renamed) == nil }
        shot("deleted")

        // Liked Songs: the find bar, the gradient tile, the songs; Sort.
        row("Liked Songs").tap()
        XCTAssertTrue(app.buttons["Sort"].waitForExistence(timeout: 8), "Liked Songs did not open")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS ', More options'")).firstMatch.waitForExistence(timeout: 8), "no liked songs")
        Thread.sleep(forTimeInterval: 1)
        shot("liked-songs")
        app.buttons["Sort"].tap()
        XCTAssertTrue(app.buttons["Title"].waitForExistence(timeout: 4))
        shot("liked-sort")
        app.buttons["Title"].tap()
        Thread.sleep(forTimeInterval: 0.8)
        shot("liked-by-title")
    }
}

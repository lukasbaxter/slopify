import XCTest

/// Playback with the app in the background: the sound carries on, the phone keeps telling the
/// server where it is, and at the end of a song it moves to the next one by itself.
final class BackgroundUITests: UITestCase {
    func testPlaybackCarriesOnAndAdvancesInTheBackground() throws {
        // Short songs (25 to 31 s), so one ends while the app is away.
        let songs = try server.tracks(ofAlbum: "Low Tide EP")
        let titles = songs.compactMap { $0["title"] as? String }
        try server.play(songs.compactMap { $0["id"] as? String }, name: "Low Tide EP", on: try server.phone())
        eventually("playback on the phone", timeout: 15) { let s = try self.server.session(); return s.playing && s.positionMs > 500 }
        XCTAssertEqual(try server.session().title, titles[0])

        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        expect(springboard.icons["Slopify"], 8, "the home screen did not show")
        pause(1)
        XCTAssertEqual(app.state, .runningBackground)
        shot("home-screen")

        // The reported position moves on, from the phone's own reports (not the server's clock).
        let reported: () throws -> Double = { try self.server.session().raw["positionMs"] as? Double ?? 0 }
        let p1 = try reported()
        eventually("a later position reported from the background", timeout: 12) { try reported() > p1 + 3000 }
        XCTAssertEqual(app.state, .runningBackground, "the app was suspended or ended while playing")

        // The end of the song: the next one starts, still in the background, and the one after.
        eventually("the second song, in the background", timeout: 45) { let s = try self.server.session(); return s.title == titles[1] && s.playing }
        let q1 = try reported()
        eventually("the second song moving", timeout: 12) { try reported() > q1 + 3000 && self.server.session().title == titles[1] }
        eventually("the third song, in the background", timeout: 45) { let s = try self.server.session(); return s.title == titles[2] && s.playing }
        XCTAssertEqual(app.state, .runningBackground, "the app was suspended or ended while playing")
        XCTAssertEqual(try server.session().deviceKind, "phone")

        // Back in front: the screen has caught up.
        app.activate()
        eventually("the mini player on the third song") { self.miniTitle.label == titles[2] }
        XCTAssertEqual(miniToggle.label, "Pause")
        shot("back-in-front")
    }
}

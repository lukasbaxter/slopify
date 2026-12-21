import XCTest

/// Pages the app is started into: a widget tap opens its link before the tab's root page has
/// ever been on screen. The page has to show, and its gestures have to work from there.
final class ColdStartUITests: UITestCase {
    override var launchesSignedIn: Bool { false }

    private func open(_ link: String) {
        XCUIDevice.shared.system.open(URL(string: link)!)
    }

    /// Swipe right goes back on a page pushed before the root was on screen.
    func testSwipeBackOnAPagePushedBeforeTheRoot() throws {
        let album = try server.album("Glass Rivers")
        launch(route: "album:\(album["id"] as? String ?? "")")
        expect(trackRow("Meltwater"), 30, "the album page did not open")
        pause(0.6)
        drag(point(0.3, 0.3), point(0.85, 0.34))
        let home = app.buttons["Liked Songs"].firstMatch
        expect(home, 5, "the swipe did not go back to Home")
        eventually("Home on screen") { home.isHittable }
        // And on the root the same swipe opens the drawer.
        pause(0.6)
        drag(point(0.3, 0.55), point(0.8, 0.6))
        expect(drawerMark, 3, "a swipe right on the root did not open the drawer")
    }

    /// The links the widgets carry open their pages, in a running app and from a cold start.
    func testWidgetLinksOpenTheirPagesWarmAndCold() throws {
        let album = try XCTUnwrap(try server.album("Paper Boats")["id"] as? String)
        let playlist = try XCTUnwrap(try server.playlistId("Road Trip"))
        let artist = try XCTUnwrap((try server.album("Paper Boats")["artist"] as? [String: Any])?["id"] as? String)
        launch()
        expect(app.buttons["Liked Songs"].firstMatch, 30, "Home did not show")

        // Warm.
        open("slopify-widget://album/\(album)")
        expect(trackRow("Origami"), 10, "the album link did not open the album")
        shot("warm-album")
        open("slopify-widget://playlist/\(playlist)")
        expect(trackRow("Low Water"), 10, "the playlist link did not open the playlist")
        open("slopify-widget://artist/\(artist)")
        expect(app.staticTexts["Popular"], 10, "the artist link did not open the artist")
        shot("warm-artist")
        open("slopify-widget://now")
        expect(queueButton, 10, "the now playing link did not open the player")
        // A link while the player is open closes it and shows the page.
        open("slopify-widget://album/\(album)")
        eventually("the player closed for the page") { !self.queueButton.exists && self.trackRow("Origami").isHittable }

        // Cold: the app is not running; the link starts it.
        app.terminate()
        open("slopify-widget://album/\(album)")
        expect(trackRow("Origami"), 30, "a cold start from the album link did not open the album")
        pause(0.8)
        shot("cold-album")
        drag(point(0.3, 0.3), point(0.85, 0.34))
        let home = app.buttons["Liked Songs"].firstMatch
        expect(home, 8, "the swipe did not go back to Home after a cold start")
        eventually("Home on screen") { home.isHittable }
        app.terminate()
        open("slopify-widget://now")
        expect(queueButton, 30, "a cold start from the now playing link did not open the player")
        shot("cold-now-playing")
    }
}

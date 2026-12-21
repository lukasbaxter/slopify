import XCTest
@testable import Slopify

private func menuTrack(_ id: String, artists: [String] = ["A"], ids: [String] = ["a1"], album: String = "Alb", albumId: String = "al1") -> Track {
    makeTrack(id, artists: zip(ids, artists).map { (id: $0.0, name: $0.1) }, album: album, albumId: albumId)
}

private func menuPlaylist(_ id: String, _ name: String) -> PlaylistSummary {
    PlaylistSummary(id: id, name: name, art: nil, trackCount: 0, durationMs: 0, createdAt: 0, updatedAt: 0)
}

private func labels(_ items: [MenuItem]) -> [String] { items.map { $0.kind == .separator ? "—" : $0.label } }

/// The shared track row menu (UI.md 5.4.5).
@MainActor
final class TrackMenuTests: XCTestCase {
    func testOnlineMenuOrder() {
        let t = menuTrack("1")
        let s = TrackMenu.State(track: t, liked: false, excluded: false, playlists: [menuPlaylist("pl_1", "Road")])
        let items = TrackMenu.items(s, .init())
        XCTAssertEqual(labels(items), [L("Add to queue"), L("Add to playlist"), L("Add to Liked Songs"), L("Exclude from your taste profile"), "—",
                                       L("Go to song radio"), L("Go to artist"), L("Go to album"), L("Share")])
        XCTAssertEqual(labels(items[1].sub ?? []), [L("New playlist"), "—", "Road"])
        XCTAssertFalse(labels(items).contains(L("Sync Lyrics")), "went with the lyric sync tool")
    }

    func testLikedExcludedAndSeveralArtists() {
        let t = menuTrack("1", artists: ["A", "B"], ids: ["a1", "b1"])
        let s = TrackMenu.State(track: t, liked: true, excluded: true)
        let items = TrackMenu.items(s, .init())
        XCTAssertTrue(labels(items).contains(L("Remove from Liked Songs")))
        XCTAssertTrue(labels(items).contains(L("Include in your taste profile")))
        let artist = items.first { $0.label == L("Go to artist") }
        XCTAssertEqual(artist?.sub?.map(\.label), ["A", "B"])
        XCTAssertEqual(labels(items[1].sub ?? []), [L("New playlist")], "no separator without playlists")
    }

    func testOfflineKeepsArtistAndAlbumOnly() {
        let t = menuTrack("1", artists: ["A", "B"], ids: ["a1", "b1"])
        let off = TrackMenu.items(.init(track: t, liked: false, excluded: false, offline: true), .init())
        XCTAssertEqual(labels(off), [L("Go to artist"), L("Go to album")])
        XCTAssertEqual(off[0].sub?.count, 2)
        let kept = TrackMenu.items(.init(track: t, liked: false, excluded: false, downloaded: true, offline: true), .init())
        // The offline menu keeps the inner separator.
        XCTAssertEqual(labels(kept), [L("Add to queue"), "—", L("Go to artist"), L("Go to album")])
    }

    func testActionsRunWithTheTrack() {
        var opened: String?
        var liked: Bool?
        let t = menuTrack("1")
        var a = TrackMenu.Actions()
        a.openAlbum = { opened = $0 }
        a.like = { _, on in liked = on }
        let items = TrackMenu.items(.init(track: t, liked: false, excluded: false), a)
        items.first { $0.label == L("Go to album") }?.action?()
        items.first { $0.label == L("Add to Liked Songs") }?.action?()
        XCTAssertEqual(opened, "al1")
        XCTAssertEqual(liked, true)
    }

    func testRemoveOnlyWhenThePageGivesIt() {
        let t = menuTrack("1")
        XCTAssertFalse(labels(TrackMenu.items(.init(track: t, liked: false, excluded: false), .init())).contains(L("Remove from this playlist")))
        var removed: String?
        var a = TrackMenu.Actions()
        a.remove = { removed = $0.id }
        let items = TrackMenu.items(.init(track: t, liked: false, excluded: false), a)
        XCTAssertEqual(labels(items)[2], L("Remove from this playlist"))
        items[2].action?()
        XCTAssertEqual(removed, "1")
    }

    func testPlaylistRowsAddTheTrack() {
        var added: (String, String)?
        var a = TrackMenu.Actions()
        a.addTo = { p, t in added = (p.id, t.id) }
        let items = TrackMenu.items(.init(track: menuTrack("9"), liked: false, excluded: false, playlists: [menuPlaylist("p1", "Road")]), a)
        items[1].sub?.last?.action?()
        XCTAssertEqual(added?.0, "p1")
        XCTAssertEqual(added?.1, "9")
    }

    /// Now playing: no taste-profile row, trailing rows after Share.
    func testNowPlayingStyle() {
        let t = menuTrack("1")
        let s = TrackMenu.State(track: t, liked: false, excluded: false, style: .nowPlaying, trailing: [MenuItem("Sleep timer")])
        let items = TrackMenu.items(s, .init())
        XCTAssertEqual(labels(items), [L("Add to queue"), L("Add to playlist"), L("Add to Liked Songs"), "—",
                                       L("Go to song radio"), L("Go to artist"), L("Go to album"), L("Share"), "Sleep timer"])
    }

    func testNobodyCreditedFallsBackToTheAlbumArtist() {
        var t = menuTrack("1", artists: [], ids: [])
        t.albumArtist = ArtistRef(id: "va", name: "Various Artists")
        var opened: String?
        var a = TrackMenu.Actions()
        a.openArtist = { opened = $0 }
        TrackMenu.items(.init(track: t, liked: false, excluded: false), a).first { $0.label == L("Go to artist") }?.action?()
        XCTAssertEqual(opened, "va")
    }

    func testNewPlaylistName() {
        XCTAssertEqual(TrackMenu.newPlaylistName(menuTrack("1", album: "OK Computer")), "OK Computer")
        XCTAssertEqual(TrackMenu.newPlaylistName(menuTrack("1", album: "")), L("My Playlist"))
        XCTAssertEqual(TrackMenu.newPlaylistName(nil), L("My Playlist"))
    }

    func testShareURL() {
        XCTAssertEqual(TrackMenu.shareURL(main: "https://music.example.org//", .album(id: "abc"))?.absoluteString, "https://music.example.org/album/abc")
        XCTAssertEqual(TrackMenu.shareURL(main: "https://example.org/music", .artist(id: "a/b"))?.absoluteString, "https://example.org/music/artist/a%2Fb")
        XCTAssertEqual(TrackMenu.shareURL(main: "https://music.example.org", .track(id: "t 1", albumId: "abc"))?.absoluteString,
                       "https://music.example.org/album/abc?track=t%201")
        XCTAssertEqual(TrackMenu.shareTitle("Song", by: "Band"), "Song — Band")
        XCTAssertEqual(TrackMenu.shareTitle("Song", by: ""), "Song")
        XCTAssertEqual(TrackMenu.shareBy(menuTrack("1", artists: ["A", "B"], ids: ["a", "b"])), "A, B")
    }
}

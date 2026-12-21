import XCTest
@testable import Slopify

func homeAlbum(_ id: String, title: String? = nil) -> AlbumSummary {
    AlbumSummary(id: id, title: title ?? "Album \(id)", artist: ArtistRef(id: "x", name: "X"), year: nil, art: nil, trackCount: 1, durationMs: 1, addedAt: 0)
}

func homePlaylist(_ id: String, name: String? = nil) -> PlaylistSummary {
    PlaylistSummary(id: id, name: name ?? "Playlist \(id)", art: nil, trackCount: 1, durationMs: 1, createdAt: 0, updatedAt: 0)
}

func homeMix(_ id: String, kind: Mix.Kind, title: String = "", description: String = "", art: String? = nil, artists: [String] = []) -> Mix {
    Mix(id: id, kind: kind, title: title, description: description, art: art, artists: artists, count: 50, day: "2026-12-21")
}

@MainActor
final class HomeLogicTests: XCTestCase {
    override func setUp() { Localizer.shared.setUserPick("en") }

    private func top(_ id: String, _ artists: [(id: String, name: String)], plays: Int) -> GetHomeResponse.TopTrack {
        .init(plays: plays, track: makeTrack(id, artists: artists))
    }

    func testTopArtistsScoreOnePlusPlaysPerSongAndTiesKeepTheirOrder() {
        let ranked = HomeLogic.rankTopArtists([
            top("1", [("a", "A")], plays: 2),
            top("2", [("b", "B"), ("c", "C")], plays: 5),
            top("3", [("a", "A")], plays: 2),
        ])
        // a: 3 + 3, b: 6, c: 6. Equal scores stay in the order they were first seen.
        XCTAssertEqual(ranked.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(HomeLogic.rankTopArtists([top("1", [("a", "A")], plays: 0), top("2", [("b", "B")], plays: 9)]).map(\.id), ["b", "a"])
    }

    func testJumpBackInIsWhoeverWasPlayedLastOnceEach() {
        let plays = [makeTrack("1", artists: [("b", "B")]), makeTrack("2", artists: [("a", "A"), ("b", "B")]), makeTrack("3", artists: [("c", "C")])]
        XCTAssertEqual(HomeLogic.lastPlayedArtists(plays).map(\.id), ["b", "a", "c"])
        let many = (0..<40).map { makeTrack("\($0)", artists: [("a\($0)", "N")]) }
        XCTAssertEqual(HomeLogic.lastPlayedArtists(many).count, 16)
    }

    func testTileTitleStripsSuffixes() {
        XCTAssertEqual(HomeLogic.tileTitle("Song (feat. Someone)"), "Song")
        XCTAssertEqual(HomeLogic.tileTitle("Album [Deluxe Edition]"), "Album")
        XCTAssertEqual(HomeLogic.tileTitle("Track - 2011 Remaster"), "Track")
        XCTAssertEqual(HomeLogic.tileTitle("Track – Radio Edit"), "Track")
        XCTAssertEqual(HomeLogic.tileTitle("Live at Leeds"), "Live at Leeds")
        XCTAssertEqual(HomeLogic.tileTitle("Mixtape (Live)"), "Mixtape")
        XCTAssertEqual(HomeLogic.tileTitle("(Remastered)"), "(Remastered)")
    }

    func testShortcutsOrderFillAndCap() {
        // What was picked and played from, newest first; then playlists and library albums not yet there.
        let artist = ArtistSummary(id: "a1", name: "Artist", art: nil, albumCount: 1, trackCount: 1)
        let recents: [HomeShortcut] = [.album(homeAlbum("r1")), .artist(artist), .playlist(homePlaylist("p2", name: "Old name")), .unknown("show")]
        let playlists = [homePlaylist("p1"), homePlaylist("p2", name: "New name")]
        let got = HomeLogic.shortcuts(recents: recents, playlists: playlists, albums: [homeAlbum("r1"), homeAlbum("l1")])
        XCTAssertEqual(got.map(\.id), ["__liked__", "al:r1", "ar:a1", "pl:p2", "pl:p1", "al:l1"])
        // A playlist shows as the account's own list has it.
        XCTAssertEqual(got[3].title, "New name")
        XCTAssertEqual(got[2].route, .artist(id: "a1"))

        let full = HomeLogic.shortcuts(recents: [], playlists: [], albums: (0..<20).map { homeAlbum("\($0)") })
        XCTAssertEqual(full.count, 8)
        XCTAssertEqual(HomeLogic.shortcuts(recents: [], playlists: [], albums: []), [.liked])
    }

    func testSectionsFollowTheChipsAndHideEmptyShelves() {
        let all = HomeLogic.Counts(mixes: 1, topMixes: 1, years: 1, recentArtists: 1, topArtists: 1)
        XCTAssertEqual(HomeLogic.sections(filter: .all, counts: all), [.shortcuts, .madeForYou, .topMixes, .jumpBackIn, .topArtists, .topSongs])
        XCTAssertEqual(HomeLogic.sections(filter: .music, counts: all), [.shortcuts, .madeForYou, .topMixes, .topSongs])
        XCTAssertEqual(HomeLogic.sections(filter: .artists, counts: all), [.jumpBackIn, .topArtists])
        XCTAssertEqual(HomeLogic.sections(filter: .all, counts: .init()), [.shortcuts])
    }

    func testDailyMixIsNumberedAndColouredByItsPlaceOnHome() {
        let mix = homeMix("daily:ar9", kind: .daily, title: "Daily Mix", description: "Around X", artists: ["A", "B", "C"])
        let made = HomeLogic.made(mix, place: 1, artistPicture: "photo")
        XCTAssertEqual(made.title, "Daily Mix 2")
        XCTAssertEqual(made.sub, "A, B, C and more")
        XCTAssertEqual(made.color, Theme.Fixed.mixPalette[1])
        // A mix without a picture of its own: the photo of the artist it is built around.
        XCTAssertEqual(made.art, "photo")

        var own = mix; own.art = "art1"
        XCTAssertEqual(HomeLogic.made(own, place: 9, artistPicture: "photo"), .init(title: "Daily Mix 10", sub: "A, B, C and more", art: "art1", color: Theme.Fixed.mixPalette[1]))
        // Not on Home (opened from a link): its own title, a colour that stays with its id.
        XCTAssertEqual(HomeLogic.made(mix, place: -1).title, "Daily Mix")
        XCTAssertEqual(HomeLogic.made(mix, place: -1).color, HomeLogic.seedColor("daily:ar9"))
    }

    func testOtherMixesSayWhoIsInThemOrWhatTheyAre() {
        XCTAssertEqual(HomeLogic.made(homeMix("genre:Rock", kind: .genre, title: "Rock Mix", description: "Rock", artists: ["A"]), place: -1).sub, "A and more")
        XCTAssertEqual(HomeLogic.made(homeMix("genre:Rock", kind: .genre, title: "Rock Mix", description: "Rock"), place: -1).sub, "Rock")
        XCTAssertEqual(HomeLogic.made(homeMix("decade:1990", kind: .decade, title: "90s Mix", description: "The nineties", artists: ["A"]), place: -1).sub, "The nineties")
        XCTAssertEqual(HomeLogic.made(homeMix("decade:1990", kind: .decade, title: "90s Mix", artists: ["A"]), place: -1).sub, "A and more")
        XCTAssertEqual(HomeLogic.dailySeed("daily:ar9"), "ar9")
        XCTAssertNil(HomeLogic.dailySeed("genre:Rock"))
    }

    func testStationHeader() {
        let tracks = [
            makeTrack("t1", artists: [("a", "A")], albumId: "al1"), makeTrack("t2", artists: [("a", "A")], albumId: "al2"),
            makeTrack("t3", artists: [("b", "B"), ("z", "Z")]), makeTrack("t4", artists: [("c", "C")]), makeTrack("t5", artists: [("d", "D")]),
        ].enumerated().map { i, t in var t = t; t.art = "art\(i + 1)"; return t }
        let seed = RadioSeed(kind: .album, id: "al2")
        let made = HomeLogic.radio(seed: seed, name: "Kid A", tracks: tracks, art: nil)
        XCTAssertEqual(made.title, "Kid A Radio")
        XCTAssertEqual(made.sub, "A, B, C and more")
        XCTAssertEqual(made.color, HomeLogic.seedColor("al2"))
        XCTAssertEqual(HomeLogic.radioTitle(nil), "")
        // The cover is what the station is around.
        XCTAssertEqual(HomeLogic.radioArt(seed: seed, tracks: tracks, artistPicture: nil, playlistPicture: nil), "art2")
        XCTAssertEqual(HomeLogic.radioArt(seed: .init(kind: .track, id: "t3"), tracks: tracks, artistPicture: nil, playlistPicture: nil), "art3")
        XCTAssertEqual(HomeLogic.radioArt(seed: .init(kind: .artist, id: "a"), tracks: tracks, artistPicture: "photo", playlistPicture: nil), "photo")
        XCTAssertEqual(HomeLogic.radioArt(seed: .init(kind: .playlist, id: "p"), tracks: tracks, artistPicture: nil, playlistPicture: nil), "art1")
    }

    func testTopSongsOfAYear() {
        let made = HomeLogic.topSongs(year: 2026, place: 9, art: "a", currentYear: 2026)
        XCTAssertEqual(made, .init(title: "Top Songs 2026", sub: "Your most played songs of 2026 so far", art: "a", color: Theme.Fixed.topPalette[1]))
        XCTAssertEqual(HomeLogic.topSongsSub(2024, currentYear: 2026), "The songs you played most in 2024")
    }

    func testTotalShortAndMixStats() {
        XCTAssertEqual(HomeLogic.totalShort(ms: 579_400), "9min 39sec")
        XCTAssertEqual(HomeLogic.totalShort(ms: 11_220_000), "3h 7min")
        XCTAssertEqual(HomeLogic.mixStats(sub: "Daft Punk and more", totalMs: 9_060_000), "Daft Punk and more • 2h 31min")
        XCTAssertEqual(HomeLogic.mixStats(sub: "X and more", totalMs: 0), "X and more")
        XCTAssertEqual(HomeLogic.mixStats(sub: nil, totalMs: 60_000), "1min 0sec")
    }

    func testTimeZoneOffsetIsMinutesBehindUTC() {
        XCTAssertEqual(HomeLogic.tzOffset(TimeZone(secondsFromGMT: 3600)!), -60)
        XCTAssertEqual(HomeLogic.tzOffset(TimeZone(secondsFromGMT: -5 * 3600)!), 300)
    }

    func testAPageKnowsItsOwnPlayContext() {
        let mine = PlayBody.Source.tracks(.init(ids: ["1"], name: "Daily Mix 1"))
        XCTAssertTrue(HomeMixPage.isContext(PlayContext(kind: .tracks, id: nil, name: "Daily Mix 1"), source: mine))
        XCTAssertFalse(HomeMixPage.isContext(PlayContext(kind: .tracks, id: nil, name: "Daily Mix 2"), source: mine))
        XCTAssertFalse(HomeMixPage.isContext(nil, source: mine))
        // A list without a name is nobody's.
        XCTAssertFalse(HomeMixPage.isContext(PlayContext(kind: .tracks, id: nil, name: nil), source: .tracks(.init(ids: ["1"]))))
        let station = PlayBody.Source.radio(.init(seed: .init(kind: .artist, id: "ar1")))
        XCTAssertTrue(HomeMixPage.isContext(PlayContext(kind: .radio, id: "artist:ar1", name: "X Radio"), source: station))
        XCTAssertFalse(HomeMixPage.isContext(PlayContext(kind: .radio, id: "track:ar1", name: nil), source: station))
    }
}

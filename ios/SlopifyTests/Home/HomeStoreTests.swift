import XCTest
@testable import Slopify

private func json<T: Encodable>(_ v: T) -> StubServer.Answer { .init(body: try! JSONEncoder().encode(v)) }

/// The store against a stubbed server: what it asks for, what it keeps, what a failure leaves.
@MainActor
final class HomeStoreTests: XCTestCase {
    private var failing: Set<String> = []

    private func api() -> APIClient {
        APIClient(baseURL: URL(string: "https://home.invalid")!, token: "t", deviceId: testDevice.id, session: StubServer.session())
    }

    private func serve(failing: Set<String> = []) {
        let low = makeTrack("1", artists: [("a", "Low")]), high = makeTrack("2", artists: [("b", "High")])
        StubServer.answer = { seen in
            let path = String(seen.path.dropFirst("/api/v1".count))
            if failing.contains(path) { return .error(500, "boom") }
            switch path {
            case "/home":
                return json(GetHomeResponse(recents: [.album(homeAlbum("r1"))], topTracks: [.init(plays: 1, track: low), .init(plays: 9, track: high)], newestAlbums: []))
            case "/history": return json([ListHistoryResponseItem(at: 2, client: nil, track: low), ListHistoryResponseItem(at: 1, client: nil, track: high)])
            case "/home/stations": return json([homeMix("daily:b", kind: .daily, art: "drawn", artists: ["High", "Cee"]), homeMix("daily:a", kind: .daily)])
            case "/home/mixes": return json([homeMix("genre:Rock", kind: .genre, title: "Rock Mix", art: "rock")])
            case "/top-songs": return json([ListTopSongsYearsResponseItem(year: 2026, songs: 40, plays: 300, top: nil)])
            case "/albums": return json(ListAlbumsResponse(items: [homeAlbum("l1")], total: 1))
            case "/artists": return json(ListArtistsResponse(items: [ArtistSummary(id: "b", name: "High", art: "photo-b", albumCount: 1, trackCount: 1)], total: 1))
            case "/artists/a": return json(Artist(id: "a", name: "Low", art: "photo-a", albumCount: 0, trackCount: 1, backdrop: nil, albums: [], appearsOn: []))
            default: return .error(404, "not_found")
            }
        }
    }

    override func setUp() {
        StubServer.reset()
        Localizer.shared.setUserPick("en")
        serve()
    }

    private func store() -> HomeStore { let s = HomeStore(); s.cacheDir = nil; return s }

    func testLoadFillsEverySection() async {
        let store = store()
        await store.load(api: api())
        XCTAssertEqual(store.topArtists.map(\.id), ["b", "a"])
        XCTAssertEqual(store.data.recentArtists.map(\.id), ["a", "b"])
        XCTAssertEqual(store.shortcuts(playlists: [homePlaylist("p1")]).map(\.id), ["__liked__", "al:r1", "pl:p1", "al:l1"])
        XCTAssertEqual(store.sections(.all), [.shortcuts, .madeForYou, .topMixes, .jumpBackIn, .topArtists, .topSongs])
        // A mix lasts the listener's own day: every dated list is asked for with the time zone.
        let tz = "tzOffset=\(HomeLogic.tzOffset())"
        for path in ["/home/stations", "/home/mixes", "/top-songs"] {
            XCTAssertTrue(StubServer.lines.contains("GET /api/v1\(path)?\(tz)"), path)
        }
    }

    func testAMixLooksTheSameOnItsTileAndItsPage() async {
        let store = store()
        await store.load(api: api())
        let first = store.made(store.data.dailyMixes[0])
        XCTAssertEqual(first, .init(title: "Daily Mix 1", sub: "High, Cee and more", art: "drawn", color: Theme.Fixed.mixPalette[0]))
        // Without a picture of its own: the photo of the artist it is built around.
        let photo = store.made(store.data.dailyMixes[1])
        XCTAssertEqual(photo.title, "Daily Mix 2"); XCTAssertEqual(photo.art, "photo-a")
        XCTAssertEqual(store.mix("genre:Rock")?.title, "Rock Mix")
        XCTAssertEqual(store.place(ofDaily: "daily:zz"), -1)
        XCTAssertEqual(store.name(artist: "a"), "Low")
    }

    func testArtistPicturesComeFromTheLibraryListElseAreAskedOnce() async {
        let store = store()
        let api = api()
        await store.load(api: api)
        XCTAssertEqual(store.art(artist: "b"), "photo-b")
        XCTAssertEqual(store.art(artist: "a"), "photo-a")
        await store.load(api: api)
        XCTAssertEqual(StubServer.lines.filter { $0 == "GET /api/v1/artists/a" }.count, 1)
        // The library's lists are read once; a pull to refresh reads them again.
        XCTAssertEqual(StubServer.lines.filter { $0.hasPrefix("GET /api/v1/albums") }.count, 1)
        await store.load(api: api, catalog: true)
        XCTAssertEqual(StubServer.lines.filter { $0.hasPrefix("GET /api/v1/albums") }.count, 2)
    }

    func testANewLoadIsSkippedWhileTheLastIsFresh() async {
        let store = store()
        let api = api()
        await store.load(api: api, maxAge: 60)
        let asked = StubServer.seen.count
        await store.load(api: api, maxAge: 60)
        XCTAssertEqual(StubServer.seen.count, asked)
    }

    func testFailuresAreSilentAndKeepWhatWasThere() async {
        let store = store()
        let api = api()
        await store.load(api: api)
        serve(failing: ["/home", "/home/stations", "/history"])
        await store.load(api: api)
        XCTAssertEqual(store.shortcuts(playlists: []).map(\.id), ["__liked__", "al:r1", "al:l1"])
        XCTAssertEqual(store.data.dailyMixes.count, 2)
        XCTAssertEqual(store.data.recentArtists.count, 2)
    }

    func testANewAccountShowsOnlyTheShortcuts() async {
        StubServer.answer = { seen in
            switch seen.path {
            case "/api/v1/home": .json(#"{"recents":[],"topTracks":[],"newestAlbums":[]}"#)
            case "/api/v1/albums", "/api/v1/artists": .json(#"{"items":[],"total":0}"#)
            default: .json("[]")
            }
        }
        let store = store()
        await store.load(api: api())
        XCTAssertEqual(store.sections(.all), [.shortcuts])
        XCTAssertEqual(store.shortcuts(playlists: []), [.liked])
    }

    func testKeptCopyPaintsFirstAndAccountsDoNotMix() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("home-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let a = HomeStore(); a.cacheDir = dir
        a.use(key: "srv|u1")
        await a.load(api: api())

        let b = HomeStore(); b.cacheDir = dir
        b.use(key: "srv|u1")
        XCTAssertEqual(b.data.recents, [.album(homeAlbum("r1"))])
        XCTAssertEqual(b.topArtists.map(\.id), ["b", "a"])
        XCTAssertEqual(b.art(artist: "a"), "photo-a")
        b.use(key: "srv|u2")
        XCTAssertTrue(b.data.recents.isEmpty)
        XCTAssertTrue(b.topArtists.isEmpty)
        // Signed out: nothing of the last account stays in memory.
        b.use(key: "srv|u1"); b.reset()
        XCTAssertTrue(b.data.recents.isEmpty)
    }
}

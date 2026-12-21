import XCTest
@testable import Slopify

private func detailTrack(_ id: String, album: String = "Alb") -> Track {
    var t = Track.preview("T\(id)", artist: "A", id: id)
    t.album = AlbumRef(id: "al1", title: album)
    return t
}

private func detailAlbum(_ id: String, _ title: String, artist: String = "A", year: Int? = nil, count: Int = 10, durationMs: Int = 40 * 60_000) -> AlbumSummary {
    AlbumSummary(id: id, title: title, artist: ArtistRef(id: "ar1", name: artist), year: year, art: nil, trackCount: count, durationMs: durationMs, addedAt: 0)
}

@MainActor
final class DetailLogicTests: XCTestCase {
    func testReleaseTypeOrder() {
        XCTAssertEqual(DetailLogic.releaseType(name: "Hits", albumArtist: "Various Artists", count: 2, durationMs: nil), "Compilation")
        XCTAssertEqual(DetailLogic.releaseType(name: "Night Drive EP", albumArtist: "X", count: 12, durationMs: 3_600_000), "EP")
        XCTAssertEqual(DetailLogic.releaseType(name: "Song - EP", albumArtist: "X", count: 12, durationMs: nil), "EP")
        XCTAssertEqual(DetailLogic.releaseType(name: "Song – Single", albumArtist: "X", count: 12, durationMs: nil), "Single")
        XCTAssertEqual(DetailLogic.releaseType(name: "Song (single)", albumArtist: "X", count: 12, durationMs: nil), "Single")
        XCTAssertEqual(DetailLogic.releaseType(name: "Short", albumArtist: "X", count: 3, durationMs: 10 * 60_000), "Single")
        XCTAssertEqual(DetailLogic.releaseType(name: "Mid", albumArtist: "X", count: 5, durationMs: nil), "EP")
        XCTAssertEqual(DetailLogic.releaseType(name: "Long few", albumArtist: "X", count: 3, durationMs: 40 * 60_000), "Album")
        XCTAssertEqual(DetailLogic.releaseType(name: "Unknown", albumArtist: "X", count: nil, durationMs: nil), "Album")
        // "Deep" ends in "ep" but not as a word.
        XCTAssertEqual(DetailLogic.releaseType(name: "Deep", albumArtist: "X", count: 10, durationMs: nil), "Album")
    }

    func testPopularOrderPutsMostPlayedFirstAndKeepsRest() {
        let ts = ["a", "b", "c", "d"].map { detailTrack($0) }
        XCTAssertEqual(DetailLogic.popularOrder(ts, plays: ["c": 9, "x": 50, "a": 2]).map(\.id), ["c", "a", "b", "d"])
        XCTAssertEqual(DetailLogic.popularOrder(ts, plays: ["b": 3, "d": 3]).map(\.id), ["b", "d", "a", "c"], "equal counts keep the server's order")
        XCTAssertEqual(DetailLogic.popularOrder(ts, plays: [:]).map(\.id), ["a", "b", "c", "d"])
    }

    func testPlaysSubtitle() {
        let en = Locale(identifier: "en_US")
        XCTAssertEqual(DetailLogic.playsSubtitle(detailTrack("a"), plays: 1, locale: en), L("1 play"))
        XCTAssertEqual(DetailLogic.playsSubtitle(detailTrack("a"), plays: 1234, locale: en), L("{n} plays", ["n": "1,234"]))
        XCTAssertEqual(DetailLogic.playsSubtitle(detailTrack("a", album: "OK"), plays: 0, locale: en), "OK")
        XCTAssertEqual(DetailLogic.playsSubtitle(detailTrack("a", album: "OK"), plays: nil, locale: en), "OK")
        XCTAssertNil(DetailLogic.playsSubtitle(detailTrack("a", album: ""), plays: nil, locale: en))
    }

    func testEntriesSortNewestAndFilterByType() {
        let e = DetailLogic.entries([
            detailAlbum("1", "Old", year: 1999), detailAlbum("2", "One Song", year: 2020, count: 1, durationMs: 200_000),
            detailAlbum("3", "No year"), detailAlbum("4", "New", year: 2020), detailAlbum("5", "Hits", artist: "Various Artists", year: 2003),
        ])
        XCTAssertEqual(e.map(\.type), ["Album", "Single", "Album", "Album", "Compilation"])
        XCTAssertEqual(DetailLogic.newestFirst(e).map(\.title), ["One Song", "New", "Hits", "Old", "No year"])
        XCTAssertEqual(DetailLogic.typeFilters(e), [.all, .album, .single, .compilation])
        XCTAssertEqual(DetailLogic.filtered(e, type: .album).map(\.title), ["New", "Old", "No year"])
        XCTAssertEqual(DetailLogic.filtered(e, type: .single).map(\.title), ["One Song"])
        XCTAssertEqual(e[0].subtitle, "1999 • \(L("Album"))")
        XCTAssertEqual(e[2].subtitle, L("Album"), "no year: the type alone")
    }

    func testAlbumStats() {
        let a = detailAlbum("x", "OK Computer", artist: "Radiohead", year: 1997, count: 12, durationMs: 53 * 60_000)
        XCTAssertEqual(DetailLogic.albumStats(album(a, tracks: [])), "\(L("Album")) • 1997")
        // Nothing counted yet: the songs on the page say what it is.
        let b = detailAlbum("y", "Thing", year: nil, count: 0, durationMs: 0)
        XCTAssertEqual(DetailLogic.albumStats(album(b, tracks: [detailTrack("1")])), L("Single"))
    }

    private func album(_ s: AlbumSummary, tracks: [Track]) -> Album {
        Album(id: s.id, title: s.title, artist: s.artist, year: s.year, art: s.art, trackCount: s.trackCount, durationMs: s.durationMs,
              addedAt: s.addedAt, genres: [], tracks: tracks)
    }
}

@MainActor
final class DetailCacheTests: XCTestCase {
    func testRoundTripPerScopeAndTrim() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("detail-cache-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let c = DetailCache(dir: dir)
        c.save(["x": 1], "al.1", scope: "u1")
        XCTAssertEqual(c.load("al.1", scope: "u1", as: [String: Int].self), ["x": 1])
        XCTAssertNil(c.load("al.1", scope: "u2", as: [String: Int].self))
        // A fresh instance reads from disk.
        XCTAssertEqual(DetailCache(dir: dir).load("al.1", scope: "u1", as: [String: Int].self), ["x": 1])
        for i in 0..<(DetailCache.limit + 5) { c.save([i], "al.n\(i)", scope: "u1") }
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        XCTAssertEqual(files.count, DetailCache.limit)
    }
}

/// The page models against a stubbed server.
@MainActor
final class DetailModelTests: XCTestCase {
    private var dir: URL!
    private var api: APIClient!

    override func setUp() {
        StubServer.reset()
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("detail-model-\(UUID().uuidString)")
        api = APIClient(baseURL: URL(string: "https://m.example.com")!, token: "T", deviceId: testDevice.id, session: StubServer.session())
    }

    override func tearDown() { try? FileManager.default.removeItem(at: dir) }

    private func json<T: Encodable>(_ v: T) -> StubServer.Answer { StubServer.Answer(body: try! JSONEncoder().encode(v)) }

    private func album(_ title: String = "OK Computer") -> Album {
        Album(id: "al1", title: title, artist: ArtistRef(id: "ar1", name: "Radiohead"), year: 1997, art: nil, trackCount: 2, durationMs: 2000,
              addedAt: 0, genres: [], tracks: tracks("a", "b"))
    }

    private func artist(albums: [AlbumSummary] = []) -> Artist {
        Artist(id: "ar1", name: "Radiohead", art: "pic", albumCount: albums.count, trackCount: 3, backdrop: nil, albums: albums, appearsOn: [])
    }

    func testAlbumLoadsKeepsACopyAndSurvivesAFailedRefresh() async {
        let album = album(), artist = artist()
        StubServer.answer = { [self] seen in
            seen.path.hasSuffix("/albums/al1") ? json(album) : seen.path.hasSuffix("/artists/ar1") ? json(artist) : .error(404, "not_found")
        }
        let first = DetailAlbumModel(id: "al1", cache: DetailCache(dir: dir))
        XCTAssertTrue(first.loading)
        await first.load(api: api, scope: "u1")
        XCTAssertEqual(first.album?.title, "OK Computer")
        XCTAssertEqual(first.tracks.map(\.id), ["a", "b"])
        XCTAssertEqual(first.ownerArt, "pic", "the owner line's picture comes from the artist")
        XCTAssertNil(first.emptyNote)

        // The server is gone: the page opens from the kept copy, without a failure note.
        StubServer.answer = { _ in .failure(.notConnectedToInternet) }
        let again = DetailAlbumModel(id: "al1", cache: DetailCache(dir: dir))
        await again.load(api: api, scope: "u1")
        XCTAssertEqual(again.album?.title, "OK Computer")
        XCTAssertEqual(again.ownerArt, "pic")
        XCTAssertFalse(again.loadFailed)

        // Another account has no kept copy: the offline note.
        let other = DetailAlbumModel(id: "al1", cache: DetailCache(dir: dir))
        await other.load(api: api, scope: "u2")
        XCTAssertNil(other.album)
        XCTAssertTrue(other.loadFailed)
        XCTAssertEqual(other.emptyNote, L("Not available offline. Open it once with a connection, or download it."))
    }

    func testAlbumNotes() async {
        StubServer.answer = { _ in .error(500, "internal", "boom") }
        let failed = DetailAlbumModel(id: "al1", cache: DetailCache(dir: dir))
        await failed.load(api: api, scope: "u1")
        XCTAssertEqual(failed.emptyNote, L("Couldn’t load this — try again."))

        var empty = album(); empty.tracks = []
        StubServer.answer = { [self] seen in seen.path.hasSuffix("/albums/al1") ? json(empty) : .error(404, "not_found") }
        let m = DetailAlbumModel(id: "al1", cache: DetailCache(dir: dir))
        await m.load(api: api, scope: "u1")
        XCTAssertEqual(m.emptyNote, L("This album is empty."))
        XCTAssertTrue(m.ownerKnown)
        XCTAssertNil(m.ownerArt)
    }

    func testArtistLoadsSongsInPopularOrderAndKeepsACopy() async {
        let artist = artist(albums: [detailAlbum("al1", "OK Computer", year: 1997)])
        let songs = ListArtistTracksResponse(items: tracks("a", "b", "c"), total: 57)
        let home = GetHomeResponse(recents: [], topTracks: [.init(plays: 4, track: makeTrack("c")), .init(plays: 9, track: makeTrack("zz"))], newestAlbums: [])
        StubServer.answer = { [self] seen in
            if seen.path.hasSuffix("/artists/ar1/tracks") { return json(songs) }
            if seen.path.hasSuffix("/artists/ar1") { return json(artist) }
            if seen.path.hasSuffix("/home") { return json(home) }
            return .error(404, "not_found")
        }
        let m = DetailArtistModel(id: "ar1", cache: DetailCache(dir: dir))
        await m.load(api: api, scope: "u1")
        XCTAssertEqual(m.artist?.name, "Radiohead")
        XCTAssertEqual(m.tracks.map(\.id), ["c", "a", "b"], "what this account plays most leads")
        XCTAssertEqual(m.total, 57, "the count is of every song, not of the page")
        XCTAssertEqual(m.plays["c"], 4)
        XCTAssertEqual(m.entries.map(\.title), ["OK Computer"])
        XCTAssertTrue(m.hasBanner)
        XCTAssertTrue(StubServer.lines.contains("GET /api/v1/artists/ar1/tracks?limit=200"))

        // Home failing must not take the page with it; the kept order stays.
        StubServer.answer = { [self] seen in
            if seen.path.hasSuffix("/artists/ar1/tracks") { return json(songs) }
            if seen.path.hasSuffix("/artists/ar1") { return json(artist) }
            return .error(500, "internal")
        }
        let again = DetailArtistModel(id: "ar1", cache: DetailCache(dir: dir))
        await again.load(api: api, scope: "u1")
        XCTAssertEqual(again.tracks.map(\.id), ["c", "a", "b"])

        // Offline: the kept copy.
        StubServer.answer = { _ in .failure(.notConnectedToInternet) }
        let kept = DetailArtistModel(id: "ar1", cache: DetailCache(dir: dir))
        await kept.load(api: api, scope: "u1")
        XCTAssertEqual(kept.artist?.name, "Radiohead")
        XCTAssertEqual(kept.total, 57)
        XCTAssertFalse(kept.loading)
    }
}

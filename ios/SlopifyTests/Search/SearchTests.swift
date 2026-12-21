import XCTest
@testable import Slopify

private func ref(_ name: String) -> ArtistRef { ArtistRef(id: "id-\(name)", name: name) }

private func searchTrack(_ id: String, _ title: String, artists: [String] = ["Radiohead"], album: String = "a1", art: String? = "pic-a1") -> Track {
    Track(id: id, title: title, artists: artists.map(ref), album: AlbumRef(id: album, title: "OK Computer"), albumArtist: ref("Radiohead"),
          trackNo: nil, discNo: nil, year: 1997, durationMs: 1000, genres: [], art: art,
          format: AudioFormat(codec: nil, bitrate: nil, sampleRate: nil, bitDepth: nil, channels: nil),
          addedAt: 0, gain: .init(track: nil, album: nil))
}
private func searchAlbum(_ id: String, _ title: String, year: Int? = 1997, addedAt: Timestamp = 0) -> AlbumSummary {
    AlbumSummary(id: id, title: title, artist: ref("Radiohead"), year: year, art: "pic-\(id)", trackCount: 1, durationMs: 1000, addedAt: addedAt)
}
private func searchArtist(_ id: String, _ name: String) -> ArtistSummary { ArtistSummary(id: id, name: name, art: "pic-\(id)", albumCount: 1, trackCount: 1) }
private func searchPlaylist(_ id: String, _ name: String) -> PlaylistSummary {
    PlaylistSummary(id: id, name: name, art: nil, trackCount: 0, durationMs: 0, createdAt: 0, updatedAt: 0)
}
private func top(_ plays: Int, _ t: Track) -> GetHomeResponse.TopTrack { .init(plays: plays, track: t) }

final class SearchLogicTests: XCTestCase {
    func testTopResultPrefersArtistThenAlbumThenSongPrefix() {
        let r = SearchResponse(tracks: [searchTrack("t1", "Karma Police")], albums: [searchAlbum("al", "Kid A")], artists: [searchArtist("ar", "Radiohead")])
        XCTAssertEqual(SearchLogic.topResult(query: "radio", results: r)?.key, "Artist:ar")
        XCTAssertEqual(SearchLogic.topResult(query: "KID", results: r)?.key, "Album:al")
        XCTAssertEqual(SearchLogic.topResult(query: " karma ", results: r)?.key, "Song:t1")
        // No prefix match: first artist.
        XCTAssertEqual(SearchLogic.topResult(query: "zzz", results: r)?.key, "Artist:ar")
        XCTAssertNil(SearchLogic.topResult(query: "x", results: SearchResponse(tracks: [], albums: [], artists: [])))
    }

    func testTopResultNormalisesNFKC() {
        let r = SearchResponse(tracks: [], albums: [], artists: [searchArtist("ar", "ＡＢＢＡ")])
        XCTAssertEqual(SearchLogic.topResult(query: "abba", results: r)?.key, "Artist:ar")
    }

    func testPhoneRowsOrderAndDedupe() {
        let tracks = (1...6).map { searchTrack("t\($0)", "Song \($0)") }
        let artists = (1...3).map { searchArtist("r\($0)", "Zed \($0)") }
        let albums = (1...3).map { searchAlbum("a\($0)", "Album \($0)") }
        let res = SearchResponse(tracks: tracks, albums: albums, artists: artists)
        let page = SearchPage(query: "zed", results: res, playlists: [searchPlaylist("p1", "zed mix"), searchPlaylist("p2", "Zed two"), searchPlaylist("p3", "other")])
        let keys = SearchLogic.phoneRows(page, type: .all).map(\.key)
        XCTAssertEqual(keys, ["Artist:r1", "Song:t1", "Song:t2", "Song:t3", "Song:t4", "Artist:r2", "Album:a1", "Album:a2", "Playlist:p1",
                              "Song:t5", "Song:t6", "Artist:r3", "Album:a3", "Playlist:p2"])
        XCTAssertEqual(Set(keys).count, keys.count)
    }

    func testPhoneRowsFilterByType() {
        let res = SearchResponse(tracks: [searchTrack("t1", "x")], albums: [searchAlbum("a1", "x")], artists: [searchArtist("r1", "x")])
        let page = SearchPage(query: "x", results: res, playlists: [searchPlaylist("p1", "x")])
        XCTAssertEqual(SearchLogic.phoneRows(page, type: .albums).map(\.key), ["Album:a1"])
        XCTAssertEqual(SearchLogic.phoneRows(page, type: .songs).map(\.key), ["Song:t1"])
        XCTAssertEqual(SearchLogic.phoneRows(page, type: .artists).map(\.key), ["Artist:r1"])
        XCTAssertEqual(SearchLogic.phoneRows(page, type: .playlists).map(\.key), ["Playlist:p1"])
    }

    func testPlaylistsFilteredBySubstringCaseInsensitive() {
        let page = SearchPage(query: "Road", results: SearchResponse(tracks: [], albums: [], artists: []),
                              playlists: [searchPlaylist("p1", "Road Trip"), searchPlaylist("p2", "Crossroads"), searchPlaylist("p3", "Gym")])
        XCTAssertEqual(page.playlists.map(\.id), ["p1", "p2"])
    }

    func testSubtitlesAreLocalisedAndDropEmptyParts() {
        XCTAssertEqual(SearchItem.album(searchAlbum("a", "Kid A", year: nil)).subtitle, "\(L("Album")) • Radiohead")
        XCTAssertEqual(SearchItem.album(searchAlbum("a", "Kid A")).subtitle, "\(L("Album")) • 1997 • Radiohead")
        XCTAssertEqual(SearchItem.song(searchTrack("t", "x", artists: ["A", "B"])).subtitle, "\(L("Song")) • A, B")
        // No artists: falls back to the album artist.
        XCTAssertEqual(SearchItem.song(searchTrack("t", "x", artists: [])).subtitle, "\(L("Song")) • Radiohead")
        XCTAssertEqual(SearchItem.artist(searchArtist("r", "x")).subtitle, L("Artist"))
        XCTAssertEqual(SearchItem.playlist(searchPlaylist("p", "x")).subtitle, L("Playlist"))
    }

    func testGenreTileColourGoesByItsPlaceAndIsThePagesColour() {
        XCTAssertEqual(SearchLogic.tileColor(16), SearchLogic.tileColor(0))
        let genres = [SearchBrowseData.Genre(name: "Rock", albums: 2, tracks: 20, art: nil), .init(name: "Jazz", albums: 1, tracks: 9, art: nil)]
        XCTAssertEqual(SearchBrowseData.tileColor(genre: "Jazz", genres: genres), SearchLogic.tileColor(1))
        XCTAssertNil(SearchBrowseData.tileColor(genre: "Pop", genres: genres))
        XCTAssertNil(SearchBrowseData.tileColor(genre: "Rock", genres: nil))
    }

    func testTopArtistRanking() {
        let a = top(1, searchTrack("1", "x", artists: ["A"]))
        let b = top(5, searchTrack("2", "x", artists: ["B"]))
        let c = top(0, searchTrack("3", "x", artists: ["A", "C"]))
        XCTAssertEqual(SearchLogic.topArtistIds([a, b, c]), ["id-B", "id-A", "id-C"])
    }

    @MainActor func testGenreNewAdditionsAreTheTwelveAddedLast() {
        let albums = (0..<15).map { searchAlbum("a\($0)", "x", addedAt: Double($0 % 14)) }
        let recent = GenreView.recent(albums)
        XCTAssertEqual(recent.count, 12)
        XCTAssertEqual(recent.first?.id, "a13")
        // Added at the same moment: the server's order is kept.
        XCTAssertEqual(GenreView.recent([searchAlbum("x", "x"), searchAlbum("y", "y")]).map(\.id), ["x", "y"])
    }
}

@MainActor
final class SearchRecentTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!

    override func setUp() {
        suite = "search-tests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    func testEntryKeepsThePictureAndASongsAlbum() {
        let e = SearchRecent(query: "  karma ", item: .song(searchTrack("t1", "Karma Police")))
        XCTAssertEqual(e.q, "karma")
        XCTAssertEqual(e.kind, .song)
        XCTAssertEqual(e.art, "pic-a1")
        XCTAssertEqual(e.albumId, "a1")
        XCTAssertEqual(e.sub, "\(L("Song")) • Radiohead")
        let artist = SearchRecent(query: "x", item: .artist(searchArtist("r", "R")))
        XCTAssertEqual(artist.art, "pic-r")
        XCTAssertNil(artist.albumId)
        XCTAssertEqual(SearchRecent(q: "", kind: .song, id: "s", art: nil, name: "", sub: "").subtitle, L("Song"))
    }

    func testAddMovesToTopAndCapsAtTen() {
        var list: [SearchRecent] = []
        for i in 0..<12 { list = SearchRecent.adding(SearchRecent(q: "", kind: .album, id: "a\(i)", art: nil, name: "", sub: ""), to: list) }
        XCTAssertEqual(list.count, 10)
        XCTAssertEqual(list.first?.id, "a11")
        list = SearchRecent.adding(SearchRecent(q: "", kind: .album, id: "a5", art: nil, name: "", sub: ""), to: list)
        XCTAssertEqual(list.first?.id, "a5")
        XCTAssertEqual(list.filter { $0.id == "a5" }.count, 1)
        // Same id, other kind: a separate entry.
        list = SearchRecent.adding(SearchRecent(q: "", kind: .artist, id: "a5", art: nil, name: "", sub: ""), to: list)
        XCTAssertEqual(list.filter { $0.id == "a5" }.count, 2)
    }

    func testStoreKeepsPerAccountAcrossLaunches() {
        let mine = SearchRecents.storageKey(server: "https://s", userId: "u1"), theirs = SearchRecents.storageKey(server: "https://s", userId: "u2")
        let a = SearchRecent(query: "x", item: .artist(searchArtist("r1", "Radiohead")))
        let b = SearchRecent(query: "x", item: .album(searchAlbum("a1", "Kid A")))
        let store = SearchRecents(defaults: defaults)
        store.use(key: mine)
        store.add(a); store.add(b); store.add(a)
        XCTAssertEqual(store.list.map(\.key), ["Artist:r1", "Album:a1"])

        let again = SearchRecents(defaults: defaults)
        again.use(key: mine)
        XCTAssertEqual(again.list, store.list)
        again.use(key: theirs)
        XCTAssertEqual(again.list, [])

        store.remove(a)
        XCTAssertEqual(store.list.map(\.key), ["Album:a1"])
        store.clear()
        let after = SearchRecents(defaults: defaults)
        after.use(key: mine)
        XCTAssertEqual(after.list, [])
    }

    func testStoredJunkIsDroppedEntryByEntry() {
        let json = #"["old string", {"q":"x","kind":"Artist","id":"r1","art":"p","name":"Radiohead","sub":"Artist"}, {"kind":"Album"}, {"kind":"Nope","id":"z","q":"","name":"","sub":""}]"#
        XCTAssertEqual(SearchRecents.decode(Data(json.utf8)).map(\.key), ["Artist:r1"])
        XCTAssertEqual(SearchRecents.decode(Data("nonsense".utf8)), [])
    }

    func testBrowseCopyIsPaintedFirstAndPerAccount() throws {
        let key = SearchBrowseData.storageKey(server: "https://s", userId: "u1")
        let saved = SearchBrowseData.Saved(genres: [.init(name: "Rock", albums: 1, tracks: 2, art: "p")], madeForYouCover: "m", newReleasesCover: "n", made: nil)
        defaults.set(try JSONEncoder().encode(saved), forKey: key)
        let data = SearchBrowseData(defaults: defaults)
        XCTAssertNil(data.genres)
        data.use(key: key)
        XCTAssertEqual(data.saved, saved)
        XCTAssertEqual(data.made, [])
        data.use(key: SearchBrowseData.storageKey(server: "https://s", userId: "u2"))
        XCTAssertNil(data.genres)
    }
}

/// Records calls; replies can be delayed per query. Closures hold the fake strongly: a model task can outlive its test.
@MainActor private final class SearchFakeBackend {
    var calls: [String] = []
    var delays: [String: Duration] = [:]
    var fail: Error?
    var offline = false

    var backend: SearchModel.Backend {
        SearchModel.Backend(
            search: { q in
                self.calls.append(q)
                if let d = self.delays[q] { try await Task.sleep(for: d) }
                if let e = self.fail { throw e }
                return SearchResponse(tracks: [searchTrack("t-\(q)", q)], albums: [], artists: [])
            },
            playlists: { [searchPlaylist("p1", "abc list")] },
            offline: { self.offline },
            searchOffline: { q in [searchTrack("down-\(q)", q)] })
    }
}

@MainActor
final class SearchModelTests: XCTestCase {
    private func make(_ fake: SearchFakeBackend) -> SearchModel {
        let m = SearchModel(backend: fake.backend)
        m.searchDelay = .milliseconds(30)
        return m
    }

    /// Polls the main actor until `cond` holds (2 s cap, never hangs).
    private func searchWait(_ cond: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<200 where !cond() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(cond(), "timed out", file: file, line: line)
    }

    func testDebounceSendsOnlyTheLastQuery() async {
        let fake = SearchFakeBackend(), m = make(fake)
        XCTAssertFalse(m.showsChips)
        m.setQuery("a"); m.setQuery("ab"); m.setQuery("abc")
        await searchWait { m.page != nil }
        XCTAssertEqual(fake.calls, ["abc"])
        XCTAssertEqual(m.page?.query, "abc")
        XCTAssertEqual(m.page?.playlists.map(\.id), ["p1"])
        XCTAssertTrue(m.showsChips)
        XCTAssertEqual(m.rows?.map(\.key), ["Song:t-abc", "Playlist:p1"])
        m.setType(.playlists)
        XCTAssertEqual(m.rows?.map(\.key), ["Playlist:p1"])
    }

    func testSpacesAroundTheWordsDoNotAskAgain() async {
        let fake = SearchFakeBackend(), m = make(fake)
        m.setQuery("abc")
        await searchWait { m.page != nil }
        m.setQuery("abc ")
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(fake.calls, ["abc"])
        XCTAssertEqual(m.query, "abc ")
    }

    func testOlderReplyNeverOverwritesNewer() async {
        let fake = SearchFakeBackend(), m = make(fake)
        fake.delays["slow"] = .milliseconds(300)
        m.setQuery("slow")
        await searchWait { fake.calls == ["slow"] }
        m.setQuery("fast")
        await searchWait { m.page?.query == "fast" }
        try? await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(m.page?.query, "fast")
    }

    func testResultsStayWhileTypingAndClearOnEmpty() async {
        let fake = SearchFakeBackend(), m = make(fake)
        m.setQuery("abc")
        await searchWait { m.page != nil }
        fake.delays["abcd"] = .milliseconds(200)
        m.setQuery("abcd")
        XCTAssertEqual(m.page?.query, "abc")
        m.setQuery("   ")
        XCTAssertNil(m.page)
        XCTAssertNil(m.rows)
        XCTAssertFalse(m.focusMode)
        // The answer that was on its way does not come back.
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertNil(m.page)
    }

    func testFocusModeAndCancel() {
        let m = make(SearchFakeBackend())
        XCTAssertFalse(m.focusMode)
        m.focused = true
        XCTAssertTrue(m.focusMode)
        m.setQuery("x")
        m.cancel()
        XCTAssertEqual(m.query, "")
        XCTAssertFalse(m.focusMode)
        m.setQuery("y"); m.leftTab()
        XCTAssertTrue(m.focusMode) // a query keeps focus mode after leaving the tab
    }

    func testErrorShowsBannerButOfflineDoesNot() async {
        let fake = SearchFakeBackend(), m = make(fake)
        fake.fail = APIError.server(status: 500, code: "internal", message: "boom")
        m.setQuery("x")
        await searchWait { m.error != nil }
        XCTAssertEqual(m.error, "boom")
        XCTAssertNil(m.page)
        // The server cannot be reached: the downloaded songs answer, without a banner.
        fake.fail = APIError.offline
        m.clearError()
        m.setQuery("xy")
        await searchWait { m.page != nil }
        XCTAssertNil(m.error)
        XCTAssertEqual(m.rows?.map(\.key), ["Song:down-xy"])
    }

    func testOfflineSearchesTheDownloadsWithoutAsking() async {
        let fake = SearchFakeBackend(), m = make(fake)
        fake.offline = true
        m.setQuery("abc")
        await searchWait { m.page != nil }
        XCTAssertEqual(fake.calls, [])
        XCTAssertEqual(m.rows?.map(\.key), ["Song:down-abc"])
    }

    func testAGoodAnswerClearsTheBanner() async {
        let fake = SearchFakeBackend(), m = make(fake)
        fake.fail = APIError.server(status: 500, code: "internal", message: "boom")
        m.setQuery("x")
        await searchWait { m.error != nil }
        fake.fail = nil
        m.setQuery("xy")
        await searchWait { m.page != nil }
        XCTAssertNil(m.error)
    }
}

import XCTest
@testable import Slopify

/// The server as the offline store meets it: tickets, whole files, original files, the
/// listing of a collection, the batch of plays. Ids in `failing` answer 503, ids in
/// `unreachable` fail to connect.
@MainActor
final class OfflineTests: XCTestCase {
    private var root: URL!
    private var offlineFlag = false
    private var failing: Set<String> = []
    private var unreachable: Set<String> = []
    /// What `GET /offline/{kind}/{id}` answers, by collection id.
    private var listings: [String: String] = [:]
    private var apis: [APIClient] = []

    override func setUp() {
        StubServer.reset()
        offlineFlag = false; failing = []; unreachable = []; listings = [:]
        root = FileManager.default.temporaryDirectory.appendingPathComponent("offline-tests-\(UUID().uuidString)", isDirectory: true)
        serve()
    }

    override func tearDown() { try? FileManager.default.removeItem(at: root) }

    private func serve() {
        let failing = failing, unreachable = unreachable, listings = listings
        StubServer.answer = { seen in
            let parts = seen.path.split(separator: "/").map(String.init)   // api, v1, stream|download|offline, ...
            let kind = parts.count > 2 ? parts[2] : ""
            let id = parts.count > 3 ? parts[3] : ""
            switch kind {
            case "stream" where id == "ticket":
                return .json(#"{"ticket":"TICKET","expiresAt":\#(Date().timeIntervalSince1970 * 1000 + 86_400_000)}"#)
            case "plays":
                if unreachable.contains("batch") { return .failure(.cannotConnectToHost) }
                let n = (seen.json?["plays"] as? [Any])?.count ?? 0
                return .json(#"{"results":[\#(Array(repeating: #"{"status":"recorded"}"#, count: n).joined(separator: ","))]}"#)
            case "offline":
                guard let listing = listings[parts.last ?? ""] else { return .error(404, "not_found") }
                return .json(listing)
            default:
                if unreachable.contains(id) { return .failure(.cannotConnectToHost) }
                if failing.contains(id) { return .error(503, "busy") }
                if kind == "download" {
                    return StubServer.Answer(headers: ["Content-Type": "audio/flac", "Content-Disposition": "attachment; filename=\"A - \(id).flac\""], body: Data("audio-\(id)".utf8))
                }
                return StubServer.Answer(headers: ["Content-Type": "audio/mp4"], body: Data("audio-\(id)".utf8))
            }
        }
    }

    private func makeStore(user: String = "u1", prefs: [String: JSONValue] = [:]) -> OfflineStore {
        let s = StubServer.session()
        let store = OfflineStore(root: root, transport: { OfflineSessionTransport(session: s) })
        store.retryDelay = 0.01
        store.freeSpace = { nil }
        store.isOffline = { [unowned self] in self.offlineFlag }
        store.noteUnreachable = {}
        let api = APIClient(baseURL: URL(string: "https://music.invalid")!, token: "tok", deviceId: testDevice.id, session: s)
        apis.append(api)
        store.attach(api: api, server: OfflineStore.serverKey("https://music.invalid"), userId: user, prefs: { prefs }, tablet: false)
        return store
    }

    /// Waits until nothing is queued or downloading, at most 5 s.
    private func settle(_ store: OfflineStore) async {
        for _ in 0..<500 where store.working { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(store.working, "downloads did not settle")
        await store.flushWrites()
    }

    private func filesDir() -> URL {
        root.appendingPathComponent("music.invalid", isDirectory: true).appendingPathComponent("files", isDirectory: true)
    }

    private func fetched(_ prefix: String) -> [String] { StubServer.lines.filter { $0.hasPrefix("GET " + prefix) } }

    private func item(_ id: String, version: String) -> String {
        let track = String(data: try! JSONEncoder().encode(makeTrack(id)), encoding: .utf8)!
        return #"{"track":\#(track),"version":"\#(version)","fileSize":10,"lyrics":false}"#
    }

    private func listing(_ id: String, name: String = "Mix", version: String, _ items: [String]) -> String {
        #"{"kind":"playlist","id":"\#(id)","name":"\#(name)","art":null,"version":"\#(version)","items":[\#(items.joined(separator: ","))]}"#
    }

    // MARK: index maths (pure)

    func testUpsertSummaryAndSharedSongs() {
        var ix = OfflineIndex()
        let a = OfflineCollection(id: "p1", name: "One", kind: .playlist, trackIds: [], added: 1)
        let r = ix.upsert(a, songs: ["x", "y", "x"].map { OfflineTrack(track: makeTrack($0), q: "aac-320", norm: "track") })
        XCTAssertEqual(r.missing, ["x", "y"], "duplicates counted once")
        XCTAssertEqual(ix.summary("p1"), OfflineSummary(have: 0, total: 2))
        ix.tracks["x"]?.file = "x.m4a"
        XCTAssertEqual(ix.summary("p1"), OfflineSummary(have: 1, total: 2))
        // A second collection sharing x: x is not downloaded again.
        let b = OfflineCollection(id: "al1", name: "Two", kind: .album, trackIds: [], added: 2)
        XCTAssertEqual(ix.upsert(b, songs: ["x", "z"].map { OfflineTrack(track: makeTrack($0), q: "aac-320", norm: "album") }).missing, ["z"])
        XCTAssertEqual(ix.collections.map(\.id), ["al1", "p1"], "newest first")
        XCTAssertEqual(ix.summary("al1"), OfflineSummary(have: 1, total: 2))
        // Removing p1 keeps x (held by al1), drops y.
        XCTAssertEqual(ix.remove("p1"), [])
        XCTAssertNil(ix.tracks["y"])
        XCTAssertNotNil(ix.tracks["x"])
        XCTAssertEqual(ix.remove("al1"), ["x.m4a"])
        XCTAssertTrue(ix.tracks.isEmpty)
    }

    func testSavingAtAnotherQualityDownloadsAgain() {
        var ix = OfflineIndex()
        let c = OfflineCollection(id: "p", name: "P", kind: .playlist, trackIds: [], added: 1)
        ix.upsert(c, songs: [OfflineTrack(track: makeTrack("x"), q: "aac-320", norm: "track")])
        ix.tracks["x"]?.file = "x.m4a"
        XCTAssertEqual(ix.upsert(c, songs: [OfflineTrack(track: makeTrack("x"), q: "aac-320", norm: "track")]).missing, [])
        let r = ix.upsert(c, songs: [OfflineTrack(track: makeTrack("x"), q: "original", norm: nil)])
        XCTAssertEqual(r.missing, ["x"])
        XCTAssertEqual(r.replaced, ["x.m4a"])
        XCTAssertNil(ix.tracks["x"]?.file)
    }

    func testAChangedVersionDownloadsAgainAndAnUnlistedSongGoes() {
        var ix = OfflineIndex()
        let c = OfflineCollection(id: "p", name: "P", kind: .playlist, trackIds: [], added: 1)
        ix.upsert(c, songs: ["x", "y", "z"].map { OfflineTrack(track: makeTrack($0), q: "aac-320", norm: "track") })
        for id in ["x", "y", "z"] { ix.tracks[id]?.file = "\(id).m4a" }
        // The first comparison only learns the versions: nothing is fetched again.
        var r = ix.upsert(c, songs: ["x", "y", "z"].map { OfflineTrack(track: makeTrack($0), q: "aac-320", norm: "track", version: "1") })
        XCTAssertEqual(r.missing, [])
        XCTAssertEqual(r.replaced, [])
        XCTAssertEqual(ix.tracks["x"]?.version, "1")
        // y changed on the server; z is no longer in the playlist.
        r = ix.upsert(c, songs: [OfflineTrack(track: makeTrack("x"), q: "aac-320", norm: "track", version: "1"),
                                 OfflineTrack(track: makeTrack("y"), q: "aac-320", norm: "track", version: "2")])
        XCTAssertEqual(r.missing, ["y"])
        XCTAssertEqual(Set(r.replaced), ["y.m4a", "z.m4a"])
        XCTAssertNil(ix.tracks["z"])
        XCTAssertEqual(ix.tracks["x"]?.file, "x.m4a")
        // A song saved again from a page (no version known) keeps its file and its version.
        r = ix.upsert(c, songs: [OfflineTrack(track: makeTrack("x"), q: "aac-320", norm: "track")])
        XCTAssertEqual(r.missing, [])
        XCTAssertEqual(ix.tracks["x"]?.version, "1")
    }

    func testPlanFollowsQualityAndKind() {
        let flac = makeTrack("f", codec: "FLAC")
        let opus = makeTrack("o", codec: "opus")
        let lossless: [String: JSONValue] = ["phoneQuality": .string("original")]
        XCTAssertEqual(OfflineRules.plan(flac, kind: .album, prefs: lossless, tablet: false).q, "original")
        XCTAssertNil(OfflineRules.plan(flac, kind: .album, prefs: lossless, tablet: false).norm)
        let o = OfflineRules.plan(opus, kind: .album, prefs: lossless, tablet: false)
        XCTAssertEqual(o.q, "aac-320"); XCTAssertEqual(o.norm, "album")
        let n = OfflineRules.plan(flac, kind: .playlist, prefs: ["phoneQuality": .string("normal")], tablet: false)
        XCTAssertEqual(n.q, "aac-160"); XCTAssertEqual(n.norm, "track")
        XCTAssertNil(OfflineRules.plan(flac, kind: .liked, prefs: ["normalize": .bool(false)], tablet: false).norm)
    }

    // MARK: glyph state

    func testGlyphStatesAndLabels() {
        XCTAssertEqual(OfflineRules.glyph(held: nil, busy: nil, pageTotal: 3), .none)
        XCTAssertEqual(OfflineRules.glyph(held: OfflineSummary(have: 1, total: 3), busy: nil, pageTotal: 3), .part)
        XCTAssertEqual(OfflineRules.glyph(held: OfflineSummary(have: 3, total: 3), busy: nil, pageTotal: 3), .done)
        // The page grew since it was saved: part again.
        XCTAssertEqual(OfflineRules.glyph(held: OfflineSummary(have: 3, total: 3), busy: nil, pageTotal: 4), .part)
        let busy = OfflineProgress(id: "p", name: "P", done: 1, total: 4, failed: 0)
        XCTAssertEqual(OfflineRules.glyph(held: OfflineSummary(have: 1, total: 4), busy: busy, pageTotal: 4), .busy(progress: 0.25))
        XCTAssertEqual(OfflineRules.countLabel(held: OfflineSummary(have: 1, total: 4), busy: busy, pageTotal: 4), "1/4")
        XCTAssertEqual(OfflineRules.countLabel(held: OfflineSummary(have: 2, total: 4), busy: nil, pageTotal: 4), "2/4")
        XCTAssertNil(OfflineRules.countLabel(held: OfflineSummary(have: 4, total: 4), busy: nil, pageTotal: 4))
        XCTAssertNil(OfflineRules.countLabel(held: nil, busy: nil, pageTotal: 4))
    }

    func testPlayableOfflineFiltersToDownloaded() {
        let list = tracks("a", "b", "c", "d")
        let has: (String) -> Bool = { ["b", "d"].contains($0) }
        XCTAssertEqual(OfflineRules.playable(list, at: 2, offline: false, has: has)?.index, 2)
        XCTAssertNil(OfflineRules.playable(list, at: 2, offline: true, has: has), "a tapped song not downloaded refuses")
        let p = OfflineRules.playable(list, at: 3, offline: true, has: has)
        XCTAssertEqual(p?.tracks.map(\.id), ["b", "d"]); XCTAssertEqual(p?.index, 1)
        XCTAssertEqual(OfflineRules.playablePage(list, offline: true, has: has)?.map(\.id), ["b", "d"])
        XCTAssertNil(OfflineRules.playablePage(list, offline: true, has: { _ in false }))
    }

    // MARK: store

    func testSaveDownloadsPersistsAndReloads() async throws {
        let store = makeStore()
        var finished: OfflineProgress?
        store.onFinished = { finished = $0 }
        XCTAssertEqual(try store.save(id: "p1", name: "Mix", kind: .playlist, tracks: tracks("a", "b", "c")), .now)
        await settle(store)
        XCTAssertEqual(finished, OfflineProgress(id: "p1", name: "Mix", done: 3, total: 3, failed: 0))
        XCTAssertEqual(store.downloaded, ["a", "b", "c"])
        XCTAssertEqual(store.glyph("p1", pageTotal: 3), .done)
        XCTAssertEqual(fetched("/api/v1/stream/a/whole/"), ["GET /api/v1/stream/a/whole/aac-320?norm=track&t=TICKET"], "a ticket, never the token")
        XCTAssertFalse(StubServer.seen.contains { $0.url.absoluteString.contains("tok") })
        XCTAssertNil(StubServer.seen.first { $0.path.hasPrefix("/api/v1/stream/a/") }?.headers["Authorization"])
        XCTAssertEqual(try String(contentsOf: filesDir().appendingPathComponent("a.m4a"), encoding: .utf8), "audio-a")

        // A new run (relaunch) reads the same index from disk.
        store.detach()
        let again = makeStore()
        XCTAssertEqual(again.summary("p1"), OfflineSummary(have: 3, total: 3))
        XCTAssertEqual(again.downloaded, ["a", "b", "c"])
        XCTAssertEqual(again.index.collections.first?.name, "Mix")
    }

    func testOriginalKeepsServerExtension() async throws {
        let store = makeStore(prefs: ["phoneQuality": .string("original")])
        try store.save(id: "al", name: "A", kind: .album, tracks: [makeTrack("f", codec: "FLAC")])
        await settle(store)
        XCTAssertEqual(store.localFile("f")?.lastPathComponent, "f.flac")
        XCTAssertEqual(fetched("/api/v1/download/f"), ["GET /api/v1/download/f?format=original&t=TICKET"])
    }

    func testFailuresCountAndUpdateRetries() async throws {
        failing = ["b"]; serve()
        let store = makeStore()
        var finished: OfflineProgress?
        store.onFinished = { finished = $0 }
        try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a", "b"))
        await settle(store)
        XCTAssertEqual(finished?.failed, 1)
        XCTAssertEqual(finished?.done, 1)
        XCTAssertEqual(fetched("/api/v1/stream/b/").count, 3, "3 tries")
        XCTAssertEqual(store.glyph("p", pageTotal: 2), .part)
        failing = []; serve()
        finished = nil
        try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a", "b"))
        await settle(store)
        XCTAssertEqual(store.summary("p"), OfflineSummary(have: 2, total: 2))
        XCTAssertEqual(fetched("/api/v1/stream/a/").count, 1, "a is not fetched again")
    }

    func testResumeAfterRelaunchFinishesTheRest() async throws {
        unreachable = ["b", "c"]; serve()
        let store = makeStore()
        var toasts = 0
        store.onFinished = { _ in toasts += 1 }
        try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a", "b", "c"))
        await settle(store)
        XCTAssertEqual(toasts, 0, "cut off by the network: no finish toast")
        XCTAssertEqual(store.summary("p")?.have, 1)
        store.detach()

        unreachable = []; serve()
        let again = makeStore()
        var finished: OfflineProgress?
        again.onFinished = { finished = $0 }
        again.resume()
        await eventually { finished != nil }
        await settle(again)
        XCTAssertEqual(again.summary("p"), OfflineSummary(have: 3, total: 3))
        XCTAssertEqual(finished?.done, 3)
    }

    func testResumeAdoptsFilesPlacedInTheBackground() async throws {
        let store = makeStore()
        offlineFlag = true
        XCTAssertEqual(try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a")), .later)
        XCTAssertNil(store.active)
        XCTAssertTrue(StubServer.seen.isEmpty, "offline: only remembered")
        // A background download finished while the app was gone.
        try FileManager.default.createDirectory(at: filesDir(), withIntermediateDirectories: true)
        try Data("bg".utf8).write(to: filesDir().appendingPathComponent("a.m4a"))
        offlineFlag = false
        store.resume()
        XCTAssertTrue(store.has("a"))
        XCTAssertEqual(store.summary("p"), OfflineSummary(have: 1, total: 1))
        await settle(store)
        XCTAssertTrue(fetched("/api/v1/stream/").isEmpty, "the file is there: nothing is fetched")
    }

    func testRemovalKeepsWhatOthersHold() async throws {
        let store = makeStore()
        try store.save(id: "p1", name: "One", kind: .playlist, tracks: tracks("a", "b"))
        await settle(store)
        try store.save(id: "p2", name: "Two", kind: .playlist, tracks: tracks("b", "c"))
        await settle(store)
        store.remove("p1")
        await store.flushWrites()
        let fm = FileManager.default
        XCTAssertFalse(fm.fileExists(atPath: filesDir().appendingPathComponent("a.m4a").path))
        XCTAssertTrue(fm.fileExists(atPath: filesDir().appendingPathComponent("b.m4a").path), "p2 still holds b")
        XCTAssertNil(store.summary("p1"))
        XCTAssertEqual(store.glyph("p1", pageTotal: 2), .none)
        XCTAssertEqual(store.downloaded, ["b", "c"])

        // Another account on this server holds c: removing it here keeps the file.
        store.detach()
        let other = makeStore(user: "u2")
        XCTAssertTrue(other.index.collections.isEmpty, "libraries are per account")
        try other.save(id: "p9", name: "Theirs", kind: .playlist, tracks: tracks("c"))
        await settle(other)
        other.detach()
        let mine = makeStore()
        XCTAssertEqual(mine.summary("p2"), OfflineSummary(have: 2, total: 2), "survives sign-out")
        // Asked at once, before the other accounts' indexes were read: the deletion waits for them.
        mine.remove("p2")
        await mine.flushWrites()
        XCTAssertFalse(fm.fileExists(atPath: filesDir().appendingPathComponent("b.m4a").path))
        XCTAssertTrue(fm.fileExists(atPath: filesDir().appendingPathComponent("c.m4a").path))
    }

    func testFilesNoIndexKnowsAreSweptOnSignIn() async throws {
        try FileManager.default.createDirectory(at: filesDir(), withIntermediateDirectories: true)
        let orphan = filesDir().appendingPathComponent("old-server-id.flac")
        try Data("left over".utf8).write(to: orphan)
        let store = makeStore()
        try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a"))
        await settle(store)
        XCTAssertFalse(FileManager.default.fileExists(atPath: orphan.path))
        XCTAssertNotNil(store.localFile("a"))
    }

    func testLocalFileIsWhatThePlayerGets() async throws {
        let store = makeStore()
        try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a"))
        await settle(store)
        let file = try XCTUnwrap(store.localFile("a"))
        XCTAssertTrue(file.isFileURL)
        XCTAssertNil(store.localFile("zzz"))
        // The file went missing from disk: stream instead.
        try FileManager.default.removeItem(at: file)
        XCTAssertNil(store.localFile("a"))
    }

    func testOfflineRowsAndPages() async throws {
        let store = makeStore()
        try store.save(id: "p", name: "P", kind: .playlist, tracks: tracks("a"))
        await settle(store)
        let page = tracks("a", "b")
        XCTAssertFalse(store.unavailable("b"))
        XCTAssertEqual(store.playablePage(page)?.count, 2)
        offlineFlag = true
        XCTAssertTrue(store.unavailable("b"))
        XCTAssertFalse(store.unavailable("a"))
        XCTAssertEqual(store.playablePage(page)?.map(\.id), ["a"])
        XCTAssertNil(store.playable(page, at: 1))
        XCTAssertEqual(store.playable(page, at: 0)?.tracks.map(\.id), ["a"])
    }

    // MARK: against the server's listing

    func testComparingWithTheServerFetchesWhatChangedAndDropsWhatLeft() async throws {
        let store = makeStore()
        try store.save(id: "p", name: "Mix", kind: .playlist, tracks: tracks("a", "b", "c"))
        await settle(store)

        // The same songs: the versions are learned, nothing is fetched again.
        listings["p"] = listing("p", version: "v1", [item("a", version: "1"), item("b", version: "1"), item("c", version: "1")]); serve()
        await store.compareWithServer()
        await settle(store)
        XCTAssertEqual(fetched("/api/v1/stream/").count, 3)
        XCTAssertEqual(store.index.collection("p")?.version, "v1")

        // Nothing changed: asked, and left alone.
        await store.compareWithServer()
        XCTAssertEqual(fetched("/api/v1/offline/playlist/p").count, 2)

        // b's file changed, c left the playlist, d joined, and it was renamed.
        listings["p"] = listing("p", name: "Road", version: "v2", [item("a", version: "1"), item("b", version: "2"), item("d", version: "1")]); serve()
        await store.compareWithServer()
        await settle(store)
        XCTAssertEqual(store.index.collection("p")?.name, "Road")
        XCTAssertEqual(store.index.collection("p")?.trackIds, ["a", "b", "d"])
        XCTAssertEqual(store.downloaded, ["a", "b", "d"])
        XCTAssertEqual(fetched("/api/v1/stream/a/").count, 1)
        XCTAssertEqual(fetched("/api/v1/stream/b/").count, 2)
        XCTAssertEqual(fetched("/api/v1/stream/d/").count, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: filesDir().appendingPathComponent("c.m4a").path))

        // A playlist the server no longer has stays as it is on the device.
        listings = [:]; serve()
        await store.compareWithServer()
        XCTAssertEqual(store.downloaded, ["a", "b", "d"])
    }

    func testAChangedQualitySettingDoesNotFetchEverythingAgainByItself() async throws {
        var prefs: [String: JSONValue] = [:]
        let s = StubServer.session()
        let store = OfflineStore(root: root, transport: { OfflineSessionTransport(session: s) })
        store.freeSpace = { nil }
        let api = APIClient(baseURL: URL(string: "https://music.invalid")!, token: "tok", deviceId: testDevice.id, session: s)
        store.attach(api: api, server: "music.invalid", userId: "u1", prefs: { prefs }, tablet: false)
        try store.save(id: "p", name: "Mix", kind: .playlist, tracks: tracks("a"))
        await settle(store)
        prefs = ["phoneQuality": "low"]
        listings["p"] = listing("p", version: "v1", [item("a", version: "1"), item("b", version: "1")]); serve()
        await store.compareWithServer()
        await settle(store)
        XCTAssertEqual(fetched("/api/v1/stream/a/").count, 1, "kept at the quality it was saved at")
        XCTAssertEqual(fetched("/api/v1/stream/b/"), ["GET /api/v1/stream/b/whole/aac-96?norm=track&t=TICKET"], "a new song follows the setting")
    }

    // MARK: plays and search

    func testOfflinePlaysAreHandedInAsOneBatchAndSearchFindsDownloadedSongs() async throws {
        let store = makeStore()
        try store.save(id: "p", name: "P", kind: .playlist, tracks: [makeTrack("a", title: "Café del Mar"), makeTrack("b")])
        await settle(store)
        XCTAssertEqual(store.search("cafe mar").map(\.id), ["a"])
        XCTAssertEqual(store.search("artist").count, 2)
        XCTAssertTrue(store.search("nothing").isEmpty)
        store.recordPlay("a", at: 20, listenedMs: 900)
        store.recordPlay("b", at: 10)
        XCTAssertEqual(store.index.plays.count, 2)

        // The server cannot be reached: they stay.
        unreachable = ["batch"]; serve()
        await store.flushPlays()
        XCTAssertEqual(store.index.plays.count, 2)

        unreachable = []; serve()
        await store.flushPlays()
        XCTAssertTrue(store.index.plays.isEmpty)
        let sent = try XCTUnwrap(StubServer.seen.last { $0.path == "/api/v1/plays/batch" })
        let plays = try XCTUnwrap(sent.json?["plays"] as? [[String: Any]])
        XCTAssertEqual(plays.map { $0["trackId"] as? String }, ["b", "a"], "oldest first")
        XCTAssertEqual(plays[1]["listenedMs"] as? Int, 900)
        XCTAssertEqual(plays[0]["client"] as? String, "offline")
        XCTAssertNotNil(plays[0]["id"], "an id of its own: handing it in twice counts once")
    }
}

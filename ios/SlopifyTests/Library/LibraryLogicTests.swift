import XCTest
@testable import Slopify

private func pl(_ id: String, _ n: Int = 0) -> LibraryEntry {
    .of(PlaylistSummary(id: id, name: "P \(id)", art: nil, trackCount: n, durationMs: 0, createdAt: 0, updatedAt: 0))
}
private func al(_ id: String) -> LibraryEntry {
    .of(AlbumSummary(id: id, title: "A \(id)", artist: ArtistRef(id: "ar", name: "Band"), year: 2000, art: nil, trackCount: 1, durationMs: 1, addedAt: 0))
}
private func ar(_ id: String) -> LibraryEntry { .of(ArtistSummary(id: id, name: "R \(id)", art: nil, albumCount: 1, trackCount: 1)) }
private func folder(_ id: String, _ items: [LibraryEntry] = [], name: String = "F") -> LibraryEntry {
    .folder(LibraryFolder(id: id, name: name, art: nil), items: items)
}
/// Ids as a tree: "fd1[x,y]".
private func ids(_ items: [LibraryEntry]) -> [String] {
    items.map { $0.kind == .folder ? "\($0.id)[\(ids($0.items).joined(separator: ","))]" : $0.id }
}

final class LibraryArrangementTests: XCTestCase {
    func testServerDocumentBecomesEntries() throws {
        let json = #"""
        {"items":[
          {"kind":"playlist","playlist":{"id":"p1","name":"One","art":null,"trackCount":2,"durationMs":5,"createdAt":1,"updatedAt":1}},
          {"kind":"folder","folder":{"id":"f1","name":"Gym","art":"abc"},"items":[
            {"kind":"album","savedAt":3,"album":{"id":"a1","title":"Kid A","artist":{"id":"r1","name":"Radiohead"},"year":2000,"art":null,"trackCount":10,"durationMs":9,"addedAt":0}},
            {"kind":"folder","folder":{"id":"f2","name":"Deep","art":null},"items":[
              {"kind":"artist","followedAt":4,"artist":{"id":"r1","name":"Radiohead","art":null,"albumCount":1,"trackCount":10}}]}]},
          {"kind":"podcast","id":"x"}]}
        """#
        let doc = try JSONDecoder().decode(YourLibrary.self, from: Data(json.utf8))
        let items = LibraryEntry.list(doc.items)
        // A kind this version does not know is left out.
        XCTAssertEqual(ids(items), ["p1", "f1[a1,f2[r1]]"])
        XCTAssertEqual(items[1].folderArt, "abc")
        XCTAssertEqual(items[1].items[0].name, "Kid A")
        XCTAssertEqual(LibraryText.subtitle(items[1]), L("Folder") + LibraryText.dot + L("{n} items", ["n": 2]))
        // The kept copy reads back the same.
        let kept = try JSONDecoder().decode([LibraryEntry].self, from: JSONEncoder().encode(items))
        XCTAssertEqual(kept, items)
    }

    func testPinnedFloatKeepingListOrder() {
        let items = [pl("p1"), ar("r1"), folder("fd2"), pl("p2"), folder("fd1", [pl("p3")]), al("a1")]
        XCTAssertEqual(LibraryArrangement(items: items, pinned: []).top.map(\.id), ["p1", "r1", "fd2", "p2", "fd1", "a1"])
        // In list order, not pin order; something pinned inside a folder stays in it.
        XCTAssertEqual(LibraryArrangement(items: items, pinned: ["a1", "p2", "p3"]).top.map(\.id), ["p2", "a1", "p1", "r1", "fd2", "fd1"])
    }

    func testTreeAndFlatShown() {
        let a = LibraryArrangement(items: [folder("fd1", [pl("p1"), folder("fd2", [al("a2")])]), al("a1"), pl("p2")], pinned: [])
        func shown(_ f: LibraryFilter? = nil, _ q: String = "", offline: Bool = false, downloaded: Set<String> = [], open: Set<String> = [], shut: String? = nil) -> [LibraryArrangement.Row] {
            a.shown(filter: f, query: q, offline: offline, downloaded: downloaded, openFolders: open, shut: shut)
        }
        XCTAssertEqual(shown().map(\.id), ["fd1", "a1", "p2"])
        let open = shown(open: ["fd1", "fd2"])
        XCTAssertEqual(open.map(\.id), ["fd1", "p1", "fd2", "a2", "a1", "p2"])
        XCTAssertEqual(open.map(\.depth), [0, 1, 1, 2, 0, 0])
        XCTAssertEqual(open[1].parent, "fd1")
        XCTAssertEqual(open[3].parent, "fd2")
        // A folder inside a shut folder does not show, open or not.
        XCTAssertEqual(shown(open: ["fd2"]).map(\.id), ["fd1", "a1", "p2"])
        // The folder being dragged shows shut.
        XCTAssertEqual(shown(open: ["fd1", "fd2"], shut: "fd1").map(\.id), ["fd1", "a1", "p2"])
        // Flat: what folders hold inline at the folder's place, however deep; no folders.
        XCTAssertEqual(shown(.playlist).map(\.id), ["p1", "p2"])
        XCTAssertEqual(shown(.album).map(\.id), ["a2", "a1"])
        XCTAssertEqual(shown(nil, "  a A1 ").map(\.id), ["a1"])
        XCTAssertEqual(shown(offline: true, downloaded: ["p2", "a2"]).map(\.id), ["a2", "p2"])
        XCTAssertTrue(shown(.album).allSatisfy { $0.parent == nil && $0.depth == 0 })
    }

    func testShowLiked() {
        XCTAssertTrue(LibraryArrangement.showLiked(filter: nil, query: "", likedName: "Liked Songs", offline: false, likedDownloaded: false))
        XCTAssertTrue(LibraryArrangement.showLiked(filter: .playlist, query: "liked", likedName: "Liked Songs", offline: false, likedDownloaded: false))
        XCTAssertFalse(LibraryArrangement.showLiked(filter: .album, query: "", likedName: "Liked Songs", offline: false, likedDownloaded: false))
        XCTAssertFalse(LibraryArrangement.showLiked(filter: nil, query: "zzz", likedName: "Liked Songs", offline: false, likedDownloaded: false))
        XCTAssertFalse(LibraryArrangement.showLiked(filter: nil, query: "", likedName: "Liked Songs", offline: true, likedDownloaded: false))
    }

    func testCreateRenameDeleteFolder() {
        let items = [pl("a"), folder("fd1", [pl("x"), folder("in", [pl("y")])]), pl("b")]
        let created = LibraryArrangement.creatingFolder(items, tempId: "new-1", name: "New")
        XCTAssertEqual(ids(created), ["new-1[]", "a", "fd1[x,in[y]]", "b"])
        XCTAssertEqual(created[0].name, "New")
        XCTAssertEqual(LibraryArrangement.find(LibraryArrangement.renamingFolder(items, id: "in", name: "Run"), "in")?.name, "Run")
        // What it held goes back where the folder was, at any depth.
        XCTAssertEqual(ids(LibraryArrangement.deletingFolder(items, id: "fd1")), ["a", "x", "in[y]", "b"])
        XCTAssertEqual(ids(LibraryArrangement.deletingFolder(items, id: "in")), ["a", "fd1[x,y]", "b"])
        XCTAssertEqual(ids(LibraryArrangement.without(items, "y")), ["a", "fd1[x,in[]]", "b"])
    }

    func testPlacedIsTheArrangementAlone() throws {
        let placed = LibraryArrangement.placed([pl("p"), folder("f", [al("a"), folder("g", [ar("r")])])])
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ArrangeYourLibraryBody(items: placed))) as? NSDictionary
        XCTAssertEqual(json, ["items": [
            ["kind": "playlist", "id": "p"],
            ["kind": "folder", "id": "f", "items": [["kind": "album", "id": "a"], ["kind": "folder", "id": "g", "items": [["kind": "artist", "id": "r"]]]]],
        ]])
    }

    func testDropRules() {
        // Rows shown: fd1 (open) > x, then a, b, fdE (open, empty).
        let a = LibraryArrangement(items: [folder("fd1", [pl("x")]), pl("a"), pl("b"), folder("fdE")], pinned: [])
        let open: Set<String> = ["fd1", "fdE"]
        let shown = a.shown(filter: nil, query: "", offline: false, downloaded: [], openFolders: open)
        let rows = shown.map(\.id)
        XCTAssertEqual(rows, ["fd1", "x", "a", "b", "fdE"])
        func drop(_ id: String, _ to: Int, into: String? = nil) -> [String] {
            ids(a.dropping(id: id, to: to, into: into, rows: rows, shown: shown) { open.contains($0) })
        }
        // Onto a folder: first in it.
        XCTAssertEqual(drop("b", 0, into: "fd1"), ["fd1[b,x]", "a", "fdE[]"])
        // Onto a folder that is not there: nothing moves.
        XCTAssertEqual(drop("b", 0, into: "gone"), ["fd1[x]", "a", "b", "fdE[]"])
        // Before a folder's first child: in the folder.
        XCTAssertEqual(drop("b", 1), ["fd1[b,x]", "a", "fdE[]"])
        // Right under an open empty folder: in it.
        XCTAssertEqual(drop("a", 4), ["fd1[x]", "b", "fdE[a]"])
        // Top level after the row above (a child counts as its folder).
        XCTAssertEqual(drop("b", 2), ["fd1[x]", "b", "a", "fdE[]"])
        XCTAssertEqual(drop("b", 0), ["b", "fd1[x]", "a", "fdE[]"])
        // Out of its folder, between two things at the top.
        XCTAssertEqual(drop("x", 2), ["fd1[]", "a", "x", "b", "fdE[]"])
        // A folder goes into a folder too: between another folder's things.
        XCTAssertEqual(drop("fdE", 1), ["fd1[fdE[],x]", "a", "b"])
    }

    func testDropsAfterANestedChildLandAfterTheOutermostFolder() {
        let a = LibraryArrangement(items: [folder("f", [folder("g", [pl("x")])]), pl("a"), pl("b")], pinned: [])
        let open: Set<String> = ["f", "g"]
        let shown = a.shown(filter: nil, query: "", offline: false, downloaded: [], openFolders: open)
        XCTAssertEqual(shown.map(\.id), ["f", "g", "x", "a", "b"])
        // Under x (the last thing of g in f), before a: after f at the top.
        XCTAssertEqual(ids(a.dropping(id: "b", to: 3, into: nil, rows: shown.map(\.id), shown: shown) { open.contains($0) }), ["f[g[x]]", "b", "a"])
    }

    func testFoldersOnlyGoSoDeep() {
        // f1 > f2 > f3 > f4 > f5 is as deep as it goes.
        var chain = folder("f5")
        for n in stride(from: 4, through: 1, by: -1) { chain = folder("f\(n)", [chain]) }
        let a = LibraryArrangement(items: [chain, pl("p"), folder("g", [folder("h")])], pinned: [])
        let open: Set<String> = ["f1", "f2", "f3", "f4", "f5"]
        let shown = a.shown(filter: nil, query: "", offline: false, downloaded: [], openFolders: open)
        func row(_ id: String) -> LibraryArrangement.Row? { shown.first { $0.id == id } }
        XCTAssertEqual(row("f5")?.depth, 4)
        XCTAssertTrue(LibraryArrangement.fits(a.entry("p"), into: row("f5")))
        XCTAssertFalse(LibraryArrangement.fits(a.entry("g"), into: row("f5")))
        XCTAssertTrue(LibraryArrangement.fits(a.entry("g"), into: row("f3")))   // g holds h: two levels
        XCTAssertFalse(LibraryArrangement.fits(a.entry("g"), into: row("f4")))
        XCTAssertFalse(LibraryArrangement.fits(a.entry("p"), into: row("p")))   // not a folder
        XCTAssertFalse(LibraryArrangement.fits(nil, into: row("f1")))
        // Right under the open, empty f5 a folder does not fit: it lands at the top, after f1.
        let dropped = a.dropping(id: "g", to: 5, into: nil, rows: shown.map(\.id), shown: shown) { open.contains($0) }
        XCTAssertEqual(dropped.map(\.id), ["f1", "g", "p"])
    }

    func testPinToggle() {
        XCTAssertEqual(LibraryArrangement.togglingPin(["a"], id: "b"), ["a", "b"])
        XCTAssertEqual(LibraryArrangement.togglingPin(["a", "b"], id: "a"), ["b"])
    }

    func testEmptyStates() {
        XCTAssertEqual(LibraryEmptyState.pick(offline: true, showLiked: false, shownCount: 0, query: "", filter: nil, loading: false, settled: false, likedCountKnown: false), .nothingDownloaded)
        XCTAssertEqual(LibraryEmptyState.pick(offline: false, showLiked: true, shownCount: 0, query: "", filter: nil, loading: false, settled: true, likedCountKnown: true), .createFirst)
        XCTAssertNil(LibraryEmptyState.pick(offline: false, showLiked: true, shownCount: 0, query: "", filter: nil, loading: false, settled: false, likedCountKnown: true))
        XCTAssertEqual(LibraryEmptyState.pick(offline: false, showLiked: false, shownCount: 0, query: " zz ", filter: nil, loading: false, settled: true, likedCountKnown: true), .noMatch("zz"))
        XCTAssertEqual(LibraryEmptyState.pick(offline: false, showLiked: false, shownCount: 0, query: "", filter: .artist, loading: false, settled: true, likedCountKnown: true), .noArtists)
        XCTAssertEqual(LibraryEmptyState.pick(offline: false, showLiked: false, shownCount: 0, query: "", filter: .album, loading: false, settled: true, likedCountKnown: true), .noAlbums)
        XCTAssertNil(LibraryEmptyState.pick(offline: false, showLiked: false, shownCount: 0, query: "", filter: .album, loading: true, settled: true, likedCountKnown: true))
    }

    func testOpenFoldersPersist() {
        let d = UserDefaults(suiteName: "library-tests-\(UUID().uuidString)")!
        XCTAssertEqual(LibraryOpenFolders.load(d), [])
        LibraryOpenFolders.save(["fd2", "fd1"], d)
        XCTAssertEqual(d.string(forKey: LibraryOpenFolders.key), #"["fd1","fd2"]"#)
        XCTAssertEqual(LibraryOpenFolders.load(d), ["fd1", "fd2"])
    }
}

final class LibraryDragTests: XCTestCase {
    private func listRows(_ n: Int, folderAt: Int? = nil) -> [LibraryDrag.Row] {
        (0..<n).map { LibraryDrag.Row(id: "r\($0)", folder: $0 == folderAt, rect: CGRect(x: 16, y: CGFloat($0) * 80, width: 361, height: 80)) }
    }

    func testHalvesPickBeforeOrAfter() {
        let rows = listRows(4)
        let start = LibraryDrag.Target(to: 0, into: nil)
        // Lifted row 0; finger over row 2's upper half -> slot 1 (before it among the others).
        XCTAssertEqual(LibraryDrag.target(rows, from: 0, current: start, at: CGPoint(x: 100, y: 170), canEnter: { _ in true }), .init(to: 1, into: nil))
        XCTAssertEqual(LibraryDrag.target(rows, from: 0, current: start, at: CGPoint(x: 100, y: 230), canEnter: { _ in true }), .init(to: 2, into: nil))
        // Above everything / below everything.
        XCTAssertEqual(LibraryDrag.target(rows, from: 2, current: .init(to: 2), at: CGPoint(x: 100, y: -20), canEnter: { _ in true }).to, 0)
        XCTAssertEqual(LibraryDrag.target(rows, from: 0, current: start, at: CGPoint(x: 100, y: 999), canEnter: { _ in true }).to, 3)
    }

    func testFolderMiddleBand() {
        let rows = listRows(3, folderAt: 2)
        let t = LibraryDrag.target(rows, from: 0, current: .init(to: 0), at: CGPoint(x: 100, y: 200), canEnter: { _ in true })
        XCTAssertEqual(t.into, "r2")
        XCTAssertNil(LibraryDrag.target(rows, from: 0, current: .init(to: 0), at: CGPoint(x: 100, y: 200), canEnter: { _ in false }).into)
        XCTAssertNil(LibraryDrag.dropLine(rows, from: 0, target: t))
    }

    func testShiftsAndLine() {
        let rows = listRows(3)
        // Lifted 0 aimed at slot 2: rows 1 and 2 move up one place.
        XCTAssertEqual(LibraryDrag.shift(rows, from: 0, to: 2, 1), CGSize(width: 0, height: -80))
        XCTAssertEqual(LibraryDrag.shift(rows, from: 0, to: 2, 2), CGSize(width: 0, height: -80))
        XCTAssertEqual(LibraryDrag.shift(rows, from: 0, to: 1, 2), .zero)
        XCTAssertNil(LibraryDrag.dropLine(rows, from: 1, target: .init(to: 1)))
        XCTAssertEqual(LibraryDrag.dropLine(rows, from: 0, target: .init(to: 2)), CGRect(x: 20, y: 199, width: 353, height: 2))
    }

    func testGridUsesLeftRightHalves() {
        let rows = (0..<4).map { i in LibraryDrag.Row(id: "g\(i)", folder: false, rect: CGRect(x: i % 2 == 0 ? 16 : 204, y: CGFloat(i / 2) * 220, width: 172, height: 210)) }
        XCTAssertEqual(LibraryDrag.target(rows, from: 0, current: .init(to: 0), at: CGPoint(x: 350, y: 300), canEnter: { _ in true }).to, 3)
        XCTAssertEqual(LibraryDrag.target(rows, from: 0, current: .init(to: 0), at: CGPoint(x: 220, y: 300), canEnter: { _ in true }).to, 2)
    }

    func testAutoScroll() {
        XCTAssertEqual(LibraryDrag.autoScroll(y: 0, height: 600), -18)
        XCTAssertEqual(LibraryDrag.autoScroll(y: 28, height: 600), -9)
        XCTAssertEqual(LibraryDrag.autoScroll(y: 300, height: 600), 0)
        XCTAssertEqual(LibraryDrag.autoScroll(y: 600, height: 600), 18)
    }
}

final class LibraryTextTests: XCTestCase {
    func testMovedUsesFinalIndexes() {
        // A song drag's slot is its final index, which is what the server's move takes.
        XCTAssertEqual(LibraryText.moved(["a", "b", "c", "d"], from: 3, to: 0), ["d", "a", "b", "c"])
        XCTAssertEqual(LibraryText.moved(["a", "b", "c", "d"], from: 0, to: 2), ["b", "c", "a", "d"])
    }

    func testFindMatchesEveryWord() {
        let t = makeTrack("1", title: "Paranoid Android", artists: [("r", "Radiohead")], album: "OK Computer")
        XCTAssertTrue(LibraryText.matches(t, query: "android radio"))
        XCTAssertTrue(LibraryText.matches(t, query: "ＯＫ"))
        XCTAssertFalse(LibraryText.matches(t, query: "android blur"))
        XCTAssertTrue(LibraryText.matches(t, query: "  "))
    }

    func testLikedOrderNewestFirstThenSort() {
        let rows = ["a": makeTrack("a", title: "Zebra", artists: [("1", "Beta")], album: "m"),
                    "b": makeTrack("b", title: "apple", artists: [("2", "alpha")], album: "z"),
                    "c": makeTrack("c", title: "Mango", artists: [("3", "Gamma")], album: "a")]
        let at: [String: Timestamp] = ["a": 3, "b": 1, "c": 2, "missing": 9]
        XCTAssertEqual(LibraryText.likedOrder(at, rows: rows, sort: .recent).map(\.id), ["a", "c", "b"])
        XCTAssertEqual(LibraryText.likedOrder(at, rows: rows, sort: .title).map(\.id), ["b", "c", "a"])
        XCTAssertEqual(LibraryText.likedOrder(at, rows: rows, sort: .artist).map(\.id), ["b", "a", "c"])
        XCTAssertEqual(LibraryText.likedOrder(at, rows: rows, sort: .album).map(\.id), ["c", "a", "b"])
    }

    func testCoverIsSentSmall() throws {
        // A phone photo is not uploaded at full size.
        let big = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 1500)).image { c in
            UIColor.red.setFill(); c.fill(CGRect(x: 0, y: 0, width: 3000, height: 1500))
        }
        let sent = try XCTUnwrap(LibraryStore.coverJPEG(big).flatMap(UIImage.init(data:)))
        XCTAssertEqual(max(sent.size.width * sent.scale, sent.size.height * sent.scale), 1024)
        XCTAssertEqual(min(sent.size.width * sent.scale, sent.size.height * sent.scale), 512)
        let small = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40), format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).image { _ in }
        let kept = try XCTUnwrap(LibraryStore.coverJPEG(small).flatMap(UIImage.init(data:)))
        XCTAssertEqual(kept.size.width * kept.scale, 40)
    }
}

/// Changes to Your Library are optimistic: shown at once, read again from the server when
/// they went, rolled back when the server refuses.
@MainActor
final class LibraryStoreTests: XCTestCase {
    private var api: APIClient!
    private var playlists: Playlists!
    private var likes: Likes!
    private var dir: URL!

    nonisolated(unsafe) private static var order = ["p1", "p2"]
    nonisolated(unsafe) private static var refuse = false

    private static func playlistJSON(_ id: String) -> String {
        #"{"id":"\#(id)","name":"P \#(id)","art":null,"trackCount":0,"durationMs":0,"createdAt":1,"updatedAt":1}"#
    }
    private static func library() -> String {
        #"{"items":["# + order.map { #"{"kind":"playlist","playlist":\#(playlistJSON($0))}"# }.joined(separator: ",") + "]}"
    }

    override func setUp() async throws {
        StubServer.reset()
        Self.order = ["p1", "p2"]; Self.refuse = false
        StubServer.answer = { seen in
            switch (seen.method, seen.path) {
            case ("GET", "/api/v1/your-library"): return .json(Self.library())
            case ("PUT", "/api/v1/your-library/order"):
                if Self.refuse { return .error(500, "nope") }
                Self.order = ((seen.json?["items"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }
                return .json(Self.library())
            case ("DELETE", "/api/v1/playlists/p1"):
                if Self.refuse { return .error(403, "forbidden") }
                Self.order.removeAll { $0 == "p1" }
                return .json(#"{"ok":true}"#)
            case ("GET", "/api/v1/playlists"): return .json("[" + Self.order.map(Self.playlistJSON).joined(separator: ",") + "]")
            case ("POST", "/api/v1/your-library/folders"): return .json(#"{"id":"f9","name":"Gym","art":null}"#)
            case ("GET", "/api/v1/likes/tracks"):
                let offset = Int(URLComponents(url: seen.url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "offset" }?.value ?? "0") ?? 0
                let page = (offset..<min(offset + LibraryStore.likedPage, 501)).map { i in
                    #"{"likedAt":\#(1000 - i),"track":\#(String(data: try! JSONEncoder().encode(makeTrack("t\(i)")), encoding: .utf8)!)}"#
                }
                return .json(#"{"items":[\#(page.joined(separator: ","))],"total":501}"#)
            default: return .json("{}")
            }
        }
        api = APIClient(baseURL: URL(string: "https://example.invalid")!, token: "t", deviceId: testDevice.id, session: StubServer.session())
        playlists = Playlists(); playlists.attach(api)
        likes = Likes(); likes.attach(api)
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("library-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    private func makeStore(user: String = "u1") -> LibraryStore {
        let store = LibraryStore(directory: dir)
        store.attach(api, playlists: playlists, likes: likes)
        store.use(userId: user)
        return store
    }

    func testReadsTheDocumentAndASavedArrangementWins() async {
        let store = makeStore()
        XCTAssertTrue(store.loading)
        await store.refresh()
        XCTAssertFalse(store.loading)
        XCTAssertEqual(store.items.map(\.id), ["p1", "p2"])
        let went = store.arrange(Array(store.items.reversed()))
        XCTAssertEqual(store.items.map(\.id), ["p2", "p1"]) // shown at once
        let ok = await went.value
        XCTAssertTrue(ok)
        // The arrangement alone went up, and the server's document was read again after it.
        let put = StubServer.seen.first { $0.method == "PUT" }
        XCTAssertEqual((put?.json?["items"] as? [[String: String]])?.map { $0["kind"] }, ["playlist", "playlist"])
        XCTAssertEqual(StubServer.lines.last, "GET /api/v1/your-library")
        XCTAssertEqual(store.items.map(\.id), ["p2", "p1"])
    }

    func testRefusedChangeRollsBack() async {
        let store = makeStore()
        await store.refresh()
        Self.refuse = true
        let went = store.arrange(Array(store.items.reversed()))
        XCTAssertEqual(store.items.map(\.id), ["p2", "p1"])
        let ok = await went.value
        XCTAssertFalse(ok)
        XCTAssertEqual(store.items.map(\.id), ["p1", "p2"])
        // A playlist that could not be deleted is back in the list.
        let deleted = await store.deletePlaylist("p1", name: "P p1")
        XCTAssertFalse(deleted)
        XCTAssertEqual(store.items.map(\.id), ["p1", "p2"])
    }

    func testAnAnswerAskedForBeforeAChangeDoesNotUndoIt() async {
        let store = makeStore()
        await store.refresh()
        // A read is on its way when the listener drags; its (older) answer must not win.
        async let reading: Void = store.refresh()
        let went = store.arrange(Array(store.items.reversed()))
        await reading
        _ = await went.value
        XCTAssertEqual(store.items.map(\.id), ["p2", "p1"])
    }

    func testDeletePlaylistAndNewFolder() async {
        let store = makeStore()
        await store.refresh()
        let deleted = await store.deletePlaylist("p1", name: "P p1")
        XCTAssertTrue(deleted)
        XCTAssertEqual(store.items.map(\.id), ["p2"])
        XCTAssertEqual(playlists.list.map(\.id), ["p2"]) // menus that offer playlists follow
        let made = store.createFolder("Gym")
        XCTAssertEqual(store.items.first?.name, "Gym")    // shown before the server made it
        XCTAssertEqual(store.items.first?.kind, .folder)
        _ = await made.value
        XCTAssertEqual(StubServer.seen.first { $0.path.hasSuffix("/folders") }?.json?["name"] as? String, "Gym")
    }

    func testLikedSongsComeInPagesAndAreKeptForTheNextStart() async throws {
        let store = makeStore()
        await store.refresh()
        await store.loadLiked()
        XCTAssertEqual(store.likedRows.count, 501)
        XCTAssertEqual(store.likedAt["t500"], 500)
        XCTAssertEqual(StubServer.lines.filter { $0.contains("/likes/tracks") }, ["GET /api/v1/likes/tracks?limit=500&offset=0", "GET /api/v1/likes/tracks?limit=500&offset=500"])
        // The kept copy is written a moment later.
        let dir = dir!
        await eventually(10) { (try? FileManager.default.contentsOfDirectory(atPath: dir.path).isEmpty) == false }
        // Another account sees none of it; this one starts from the kept copy.
        XCTAssertTrue(makeStore(user: "u2").items.isEmpty)
        let again = makeStore()
        XCTAssertEqual(again.items.map(\.id), ["p1", "p2"])
        XCTAssertEqual(again.likedRows.count, 501)
        XCTAssertTrue(again.likedLoaded)
    }

    func testSomethingSavedElsewhereInTheAppIsFollowed() async {
        let store = makeStore()
        await store.refresh()
        Self.order = ["p3", "p1", "p2"]
        await playlists.refresh() // "New playlist" from a song's menu
        await eventually { store.items.map(\.id) == ["p3", "p1", "p2"] }
    }
}

/// The live drag shared by Your Library and playlist songs, all in list coordinates: a still
/// hold is the menu, a move lands in a slot (the playlist moves that one place there).
@MainActor
final class LibraryDragControllerTests: XCTestCase {
    private func songs(_ n: Int) -> [LibraryDrag.Row] {
        (0..<n).map { LibraryDrag.Row(id: "s\($0)", folder: false, rect: CGRect(x: 0, y: CGFloat($0) * 64, width: 393, height: 64)) }
    }

    func testStillHoldIsTheMenu() {
        let c = LibraryDragController()
        c.begin(id: "s1", rows: songs(4), at: CGPoint(x: 100, y: 100))
        c.move(to: CGPoint(x: 103, y: 104))
        XCTAssertEqual(c.end(), .hold("s1"))
        XCTAssertFalse(c.isLifted)
    }

    func testDragDownLandsInFinalSlot() {
        let c = LibraryDragController()
        c.begin(id: "s0", rows: songs(4), at: CGPoint(x: 100, y: 30))
        c.move(to: CGPoint(x: 100, y: 30 + 64 * 2 + 40))
        XCTAssertEqual(c.offset(for: "s0").height, 64 * 2 + 40) // under the finger
        XCTAssertEqual(c.offset(for: "s1").height, -64)         // slid up out of the way
        XCTAssertEqual(c.end(), .drop(id: "s0", to: 2, into: nil, rows: ["s0", "s1", "s2", "s3"]))
    }

    func testMovedBackIsNoDrop() {
        let c = LibraryDragController()
        c.begin(id: "s2", rows: songs(4), at: CGPoint(x: 100, y: 150))
        c.move(to: CGPoint(x: 100, y: 60))   // aims at slot 1
        // Back over the lower half of s1 (now slid down into slot 2): its own slot again.
        c.move(to: CGPoint(x: 100, y: 170))
        XCTAssertNil(c.end())
    }

    func testListScrollingUnderStillFingerRetargets() {
        // Auto-scroll: the finger stays put on screen but its list point moves 3 rows down.
        let c = LibraryDragController()
        c.begin(id: "s0", rows: songs(8), at: CGPoint(x: 100, y: 30))
        c.move(to: CGPoint(x: 100, y: 40))
        c.move(to: CGPoint(x: 100, y: 40 + 64 * 3))
        XCTAssertEqual(c.lift?.target.to, 3)
        XCTAssertEqual(c.end(), .drop(id: "s0", to: 3, into: nil, rows: (0..<8).map { "s\($0)" }))
    }

    func testCancelPutsBack() {
        let c = LibraryDragController()
        c.begin(id: "s0", rows: songs(4), at: CGPoint(x: 100, y: 30))
        c.move(to: CGPoint(x: 100, y: 200))
        c.cancel()
        XCTAssertFalse(c.isLifted)
        XCTAssertNil(c.end())
        XCTAssertEqual(c.offset(for: "s0"), .zero)
    }

    func testRecognizerOnlyBeginsOverADragRow() {
        // Flat mode / Liked Songs / hero: no row under the finger, so the scroll view keeps the touch.
        let c = LibraryDragController()
        XCTAssertNil(c.rowId(at: CGPoint(x: 100, y: 30)))
        c.rows = { [LibraryDrag.Row(id: "a", folder: false, rect: CGRect(x: 16, y: 80, width: 361, height: 80))] }
        XCTAssertNil(c.rowId(at: CGPoint(x: 100, y: 40)))   // the Liked row above
        XCTAssertEqual(c.rowId(at: CGPoint(x: 100, y: 120)), "a")
    }
}

import XCTest
@testable import Slopify

/// Add to playlist with songs already there.
final class PlaylistAddLogicTests: XCTestCase {
    func testDuplicatesAreTheOnesThereAndRepeatsInTheBatch() {
        XCTAssertEqual(PlaylistAdd.duplicates(["a", "b", "c", "b", "a"], existing: ["c"]), [false, false, true, true, true])
        XCTAssertEqual(PlaylistAdd.duplicates(["a", "b"], existing: []), [false, false])
    }

    func testEachDuplicateIsAskedAndNewOnesAlwaysGoIn() async {
        let ids = ["a", "x", "b", "y"]
        var asked: [(Int, Int)] = []
        let r = await PlaylistAdd.resolve(ids, duplicates: [false, true, false, true]) { i, left in
            asked.append((i, left)); return .init(add: i == 3)
        }
        XCTAssertEqual(asked.map(\.0), [1, 3])
        XCTAssertEqual(asked.map(\.1), [2, 1])
        XCTAssertEqual(r.kept, ["a", "b", "y"])
        XCTAssertEqual(r.skipped, 1)
    }

    func testDoThisForAllStopsAsking() async {
        let ids = ["x", "y", "a", "z"]
        var asked = 0
        let skip = await PlaylistAdd.resolve(ids, duplicates: [true, true, false, true]) { _, _ in asked += 1; return .init(add: false, forAll: true) }
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(skip.kept, ["a"]); XCTAssertEqual(skip.skipped, 3)
        asked = 0
        let add = await PlaylistAdd.resolve(ids, duplicates: [true, true, false, true]) { i, _ in asked += 1; return .init(add: true, forAll: i == 1) }
        XCTAssertEqual(asked, 2)
        XCTAssertEqual(add.kept, ids); XCTAssertEqual(add.skipped, 0)
    }

    func testToast() {
        XCTAssertEqual(PlaylistAdd.toast(added: 3, skipped: 0, name: "Road"), "Added to Road")
        XCTAssertEqual(PlaylistAdd.toast(added: 0, skipped: 2, name: "Road"), "Already in Road")
        XCTAssertEqual(PlaylistAdd.toast(added: 12, skipped: 3, name: "Road"), "Added 12 to Road, skipped 3 already there")
    }
}

/// The shared path: asks the server what is there, asks about duplicates, posts only what is kept.
@MainActor
final class PlaylistAddStoreTests: XCTestCase {
    nonisolated(unsafe) private static var existing: Set<String> = []
    private var api: APIClient!
    private let road = PlaylistSummary(id: "pl_1", name: "Road", art: nil, trackCount: 2, durationMs: 0, createdAt: 1, updatedAt: 1)

    override func setUp() async throws {
        StubServer.reset()
        StubServer.answer = { seen in
            let ids = seen.json?["trackIds"] as? [String] ?? []
            if seen.path.hasSuffix("/contains") {
                var out: [String] = []
                for id in ids where Self.existing.contains(id) && !out.contains(id) { out.append(id) }
                return .json(String(data: try! JSONSerialization.data(withJSONObject: ["ids": out]), encoding: .utf8)!)
            }
            if seen.path.hasSuffix("/items") { return .json(#"{"added":\#(ids.count)}"#) }
            return .json("[]")
        }
        api = APIClient(baseURL: URL(string: "https://example.invalid")!, token: "t", deviceId: testDevice.id, session: StubServer.session())
    }

    private func posts() -> [(path: String, ids: [String])] {
        StubServer.seen.filter { $0.method == "POST" }.map { ($0.path, $0.json?["trackIds"] as? [String] ?? []) }
    }

    func testAsksAboutEachDuplicateAndPostsOnlyWhatIsKept() async throws {
        Self.existing = ["b"]
        let store = Playlists(); store.attach(api)
        var asked: [(String, Bool)] = []
        store.askDuplicate = { t, p, showAll in
            XCTAssertEqual(p.name, "Road")
            asked.append((t.title, showAll))
            return .init(add: t.id == "a") // the second "a" goes in again, "b" does not
        }
        let r = try await store.add(tracks("a", "b", "c", "a"), to: road)
        XCTAssertEqual(r.added, 3); XCTAssertEqual(r.skipped, 1)
        XCTAssertEqual(asked.map(\.0), ["Tb", "Ta"])
        XCTAssertEqual(asked.map(\.1), [true, false]) // "Do this for all" only while more than one is left
        XCTAssertEqual(posts().map(\.path), ["/api/v1/playlists/pl_1/contains", "/api/v1/playlists/pl_1/items"])
        XCTAssertEqual(posts()[0].ids, ["a", "b", "c", "a"])
        XCTAssertEqual(posts()[1].ids, ["a", "c", "a"])
        XCTAssertEqual(store.revision["pl_1"], 1)
    }

    func testNoDuplicatesNoQuestionAndAllSkippedNoPost() async throws {
        Self.existing = ["b"]
        let store = Playlists(); store.attach(api)
        var asked = 0
        store.askDuplicate = { _, _, _ in asked += 1; return .init(add: false) }
        _ = try await store.add(tracks("a", "c"), to: road)
        XCTAssertEqual(asked, 0)
        XCTAssertEqual(posts().last { $0.path.hasSuffix("/items") }?.ids, ["a", "c"])
        let r = try await store.add(tracks("b"), to: road)
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(r.added, 0); XCTAssertEqual(r.skipped, 1)
        XCTAssertEqual(posts().filter { $0.path.hasSuffix("/items") }.count, 1)
        XCTAssertEqual(store.revision["pl_1"], 1) // only the first add changed it
    }
}

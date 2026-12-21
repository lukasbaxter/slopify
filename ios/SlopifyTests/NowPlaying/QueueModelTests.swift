import XCTest
@testable import Slopify

/// The queue page's rows against a player on fakes: read a page at a time, edits shown at
/// once, and the list not read again under an edit that is still on its way.
@MainActor
final class QueueModelTests: XCTestCase {
    private var rig: PlayerRig!

    /// The server's queue, as far as these tests need one: the first entry is current.
    private final class ServerQueue: @unchecked Sendable {
        private let lock = NSLock()
        private var entries: [QueueEntry]
        init(_ entries: [QueueEntry]) { self.entries = entries }

        func answer(_ seen: StubServer.Seen) -> StubServer.Answer {
            lock.withLock {
                let body = seen.json ?? [:]
                if seen.path.hasSuffix("/session/queue") {
                    let q = URLComponents(url: seen.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                    let offset = Int(q.first { $0.name == "offset" }?.value ?? "") ?? 0
                    let limit = Int(q.first { $0.name == "limit" }?.value ?? "") ?? 200
                    return .json(json(GetSessionQueueResponse(items: Array(entries.dropFirst(offset).prefix(limit)), total: entries.count, index: 0)))
                }
                if seen.path.hasSuffix("/remove"), let ids = body["entryIds"] as? [String] {
                    entries.removeAll { ids.contains($0.id) }
                } else if seen.path.hasSuffix("/restore"), let id = body["entryId"] as? String, let track = body["trackId"] as? String, let i = body["index"] as? Int {
                    entries.insert(QueueEntry(id: id, origin: .context, track: makeTrack(track)), at: min(i, entries.count))
                } else if seen.path.hasSuffix("/move"), let to = body["to"] as? Int,
                          let from = entries.firstIndex(where: { seen.path.contains("/" + $0.id + "/") }) {
                    let e = entries.remove(at: from)
                    entries.insert(e, at: min(to, entries.count))
                }
                var s = makeSession([], rev: 2)
                s.current = entries.first
                s.upNext = Array(entries.dropFirst().prefix(3))
                s.length = entries.count
                s.index = 0
                return .json(json(s))
            }
        }
    }

    override func setUp() async throws {
        StubServer.reset()
        rig = PlayerRig()
    }

    private func serve(_ ids: [String], origins: [String: QueueEntry.Origin] = [:]) {
        let server = ServerQueue(ids.map { entry($0, origin: origins[$0] ?? .context) })
        StubServer.answer = { server.answer($0) }
    }

    private func ids(_ n: Int) -> [String] { (0..<n).map { "s\($0)" } }

    func testReadsTheRowsAfterTheCurrentSongAndPages() async {
        let all = ids(260)
        serve(all)
        rig.player.accept(makeSession(Array(all.prefix(4))))
        let model = QueueModel()
        XCTAssertEqual(model.rows(rig.player).count, 3, "until it is read: the session's few")
        await model.reload(rig.player)
        XCTAssertEqual(model.rows(rig.player).count, QueueRules.page)
        XCTAssertEqual(model.rows(rig.player).first?.id, "e-s1")
        XCTAssertTrue(StubServer.lines.contains("GET /api/v1/session/queue?limit=100&offset=1"), "\(StubServer.lines)")
        await model.loadMore(rig.player)
        XCTAssertEqual(model.rows(rig.player).count, 200)
        await model.loadMore(rig.player)
        XCTAssertEqual(model.rows(rig.player).count, 259)
        let asked = StubServer.lines.count
        await model.loadMore(rig.player)
        XCTAssertEqual(StubServer.lines.count, asked, "the end: nothing more is asked")
        // Read again (the session changed): as many rows as were shown, so the list does not shrink.
        await model.reload(rig.player)
        XCTAssertEqual(model.rows(rig.player).count, 259)
    }

    func testRemoveShowsAtOnceAndUndoPutsItBackWhereItWas() async {
        let all = ids(8)
        serve(all)
        rig.player.accept(makeSession(Array(all.prefix(4))))
        let model = QueueModel()
        await model.reload(rig.player)
        let placed = QueueRules.sections(model.rows(rig.player), index: rig.player.queueIndex).fromContext
        let third = placed[2]
        XCTAssertEqual(third.pos, 3)
        model.remove(third, player: rig.player)
        XCTAssertFalse(model.rows(rig.player).contains { $0.id == third.id })
        XCTAssertEqual(model.removed?.entry.id, third.id)
        await eventually { StubServer.lines.contains("POST /api/v1/session/queue/remove") }

        model.undoRemove(rig.player)
        XCTAssertNil(model.removed)
        XCTAssertEqual(model.rows(rig.player).map(\.id).prefix(4), ["e-s1", "e-s2", "e-s3", "e-s4"], "back in its place at once")
        await eventually { StubServer.seen.contains { $0.path.hasSuffix("/session/queue/restore") } }
        let body = StubServer.seen.first { $0.path.hasSuffix("/session/queue/restore") }?.json
        XCTAssertEqual(body?["entryId"] as? String, "e-s3")
        XCTAssertEqual(body?["trackId"] as? String, "s3")
        XCTAssertEqual(body?["index"] as? Int, 3)
    }

    func testMoveNamesTheEntryAndItsNewPlace() async {
        let all = ids(8)
        serve(all)
        rig.player.accept(makeSession(Array(all.prefix(4))))
        let model = QueueModel()
        await model.reload(rig.player)
        let placed = QueueRules.sections(model.rows(rig.player), index: rig.player.queueIndex).fromContext
        model.move(placed[0], to: 5, player: rig.player)
        XCTAssertEqual(model.rows(rig.player).map(\.id).prefix(5), ["e-s2", "e-s3", "e-s4", "e-s5", "e-s1"])
        await eventually { StubServer.seen.contains { $0.path.hasSuffix("/session/queue/e-s1/move") } }
        let body = StubServer.seen.first { $0.path.hasSuffix("/move") }?.json
        XCTAssertEqual(body?["to"] as? Int, 5)
    }

    func testClearTakesOutOnlyWhatWasQueuedByHand() async {
        serve(["a", "b", "c"], origins: ["b": .next])
        var s = makeSession(["a", "b", "c"])
        s.upNext[0].origin = .next
        rig.player.accept(s)
        let model = QueueModel()
        model.clearQueued(rig.player)
        XCTAssertEqual(model.rows(rig.player).map(\.id), ["e-c"])
        await eventually { StubServer.seen.contains { $0.path.hasSuffix("/session/queue/remove") } }
        let body = StubServer.seen.first { $0.path.hasSuffix("/remove") }?.json
        XCTAssertEqual(body?["entryIds"] as? [String], ["e-b"])
    }
}

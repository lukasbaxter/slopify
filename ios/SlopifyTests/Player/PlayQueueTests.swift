import XCTest
@testable import Slopify

/// The phone's own queue, used only while the server is out of reach.
final class PlayQueueTests: XCTestCase {
    private var rng = SplitMix64(seed: 7)

    private func queue(_ ids: [String], at: Int = 0, shuffle: Bool = false) -> PlayQueue {
        var q = PlayQueue()
        q.start(ids.map { entry($0) }, at: at, shuffle: shuffle, using: &rng)
        return q
    }
    private func ids(_ q: PlayQueue) -> [String] { q.entries.map(\.track.id) }

    func testStartsAtTheChosenSongAndRunsToTheEnd() {
        var q = queue(["a", "b", "c"], at: 1)
        XCTAssertEqual(q.current?.track.id, "b")
        XCTAssertEqual(q.upNext(20).map(\.track.id), ["c"])
        XCTAssertTrue(q.advance())
        XCTAssertFalse(q.advance(), "the end")
        XCTAssertEqual(q.current?.track.id, "c", "it stays on the last song")
        q.back(); q.back(); q.back()
        XCTAssertEqual(q.current?.track.id, "a", "and never before the first")
    }

    func testRepeatAllStartsOverAndUpNextRunsOnFromTheTop() {
        var q = queue(["a", "b", "c"], at: 2)
        q.repeatMode = .all
        XCTAssertEqual(q.upNext(5).map(\.track.id), ["a", "b", "c"])
        XCTAssertTrue(q.advance())
        XCTAssertEqual(q.current?.track.id, "a")
    }

    func testShuffledTheChosenSongIsFirstAndEverythingIsStillThere() {
        let q = queue(["a", "b", "c", "d", "e"], at: 2, shuffle: true)
        XCTAssertEqual(q.current?.track.id, "c")
        XCTAssertEqual(q.index, 0)
        XCTAssertEqual(Set(ids(q)), ["a", "b", "c", "d", "e"])
        XCTAssertTrue(q.shuffled)
    }

    func testShuffleOnScramblesOnlyWhatIsComingAndOffPutsTheOrderBack() {
        var q = queue(["a", "b", "c", "d", "e", "f"], at: 1)
        q.add([entry("n", origin: .next)], next: true)
        q.setShuffle(true, using: &rng)
        XCTAssertEqual(Array(ids(q).prefix(3)), ["a", "b", "n"], "history, the current song and Play next stay put")
        XCTAssertEqual(Set(ids(q).suffix(4)), ["c", "d", "e", "f"])
        q.advance(); q.advance()
        let cur = q.current?.track.id
        q.setShuffle(false, using: &rng)
        XCTAssertEqual(ids(q), ["a", "b", "n", "c", "d", "e", "f"])
        XCTAssertEqual(q.current?.track.id, cur, "the song that plays keeps playing")
    }

    func testPlayNextGoesAfterEarlierPlayNextsAndAddToQueueToTheEnd() {
        var q = queue(["a", "b"])
        q.add([entry("n1", origin: .next)], next: true)
        q.add([entry("n2", origin: .next)], next: true)
        q.add([entry("q1", origin: .queue)], next: false)
        XCTAssertEqual(ids(q), ["a", "n1", "n2", "b", "q1"])
        var empty = PlayQueue()
        empty.add([entry("x", origin: .queue)], next: true)
        XCTAssertEqual(empty.current?.track.id, "x", "on an empty queue the first song added is current")
    }

    func testRemovingKeepsTheCurrentSongUnlessItIsTheOneRemoved() {
        var q = queue(["a", "b", "c", "d"], at: 2)
        XCTAssertFalse(q.remove(["e-a", "e-d"]))
        XCTAssertEqual(ids(q), ["b", "c"])
        XCTAssertEqual(q.current?.track.id, "c")
        var r = queue(["a", "b", "c"], at: 1)
        XCTAssertTrue(r.remove(["e-b"]))
        XCTAssertEqual(r.current?.track.id, "c", "the one after it is current")
        XCTAssertTrue(r.remove(["e-c"]))
        XCTAssertNil(r.current, "the last one: nothing is")
    }

    func testMovingNeverChangesWhatPlays() {
        var q = queue(["a", "b", "c", "d"], at: 1)
        q.move("e-d", to: 0)
        XCTAssertEqual(ids(q), ["d", "a", "b", "c"])
        XCTAssertEqual(q.current?.track.id, "b")
        q.move("e-b", to: 99)
        XCTAssertEqual(ids(q), ["d", "a", "c", "b"])
        XCTAssertEqual(q.current?.track.id, "b")
    }

    func testJumpKeepsHistoryAndClearDropsOnlyWhatIsComing() {
        var q = queue(["a", "b", "c", "d"])
        XCTAssertTrue(q.jump(to: "e-c"))
        XCTAssertEqual(q.index, 2)
        XCTAssertFalse(q.jump(to: "nope"))
        q.clearUpcoming()
        XCTAssertEqual(ids(q), ["a", "b", "c"])
        XCTAssertEqual(q.current?.track.id, "c")
    }
}

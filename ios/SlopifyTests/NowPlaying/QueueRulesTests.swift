import XCTest
@testable import Slopify

final class QueueRulesTests: XCTestCase {
    private func e(_ id: String, _ origin: QueueEntry.Origin = .context) -> QueueEntry {
        QueueEntry(id: id, origin: origin, track: makeTrack("t-" + id))
    }

    func testTheReadListIsShownOnceItIsThere() {
        let few = [e("b"), e("c")]
        XCTAssertEqual(QueueRules.upcoming(loaded: nil, upNext: few, currentId: "a").map(\.id), ["b", "c"], "not read yet: the session's few")
        let all = [e("b"), e("c"), e("d"), e("e")]
        XCTAssertEqual(QueueRules.upcoming(loaded: all, upNext: few, currentId: "a").map(\.id), ["b", "c", "d", "e"])
    }

    func testSomethingElseWasPutOn() {
        // The session's first entry is not in the list that was read: the list is stale.
        let stale = [e("b"), e("c"), e("d")]
        XCTAssertEqual(QueueRules.upcoming(loaded: stale, upNext: [e("x"), e("y")], currentId: "w").map(\.id), ["x", "y"])
        // Nothing is coming up any more but the list still has rows: it stands until read again.
        XCTAssertEqual(QueueRules.upcoming(loaded: stale, upNext: [], currentId: "a").map(\.id), ["b", "c", "d"])
    }

    func testTheSongMovedOnBeforeTheListWasReadAgain() {
        let read = [e("b"), e("c"), e("d")]
        XCTAssertEqual(QueueRules.upcoming(loaded: read, upNext: [e("c"), e("d")], currentId: "b").map(\.id), ["c", "d"])
        // Jumped two ahead.
        XCTAssertEqual(QueueRules.upcoming(loaded: read, upNext: [e("d")], currentId: "c").map(\.id), ["d"])
    }

    func testSectionsSplitByHandFromPicked() {
        let rows = [e("n", .next), e("q", .queue), e("c1"), e("r", .recommended), e("a", .autoplay)]
        let s = QueueRules.sections(rows, index: 4)
        XCTAssertEqual(s.queued.map(\.id), ["n", "q"])
        XCTAssertEqual(s.fromContext.map(\.id), ["c1", "r", "a"])
        // Places count on from the current song, whatever the section.
        XCTAssertEqual(s.queued.map(\.pos), [5, 6])
        XCTAssertEqual(s.fromContext.map(\.pos), [7, 8, 9])
        XCTAssertTrue(QueueRules.sections([], index: 0).isEmpty)
        XCTAssertTrue(QueueRules.isByHand(.next))
        XCTAssertFalse(QueueRules.isByHand(.unknown("later")))
    }

    func testShapeChangesWithWhatTheSessionShows() {
        let a = QueueRules.shape(index: 1, length: 9, shuffle: .off, currentId: "a", upNext: [e("b"), e("c")])
        XCTAssertEqual(a, QueueRules.shape(index: 1, length: 9, shuffle: .off, currentId: "a", upNext: [e("b"), e("c")]))
        XCTAssertNotEqual(a, QueueRules.shape(index: 1, length: 9, shuffle: .off, currentId: "a", upNext: [e("c"), e("b")]), "reordered")
        XCTAssertNotEqual(a, QueueRules.shape(index: 1, length: 9, shuffle: .off, currentId: "a", upNext: [e("b", .queue), e("c")]), "origin")
        XCTAssertNotEqual(a, QueueRules.shape(index: 2, length: 9, shuffle: .off, currentId: "b", upNext: [e("c")]), "moved on")
        XCTAssertNotEqual(a, QueueRules.shape(index: 1, length: 9, shuffle: .on, currentId: "a", upNext: [e("b"), e("c")]), "shuffled")
        XCTAssertNotEqual(a, QueueRules.shape(index: 1, length: 10, shuffle: .off, currentId: "a", upNext: [e("b"), e("c")]), "one added past the few")
    }

    func testMovedRow() {
        let rows = [e("a"), e("b"), e("c"), e("d")]
        XCTAssertEqual(QueueRules.moved(rows, id: "a", to: 2).map(\.id), ["b", "c", "a", "d"])
        XCTAssertEqual(QueueRules.moved(rows, id: "d", to: 0).map(\.id), ["d", "a", "b", "c"])
        XCTAssertEqual(QueueRules.moved(rows, id: "b", to: 99).map(\.id), ["a", "c", "d", "b"])
        XCTAssertEqual(QueueRules.moved(rows, id: "zz", to: 1).map(\.id), ["a", "b", "c", "d"])
    }

    func testPaging() {
        XCTAssertTrue(QueueRules.hasMore(loadedFrom: 3, count: 100, total: 250))
        XCTAssertFalse(QueueRules.hasMore(loadedFrom: 3, count: 100, total: 103))
        XCTAssertFalse(QueueRules.hasMore(loadedFrom: 0, count: 0, total: 0))
    }

    // MARK: Swipe left to remove

    func testRemoveSwipeBeginsOnlyLeftward() {
        func begins(_ t: CGPoint, v: CGPoint = .zero, held: TimeInterval = 0.1, enabled: Bool = true) -> Bool {
            QueueSwipeRemove.shouldBegin(translation: t, velocity: v, heldFor: held, enabled: enabled)
        }
        XCTAssertTrue(begins(CGPoint(x: -12, y: 3)))
        XCTAssertFalse(begins(CGPoint(x: 12, y: 3)), "rightward")
        XCTAssertFalse(begins(CGPoint(x: -8, y: 12)), "more down than left: the list scrolls")
        XCTAssertTrue(begins(.zero, v: CGPoint(x: -300, y: 40)), "no movement yet: velocity decides")
        XCTAssertFalse(begins(CGPoint(x: -12, y: 0), held: 0.5), "the long-press menu has it")
        XCTAssertFalse(begins(CGPoint(x: -12, y: 0), enabled: false), "a row is being reordered")
    }

    func testRemoveSwipeStepsAsideAtOnce() {
        XCTAssertTrue(QueueSwipeRemove.shouldFailEarly(CGPoint(x: 0, y: 8)), "vertical: scroll or swipe down")
        XCTAssertTrue(QueueSwipeRemove.shouldFailEarly(CGPoint(x: 7, y: 0)), "rightward")
        XCTAssertFalse(QueueSwipeRemove.shouldFailEarly(CGPoint(x: -9, y: 4)))
        XCTAssertFalse(QueueSwipeRemove.shouldFailEarly(CGPoint(x: -2, y: 3)), "still deciding")
    }
}

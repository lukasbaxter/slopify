import XCTest
@testable import Slopify

/// The stand-in for the server's session while it is out of reach.
@MainActor
final class OfflineSessionTests: XCTestCase {
    private var clock: Double = 1_000_000
    private var plays: [(id: String, at: Double)] = []
    private var off: OfflineSession!

    override func setUp() async throws {
        clock = 1_000_000
        plays = []
        off = OfflineSession(device: thisPhone, now: { [unowned self] in self.clock }, rng: SplitMix64(seed: 3)) { [unowned self] id, at in
            self.plays.append((id, at))
        }
    }

    private func report(_ s: Session, _ entry: String?, at ms: Int = 0, playing: Bool = true) -> Session? {
        off.report(.init(entryId: entry, positionMs: ms, playing: playing, controlSeq: s.controlSeq))
    }

    func testLooksLikeAServerSessionWithThisPhoneAsTheOutput() {
        let s = off.play(tracks("a", "b", "c"), startAt: 1, context: PlayContext(kind: .album, id: "al1", name: "Album"), shuffle: false)
        XCTAssertEqual(s.current?.track.id, "b")
        XCTAssertEqual(s.upNext.map(\.track.id), ["c"])
        XCTAssertEqual(s.device?.id, thisPhone.id)
        XCTAssertEqual(s.device?.online, true)
        XCTAssertTrue(s.playing)
        XCTAssertEqual(s.length, 3)
        XCTAssertEqual(s.index, 1)
        XCTAssertEqual(s.context?.name, "Album")
        XCTAssertEqual(Set([s.current!.id] + s.upNext.map(\.id)).count, 2, "every entry has its own id")
    }

    func testEverySteeringIntentIsACommandAndTheRestAreNot() {
        var s = off.play(tracks("a", "b", "c"), startAt: 0, context: nil, shuffle: false)
        let seq = s.controlSeq, rev = s.rev
        s = off.setRepeat(.all)
        XCTAssertEqual(s.controlSeq, seq, "repeat does not move the playback")
        XCTAssertGreaterThan(s.rev, rev)
        s = off.add(tracks("x"), next: true).session
        XCTAssertEqual(s.controlSeq, seq)
        XCTAssertEqual(s.upNext.first?.track.id, "x")
        XCTAssertEqual(s.upNext.first?.origin, .next)
        s = off.pause(at: 5000)
        XCTAssertEqual(s.controlSeq, seq + 1)
        XCTAssertFalse(s.playing)
        XCTAssertEqual(s.positionMs, 5000)
        s = off.resume(at: 5000)
        s = off.seek(to: 999_999)
        XCTAssertEqual(s.positionMs, 1000, "never past the end of the song")
        s = off.next()
        XCTAssertEqual(s.current?.track.id, "x")
        XCTAssertEqual(s.controlSeq, seq + 4)
    }

    func testPreviousRestartsTheSongUnlessItHasOnlyJustBegun() {
        _ = off.play(tracks("a", "b"), startAt: 1, context: nil, shuffle: false)
        var s = off.previous(at: 20_000)
        XCTAssertEqual(s.current?.track.id, "b")
        XCTAssertEqual(s.positionMs, 0)
        s = off.previous(at: 1200)
        XCTAssertEqual(s.current?.track.id, "a")
    }

    func testNextPastTheEndStopsAndAnEmptyQueueDoesNotStartWhenSomethingIsAdded() {
        _ = off.play(tracks("a"), startAt: 0, context: nil, shuffle: false)
        let s = off.next()
        XCTAssertFalse(s.playing)
        XCTAssertEqual(s.current?.track.id, "a")

        let fresh = OfflineSession(device: thisPhone, recordPlay: { _, _ in })
        let added = fresh.add(tracks("x", "y"), next: false)
        XCTAssertEqual(added.session.current?.track.id, "x")
        XCTAssertFalse(added.session.playing)
        XCTAssertEqual(added.entryIds.count, 2)
    }

    func testTheOutputsReportsAreTheTruthAboutWhatAndWhere() {
        let s = off.play(tracks("a", "b", "c"), startAt: 0, context: nil, shuffle: false)
        XCTAssertNil(report(s, s.current!.id, at: 4000), "the same song, a little further: nothing to redraw")
        XCTAssertEqual(off.session.positionMs, 4000)
        // The output moved on by itself.
        let moved = report(s, s.upNext[0].id)
        XCTAssertEqual(moved?.current?.track.id, "b")
        XCTAssertEqual(moved?.controlSeq, s.controlSeq, "not a command: the output is already there")
        // It ran out.
        let ended = report(s, nil, playing: false)
        XCTAssertEqual(ended?.playing, false)
        // A report from before the last command is ignored.
        let later = off.pause(at: 0)
        XCTAssertNil(off.report(.init(entryId: s.upNext[1].id, positionMs: 0, playing: true, controlSeq: later.controlSeq - 1)))
        XCTAssertEqual(off.session.current?.track.id, "b")
    }

    func testAPlayCountsAfterEightSecondsOfSoundNotOfPause() {
        let s = off.play(tracks("a", "b"), startAt: 0, context: nil, shuffle: false)
        let a = s.current!.id, b = s.upNext[0].id
        _ = report(s, a, at: 0)
        clock += 5000
        _ = report(s, a, at: 5000, playing: false)   // paused after 5 s
        clock += 60_000
        _ = report(s, a, at: 5000, playing: true)    // a minute of silence does not count
        XCTAssertTrue(plays.isEmpty)
        clock += 4000
        _ = report(s, a, at: 9000)
        XCTAssertEqual(plays.map(\.id), ["a"])
        XCTAssertEqual(plays.first?.at, 1_000_000, "when it started")
        clock += 5000
        _ = report(s, a, at: 14_000)
        XCTAssertEqual(plays.count, 1, "once per listen")
        // A song skipped after three seconds is not a play.
        _ = report(s, b, at: 0)
        clock += 3000
        off.close()
        XCTAssertEqual(plays.count, 1)
    }

    func testWhatWasHeardSoFarCountsWhenTheQueueIsLeft() {
        let s = off.play(tracks("a"), startAt: 0, context: nil, shuffle: false)
        _ = report(s, s.current!.id)
        clock += 9000
        off.close()
        XCTAssertEqual(plays.map(\.id), ["a"])
    }

    func testSleepAfterThisSongStopsOnTheNextOneAndATimedOneStopsWhenDue() {
        var s = off.play(tracks("a", "b"), startAt: 0, context: nil, shuffle: false)
        s = off.setSleep(.afterCurrent)
        let stopped = report(s, s.upNext[0].id)
        XCTAssertEqual(stopped?.playing, false)
        XCTAssertEqual(stopped?.current?.track.id, "b")
        XCTAssertNil(stopped?.sleep)
        XCTAssertGreaterThan(stopped?.controlSeq ?? 0, s.controlSeq, "the output is told to stop")

        s = off.resume(at: 0)
        s = off.setSleep(.at(clock + 10_000))
        XCTAssertNil(report(s, s.current!.id, at: 1000))
        clock += 11_000
        let timed = report(s, s.current!.id, at: 12_000)
        XCTAssertEqual(timed?.playing, false)
        XCTAssertNil(timed?.sleep)
    }

    func testHandsBackEverySongInPlayOrderWithWhereItIs() {
        _ = off.play(tracks("a", "b", "c"), startAt: 1, context: nil, shuffle: false)
        _ = off.add(tracks("x"), next: true)
        XCTAssertEqual(off.handBack?.trackIds, ["a", "b", "x", "c"])
        XCTAssertEqual(off.handBack?.index, 1)
        XCTAssertNil(OfflineSession(device: thisPhone, recordPlay: { _, _ in }).handBack)
    }

    func testRemoveMoveAndPlayNow() {
        var s = off.play(tracks("a", "b", "c", "d"), startAt: 0, context: nil, shuffle: false)
        let (a, b, c, d) = (s.current!.id, s.upNext[0].id, s.upNext[1].id, s.upNext[2].id)
        s = off.move(d, to: .int(1))
        XCTAssertEqual(s.upNext.map(\.id), [d, b, c])
        s = off.move(c, to: .next)
        XCTAssertEqual(s.upNext.map(\.id), [c, d, b])
        let seq = s.controlSeq
        s = off.remove([d])
        XCTAssertEqual(s.upNext.map(\.id), [c, b])
        XCTAssertEqual(s.controlSeq, seq, "the current song was not touched")
        s = off.remove([a])
        XCTAssertEqual(s.current?.id, c)
        XCTAssertEqual(s.controlSeq, seq + 1, "it was: the output moves on")
        s = off.playEntry(b)
        XCTAssertEqual(s.current?.id, b)
        XCTAssertTrue(s.playing)
        s = off.clear()
        XCTAssertTrue(s.upNext.isEmpty)
    }
}

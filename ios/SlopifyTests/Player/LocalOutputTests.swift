import XCTest
@testable import Slopify

/// The output on a fake engine: what it loads, when it moves on, what it reports.
@MainActor
final class LocalOutputTests: XCTestCase {
    private var engine: FakeEngine!
    private var audio: FakeAudioSession!
    private var source: FakeSource!
    private var output: LocalOutput!
    private var reports: [SessionClientMessage.State] = []

    override func setUp() async throws {
        let engine = FakeEngine()
        self.engine = engine
        audio = FakeAudioSession()
        source = FakeSource()
        reports = []
        output = LocalOutput(makeEngine: { engine }, audioSession: audio, source: source,
                             prefs: Prefs(defaults: UserDefaults(suiteName: "out-\(UUID().uuidString)")!, tablet: false))
        output.headStartMs = 0
        output.report = { [weak self] in self?.reports.append($0) }
    }

    override func tearDown() async throws { output.reset() }

    /// The session the server sends after this phone asked for something (or someone steered it).
    private func follow(_ s: Session, position: Double? = nil) {
        output.follow(s, isOutput: s.device?.id == thisPhone.id, position: position ?? Double(s.positionMs))
    }

    /// A session of this phone's own asking: the first one counts as a command.
    private func start(_ s: Session = makeSession(), position: Double? = nil) {
        output.beginIntent()
        follow(s, position: position)
        output.endIntent()
    }

    func testPlaysTheCurrentSongFromWhereTheSessionSays() {
        start(makeSession(positionMs: 61_000))
        XCTAssertEqual(engine.loads.count, 1)
        XCTAssertEqual(engine.loads[0].item.id, "e-a")
        XCTAssertEqual(engine.loads[0].item.url.lastPathComponent, "a")
        XCTAssertEqual(engine.loads[0].at, 61)
        XCTAssertTrue(engine.loads[0].play)
        XCTAssertTrue(audio.active)
        XCTAssertEqual(output.loaded?.id, "e-a")
        XCTAssertTrue(output.wantPlaying)
        XCTAssertTrue(output.buffering, "no sound yet")
        engine.heard()
        XCTAssertFalse(output.buffering)
        XCTAssertEqual(reports.last, .init(entryId: "e-a", positionMs: 61_000, playing: true, controlSeq: 1))
    }

    func testOpeningTheAppDoesNotStartTheMusicTheSessionStillClaims() {
        // The app was closed mid-song; the server has not noticed yet.
        follow(makeSession(playing: true, positionMs: 30_000))
        XCTAssertTrue(engine.loads.isEmpty)
        XCTAssertNil(output.loaded)
        XCTAssertEqual(reports, [.init(entryId: "e-a", positionMs: 30_000, playing: false, controlSeq: 1)], "it says it is not playing")
        // A command after that is obeyed.
        follow(makeSession(rev: 2, seq: 2, playing: true, positionMs: 30_000))
        XCTAssertEqual(engine.loads.count, 1)
    }

    func testAPausedSessionLoadsNothingUntilItIsPlayed() {
        start(makeSession(playing: false, positionMs: 12_000))
        XCTAssertTrue(engine.loads.isEmpty)
        follow(makeSession(rev: 2, seq: 2, playing: true, positionMs: 12_000))
        XCTAssertEqual(engine.loads.count, 1)
        XCTAssertEqual(engine.loads[0].at, 12)
    }

    func testPreloadsTheNextSongOnceTheCurrentOneSounds() async {
        start()
        XCTAssertNil(engine.next?.item, "not before the current one has a head start")
        engine.heard()
        await eventually { self.engine.next?.item?.id == "e-b" }
        XCTAssertEqual(engine.next?.transition, .gapless)
    }

    func testMovesOnByItselfAtTheEndAndReports() {
        start()
        engine.heard()
        reports = []
        engine.end()
        XCTAssertEqual(engine.loads.last?.item.id, "e-b")
        XCTAssertEqual(engine.loads.last?.at, 0)
        XCTAssertEqual(output.loaded?.id, "e-b")
        XCTAssertEqual(reports.last, .init(entryId: "e-b", positionMs: 0, playing: true, controlSeq: 1))
        // The session catches up (no command): nothing is loaded again.
        follow(makeSession(["b", "c", "d"], rev: 2, seq: 1))
        XCTAssertEqual(engine.loads.count, 2)
        // And it knows the songs after that from the new session.
        engine.end(); engine.end()
        XCTAssertEqual(output.loaded?.id, "e-d")
    }

    func testKeepsGoingThroughWhatItWasGivenWhileTheServerSaysNothing() {
        start()
        engine.end()
        engine.end()
        XCTAssertEqual(output.loaded?.id, "e-c", "two songs on with no new session")
        engine.end()
        XCTAssertNil(output.loaded, "the queue ran out")
        XCTAssertEqual(reports.last, .init(entryId: nil, positionMs: 0, playing: false, controlSeq: 1))
        XCTAssertFalse(audio.active)
    }

    func testAGaplessHandoverIsFollowedAndReported() async {
        start()
        engine.heard()
        await eventually { self.engine.next?.item != nil }
        reports = []
        engine.advance()
        XCTAssertEqual(output.loaded?.id, "e-b")
        XCTAssertEqual(engine.loads.count, 1, "the engine did it; nothing was loaded")
        XCTAssertEqual(reports.last?.entryId, "e-b")
        XCTAssertFalse(output.buffering)
        await eventually { self.engine.next?.item?.id == "e-c" }
    }

    func testRepeatOnePlaysTheSameSongAgain() async {
        start(makeSession(repeat: .one))
        engine.heard()
        await eventually { self.engine.next?.item?.id == "e-a" }
        XCTAssertEqual(engine.next?.transition, .gapless)
        engine.advance()
        XCTAssertEqual(output.loaded?.id, "e-a")
        // Without a preloaded copy it is started again.
        engine.next = nil
        engine.end()
        XCTAssertEqual(engine.loads.last?.item.id, "e-a")
        XCTAssertEqual(engine.loads.last?.at, 0)
    }

    func testSleepAfterThisSongStopsAtTheEndOnTheNextSong() async {
        start(makeSession(sleep: .afterCurrent))
        engine.heard()
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertNil(engine.next?.item, "nothing is queued behind the last song of the night")
        engine.end()
        XCTAssertNil(output.loaded)
        XCTAssertEqual(reports.last, .init(entryId: "e-b", positionMs: 0, playing: false, controlSeq: 1))
    }

    func testACommandMovesTheSoundButTheSessionsOwnEchoDoesNot() {
        start()
        engine.heard()
        engine.currentTime = 20
        // The session repeats what this phone reported (no command): left alone, even when it is a little off.
        follow(makeSession(rev: 2, seq: 1, positionMs: 5_000))
        XCTAssertTrue(engine.seeks.isEmpty)
        // A seek from another device.
        follow(makeSession(rev: 3, seq: 2, positionMs: 90_000))
        XCTAssertEqual(engine.seeks, [90])
        // A command within a second and a half of where it is: no audible jump.
        engine.currentTime = 91
        follow(makeSession(rev: 4, seq: 3, positionMs: 90_200))
        XCTAssertEqual(engine.seeks, [90])
        // Pause, then play, from another device.
        follow(makeSession(rev: 5, seq: 4, playing: false, positionMs: 91_000))
        XCTAssertFalse(engine.playing)
        XCTAssertFalse(output.wantPlaying)
        follow(makeSession(rev: 6, seq: 5, playing: true, positionMs: 91_000))
        XCTAssertTrue(engine.playing)
        // Next from another device.
        follow(makeSession(["c", "d"], rev: 7, seq: 6))
        XCTAssertEqual(engine.loads.last?.item.id, "e-c")
    }

    func testTransferAwayStopsAtOnceAndTransferBackPicksUpAtTheReportedPosition() {
        start()
        engine.heard()
        follow(makeSession(rev: 2, seq: 2, positionMs: 45_000, on: thatBrowser))
        XCTAssertNil(output.loaded)
        XCTAssertEqual(engine.unloads, 1)
        XCTAssertFalse(audio.active)
        XCTAssertFalse(output.here)
        reports = []
        engine.heard()
        XCTAssertTrue(reports.isEmpty, "a mirror reports nothing")
        // Back to this phone, a minute further on.
        follow(makeSession(rev: 3, seq: 3, positionMs: 105_000))
        XCTAssertEqual(engine.loads.last?.item.id, "e-a")
        XCTAssertEqual(engine.loads.last?.at, 105)
        XCTAssertTrue(engine.loads.last?.play == true)
    }

    func testAnotherDevicesSessionLoadsNothing() {
        follow(makeSession(on: thatBrowser))
        follow(makeSession(rev: 2, seq: 2, on: thatBrowser))
        XCTAssertTrue(engine.loads.isEmpty)
        XCTAssertTrue(reports.isEmpty)
    }

    func testOwnControlsActAtOnceAndReportsWaitForTheIntentsAnswer() {
        start()
        engine.heard()
        reports = []
        engine.currentTime = 33
        // Pause pressed here: the sound stops now, the intent is on its way.
        output.beginIntent()
        output.pause()
        XCTAssertFalse(engine.playing)
        XCTAssertTrue(reports.isEmpty, "held: a report must not overtake the intent")
        follow(makeSession(rev: 2, seq: 2, playing: false, positionMs: 33_100))
        output.endIntent()
        XCTAssertEqual(reports, [.init(entryId: "e-a", positionMs: 33_000, playing: false, controlSeq: 2)], "then it says where it really is")
        XCTAssertTrue(engine.seeks.isEmpty)

        // Next pressed here: the next song starts now; the answer names the same entry, so nothing reloads.
        reports = []
        output.beginIntent()
        output.skip(to: entry("b"))
        XCTAssertEqual(engine.loads.last?.item.id, "e-b")
        follow(makeSession(["b", "c"], rev: 3, seq: 3))
        output.endIntent()
        XCTAssertEqual(engine.loads.count, 2)
        XCTAssertEqual(reports.last?.entryId, "e-b")
        XCTAssertEqual(reports.last?.controlSeq, 3)
    }

    func testAnIntentThatNeverArrivesLeavesTheSoundAsItIsAndSaysSoLater() {
        start()
        engine.heard()
        reports = []
        output.beginIntent()
        output.skip(to: entry("b"))
        output.endIntent()   // the request failed
        XCTAssertEqual(output.loaded?.id, "e-b")
        XCTAssertEqual(reports.last, .init(entryId: "e-b", positionMs: 0, playing: true, controlSeq: 1))
    }

    func testResumeLoadsTheSongWhenNothingIsLoadedYet() {
        start(makeSession(playing: false, positionMs: 70_000))
        output.resume(entry("a"), at: 70_000)
        XCTAssertEqual(engine.loads.count, 1)
        XCTAssertEqual(engine.loads[0].at, 70)
        engine.heard()
        output.pause()
        output.resume(entry("a"), at: 70_000)
        XCTAssertEqual(engine.loads.count, 1, "loaded already: it just plays")
        XCTAssertTrue(engine.playing)
    }

    func testAnInterruptionPausesAndResumesOnlyWhenTheSystemSaysSo() {
        start()
        engine.heard()
        reports = []
        audio.onInterruptionBegan?()
        XCTAssertFalse(engine.playing)
        XCTAssertEqual(reports.last?.playing, false)
        audio.onInterruptionEnded?(false)
        XCTAssertFalse(engine.playing, "a call that ended without the hint")
        audio.onInterruptionBegan?()
        audio.onInterruptionEnded?(true)
        XCTAssertFalse(engine.playing, "it was not playing when that one began")
        output.resume(entry("a"), at: 0)
        audio.onInterruptionBegan?()
        audio.onInterruptionEnded?(true)
        XCTAssertTrue(engine.playing)
        XCTAssertEqual(reports.last?.playing, true)
    }

    func testUnpluggingHeadphonesPauses() {
        start()
        engine.heard()
        audio.onRouteLost?()
        XCTAssertFalse(engine.playing)
        XCTAssertEqual(reports.last?.playing, false)
    }

    func testAStreamWaitsForATicketAndFailsWhenTheServerIsOutOfReach() async {
        source.ready = false
        start()
        XCTAssertTrue(engine.loads.isEmpty)
        await eventually { self.engine.loads.count == 1 }
        XCTAssertEqual(source.prepared, 1)

        source.ready = false
        source.reachable = false
        follow(makeSession(["x"], rev: 2, seq: 2))
        await eventually { self.output.failure != nil }
        XCTAssertFalse(output.wantPlaying)
    }

    func testARetryIsBuiltFromTheAddressInUseNow() {
        start()
        let old = AudioItem(id: "e-a", url: URL(string: "http://old.test/a")!)
        XCTAssertEqual(output.audioItemForRetry(old).url.lastPathComponent, "a")
        XCTAssertEqual(output.audioItemForRetry(old).url.scheme, "file")
        XCTAssertEqual(output.audioItemForRetry(AudioItem(id: "e-b", url: old.url)).url.lastPathComponent, "b", "the preloaded one too")
        XCTAssertEqual(output.audioItemForRetry(AudioItem(id: "gone", url: old.url)), AudioItem(id: "gone", url: old.url))
    }

    func testTheSleepTimerSetToATimeStopsThisPhoneByItself() async {
        start(makeSession(sleep: .at(SocketClock.localNow() + 200)))
        engine.heard()
        await eventually { !self.engine.playing }
        XCTAssertEqual(reports.last?.playing, false)
    }

    func testAfterAHandBackTheSameSoundBelongsToTheServersEntry() {
        output.beginIntent()
        output.follow(makeSession(), isOutput: true, position: 0)
        output.endIntent()
        engine.heard()
        engine.currentTime = 50
        var served = makeSession(rev: 9, seq: 4)
        served.current?.id = "srv-1"
        output.beginIntent()
        output.rebind(to: served)
        follow(served)
        output.endIntent()
        output.reportNow()
        XCTAssertEqual(engine.loads.count, 1, "no reload, no gap")
        XCTAssertEqual(reports.last, .init(entryId: "srv-1", positionMs: 50_000, playing: true, controlSeq: 4))
        engine.end()
        XCTAssertEqual(output.loaded?.id, "e-b", "and it moves on through the server's queue")
    }
}

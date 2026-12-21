import XCTest
@testable import Slopify

/// The player on a fake socket, a fake engine and a stub server.
@MainActor
final class PlayerTests: XCTestCase {
    private var rig: PlayerRig!
    private var player: Player { rig.player }
    private var engine: FakeEngine { rig.engine }
    /// What the stub server answers with. Read on the network's thread, so behind a lock.
    private final class Script: @unchecked Sendable {
        private let lock = NSLock()
        private var _answers: [String: Session] = [:]
        private var _failing: Set<String> = []
        private var _unreachable = false
        var answers: [String: Session] { get { lock.withLock { _answers } } set { lock.withLock { _answers = newValue } } }
        var failing: Set<String> { get { lock.withLock { _failing } } set { lock.withLock { _failing = newValue } } }
        var unreachable: Bool { get { lock.withLock { _unreachable } } set { lock.withLock { _unreachable = newValue } } }
    }
    private let script = Script()
    /// An intent's answer, by path ("/session/next").
    private var answers: [String: Session] { get { script.answers } set { script.answers = newValue } }
    private var failing: Set<String> { get { script.failing } set { script.failing = newValue } }
    private var unreachable: Bool { get { script.unreachable } set { script.unreachable = newValue } }

    override func setUp() async throws {
        StubServer.reset()
        answers = [:]; failing = []; unreachable = false
        rig = PlayerRig()
        let script = script
        StubServer.answer = { seen in
            let path = String(seen.path.dropFirst("/api/v1".count))
            if script.unreachable { return .failure(.notConnectedToInternet) }
            if script.failing.contains(path) { return .error(500, "internal", "it broke") }
            if path == "/stream/warm" { return .json(#"{"ok":true}"#) }
            guard let s = script.answers[path] else { return .error(404, "not_found") }
            if path == "/session/queue", seen.method == "POST" { return .json(#"{"session":\#(json(s)),"entryIds":["new-1"]}"#) }
            return .json(json(s))
        }
    }

    override func tearDown() async throws {
        rig.link.disconnect()
        rig.player.reset()
    }

    private func sent(_ path: String) -> [StubServer.Seen] { StubServer.seen.filter { $0.path == "/api/v1" + path } }

    /// This phone plays a, with b and c up next.
    private func playingHere() async {
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        answers["/session/play"] = makeSession(rev: 2, seq: 2)
        await player.play(.album(id: "al1"), tracks: tracks("a", "b", "c"), startAt: 0).value
        engine.heard()
    }

    // MARK: - Mirror

    func testMirrorsTheSessionOfAnotherDevice() async {
        let ctx = PlayContext(kind: .playlist, id: "p1", name: "Mix")
        await rig.connect(makeSession(rev: 5, positionMs: 30_000, on: thatBrowser, repeat: .all, shuffle: .on, context: ctx), test: self)
        XCTAssertEqual(player.current?.id, "a")
        XCTAssertEqual(player.currentEntry?.id, "e-a")
        XCTAssertEqual(player.upNext.map(\.track.id), ["b", "c"])
        XCTAssertTrue(player.isPlaying)
        XCTAssertFalse(player.isLoading)
        XCTAssertEqual(player.repeatMode, .all)
        XCTAssertEqual(player.shuffle, .on)
        XCTAssertEqual(player.output?.name, "Browser")
        XCTAssertTrue(player.isRemote)
        XCTAssertFalse(player.isOutputHere)
        XCTAssertEqual(player.duration, 200)
        XCTAssertEqual(player.queueLength, 3)
        XCTAssertEqual(player.queueIndex, 0)
        XCTAssertTrue(player.isCurrent(makeTrack("a")))
        XCTAssertFalse(player.isCurrent(trackId: "b"))
        XCTAssertTrue(player.isPlaying(from: .playlist, id: "p1"))
        XCTAssertFalse(player.isPlaying(from: .album, id: "p1"))
        XCTAssertTrue(engine.loads.isEmpty, "silent")
        XCTAssertNil(player.deliveredProfile)
        // The position runs on by the clock, with no message from the server.
        let before = player.positionNow()
        XCTAssertEqual(before, 30, accuracy: 1)
        try? await Task.sleep(for: .milliseconds(700))
        XCTAssertGreaterThan(player.positionNow(), before + 0.5)
        XCTAssertGreaterThan(player.position, before + 0.3, "the published one ticks along")
    }

    func testAnOlderSessionIsIgnoredAndAFreshConnectionsIsAlwaysTaken() async {
        await rig.connect(makeSession(rev: 5, on: thatBrowser), test: self)
        player.accept(makeSession(["x"], rev: 4, on: thatBrowser))
        XCTAssertEqual(player.current?.id, "a")
        player.accept(makeSession(["x"], rev: 6, on: thatBrowser))
        XCTAssertEqual(player.current?.id, "x")
        // The server started over: its numbers are low again.
        rig.socket.emit(.closed(code: nil))
        await eventually(4) { self.rig.sockets.all.count == 2 }
        rig.socket.emit(.open)
        rig.socket.emit(.session(makeSession(["y"], rev: 1, on: thatBrowser)))
        await eventually { self.player.current?.id == "y" }
    }

    func testAPausedSessionShowsPausedAndAnEmptyOneNothing() async {
        await rig.connect(makeSession(playing: false, positionMs: 12_000, on: thatBrowser, online: false), test: self)
        XCTAssertFalse(player.isPlaying)
        XCTAssertEqual(player.position, 12, accuracy: 0.01)
        XCTAssertFalse(player.isRemote, "the device that played is gone: the controls are this phone's")
        player.accept(makeSession([], rev: 9, playing: false, on: nil))
        XCTAssertNil(player.current)
        XCTAssertEqual(player.queueIndex, -1)
    }

    // MARK: - Intents

    func testPlayShowsTheSongAtOnceAndThenTheServersAnswer() async throws {
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        answers["/session/play"] = makeSession(["b", "c"], rev: 2, seq: 2, context: PlayContext(kind: .album, id: "al1", name: "Album"))
        let task = player.play(.album(id: "al1"), tracks: tracks("a", "b", "c"), startAt: 1)
        // Before the server has said anything:
        XCTAssertEqual(player.current?.id, "b")
        XCTAssertEqual(player.upNext.map(\.track.id), ["c"])
        XCTAssertTrue(player.isPlaying)
        XCTAssertTrue(player.isLoading)
        XCTAssertTrue(player.isContext(.album, id: "al1"))
        XCTAssertTrue(player.isOutputHere)
        await task.value
        let body = try XCTUnwrap(sent("/session/play").first?.json)
        XCTAssertEqual((body["source"] as? [String: Any])?["kind"] as? String, "album")
        XCTAssertEqual((body["source"] as? [String: Any])?["id"] as? String, "al1")
        XCTAssertEqual(body["startTrackId"] as? String, "b")
        XCTAssertEqual(body["startIndex"] as? Int, 1)
        XCTAssertNil(body["deviceId"], "the server picks the asking device")
        XCTAssertEqual(sent("/session/play").first?.headers["x-device-id"], "me")
        XCTAssertEqual(player.currentEntry?.id, "e-b", "the server's entry replaced the guess")
        XCTAssertEqual(player.context?.name, "Album")
        XCTAssertEqual(engine.loads.map(\.item.id), ["e-b"])
        XCTAssertEqual(player.deliveredProfile, .file)
        engine.heard()
        XCTAssertFalse(player.isLoading)
    }

    func testAListThatIsNotTheServersGoesAsItsSongs() async throws {
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        answers["/session/play"] = makeSession(rev: 2, seq: 2)
        await player.play(tracks: tracks("a", "b", "c"), startAt: 0, name: "Search", shuffle: true).value
        let body = try XCTUnwrap(sent("/session/play").first?.json)
        XCTAssertEqual((body["source"] as? [String: Any])?["ids"] as? [String], ["a", "b", "c"])
        XCTAssertEqual((body["source"] as? [String: Any])?["name"] as? String, "Search")
        XCTAssertEqual(body["shuffle"] as? Bool, true)
    }

    func testPlayWaitsForTheLiveConnectionSoTheServerSeesThisPhone() async {
        answers["/session/play"] = makeSession(rev: 2, seq: 2)
        rig.link.connect(base: rig.api.baseURL, token: "tok")
        let task = player.play(.album(id: "al1"), tracks: tracks("a", "b", "c"))
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(sent("/session/play").isEmpty, "not before the hello is answered")
        rig.socket.emit(.open)
        rig.socket.emit(.session(makeSession([], playing: false, on: nil)))
        await task.value
        XCTAssertEqual(sent("/session/play").count, 1)
    }

    func testPauseAndResumeHereActOnTheSoundAtOnce() async {
        await playingHere()
        engine.currentTime = 42
        answers["/session/pause"] = makeSession(rev: 3, seq: 3, playing: false, positionMs: 42_000)
        let pausing = player.pause()
        XCTAssertFalse(engine.playing, "no round trip first")
        XCTAssertFalse(player.isPlaying)
        await pausing.value
        XCTAssertFalse(player.isPlaying)
        XCTAssertEqual(player.position, 42, accuracy: 0.01)
        XCTAssertTrue(engine.seeks.isEmpty, "the answer did not move the sound")

        answers["/session/resume"] = makeSession(rev: 4, seq: 4, playing: true, positionMs: 42_000)
        let resuming = player.togglePlay()
        XCTAssertTrue(engine.playing)
        XCTAssertTrue(player.isPlaying)
        await resuming.value
        XCTAssertEqual(engine.loads.count, 1, "the same sound throughout")
        XCTAssertEqual(rig.socket.reports.last, .init(entryId: "e-a", positionMs: 42_000, playing: true, controlSeq: 4))
    }

    func testSeekAndNextHere() async throws {
        await playingHere()
        answers["/session/seek"] = makeSession(rev: 3, seq: 3, positionMs: 90_000)
        let seeking = player.seek(to: 90)
        XCTAssertEqual(engine.seeks, [90])
        XCTAssertEqual(player.position, 90, accuracy: 0.01)
        await seeking.value
        XCTAssertEqual(sent("/session/seek").first?.json?["positionMs"] as? Int, 90_000)
        XCTAssertEqual(engine.seeks, [90])

        answers["/session/next"] = makeSession(["b", "c"], rev: 4, seq: 4)
        let skipping = player.next()
        XCTAssertEqual(engine.loads.last?.item.id, "e-b", "the next song starts before the server answers")
        XCTAssertEqual(player.current?.id, "b")
        XCTAssertEqual(player.upNext.map(\.track.id), ["c"])
        XCTAssertEqual(player.queueIndex, 1)
        await skipping.value
        XCTAssertEqual(engine.loads.count, 2, "and is not loaded again for the answer")
        XCTAssertEqual(player.current?.id, "b")
    }

    func testPreviousRestartsLateInTheSongAndAsksTheServerEarlyInIt() async {
        await playingHere()
        engine.currentTime = 50
        answers["/session/previous"] = makeSession(rev: 3, seq: 3)
        await player.previous().value
        XCTAssertEqual(engine.seeks, [0])
        engine.currentTime = 1
        answers["/session/previous"] = makeSession(["z", "a", "b"], rev: 4, seq: 4)
        await player.previous().value
        XCTAssertEqual(engine.loads.last?.item.id, "e-z", "the song before: the server knows which")
    }

    func testARefusedIntentPutsTheGuessBackAndSaysWhy() async {
        await rig.connect(makeSession(on: thatBrowser), test: self)
        failing = ["/session/next"]
        let task = player.next()
        XCTAssertEqual(player.current?.id, "b", "the guess")
        await task.value
        XCTAssertEqual(player.current?.id, "a")
        XCTAssertEqual(player.error, "it broke")
        player.clearError()
        XCTAssertNil(player.error)
    }

    func testAGuessOutlastsOlderSessionsUntilTheLastIntentIsAnswered() async {
        await rig.connect(makeSession(on: thatBrowser), test: self)
        answers["/session/repeat"] = makeSession(rev: 3, on: thatBrowser, repeat: .all)
        let task = player.setRepeat(.all)
        // A session from before the intent arrives meanwhile (someone else's position report).
        player.accept(makeSession(rev: 2, positionMs: 5000, on: thatBrowser))
        XCTAssertEqual(player.repeatMode, .all, "the button does not flick back")
        await task.value
        XCTAssertEqual(player.repeatMode, .all)
        XCTAssertEqual(sent("/session/repeat").first?.json?["repeat"] as? String, "all")
    }

    func testShuffleSleepAndTheQueueIntents() async throws {
        await rig.connect(makeSession(["a", "b", "c", "d"], on: thatBrowser), test: self)
        answers["/session/shuffle"] = makeSession(rev: 2, on: thatBrowser, shuffle: .smart)
        await player.setShuffle(.smart).value
        XCTAssertEqual(player.shuffle, .smart)
        XCTAssertEqual(sent("/session/shuffle").first?.json?["shuffle"] as? String, "smart")

        answers["/session/sleep"] = makeSession(rev: 3, on: thatBrowser, sleep: .afterCurrent)
        await player.setSleepTimer(.afterCurrent).value
        XCTAssertEqual(player.sleep, .afterCurrent)

        answers["/session/queue"] = makeSession(["a", "x", "b", "c", "d"], rev: 4, on: thatBrowser)
        let ids = await player.addToQueue(tracks("x"), next: true).value
        XCTAssertEqual(ids, ["new-1"])
        XCTAssertEqual(player.upNext.first?.track.id, "x")
        let add = try XCTUnwrap(sent("/session/queue").first?.json)
        XCTAssertEqual(add["trackIds"] as? [String], ["x"])
        XCTAssertEqual(add["where"] as? String, "next")

        answers["/session/queue/remove"] = makeSession(["a", "b", "c", "d"], rev: 5, on: thatBrowser)
        let removing = player.removeFromQueue(["e-x"])
        XCTAssertEqual(player.upNext.map(\.track.id), ["b", "c", "d"], "gone at once")
        await removing.value
        XCTAssertEqual(sent("/session/queue/remove").first?.json?["entryIds"] as? [String], ["e-x"])

        answers["/session/queue/e-d/move"] = makeSession(["a", "d", "b", "c"], rev: 6, on: thatBrowser)
        let moving = player.moveInQueue("e-d", to: .int(1))
        XCTAssertEqual(player.upNext.map(\.track.id), ["d", "b", "c"], "moved at once")
        await moving.value
        XCTAssertEqual(sent("/session/queue/e-d/move").first?.json?["to"] as? Int, 1)

        answers["/session/queue/e-b/play"] = makeSession(["b", "c"], rev: 7, seq: 2, on: thatBrowser)
        let jumping = player.playQueueEntry("e-b")
        XCTAssertEqual(player.current?.id, "b")
        XCTAssertEqual(player.upNext.map(\.track.id), ["c"])
        await jumping.value
        XCTAssertEqual(sent("/session/queue/e-b/play").count, 1)

        answers["/session/queue/clear"] = makeSession(["b"], rev: 8, seq: 2, on: thatBrowser)
        let clearing = player.clearQueue()
        XCTAssertTrue(player.upNext.isEmpty)
        await clearing.value
        XCTAssertTrue(engine.loads.isEmpty, "all of it on the other device")
    }

    // MARK: - Remote control and transfer

    func testWhileRemoteEverythingSteersTheOtherDevice() async throws {
        await rig.connect(makeSession(on: thatBrowser), test: self)
        answers["/session/pause"] = makeSession(rev: 2, seq: 2, playing: false, on: thatBrowser)
        let pausing = player.pause()
        XCTAssertFalse(player.isPlaying, "shown at once")
        await pausing.value
        answers["/session/play"] = makeSession(["x", "y"], rev: 3, seq: 3, on: thatBrowser)
        await player.play(.playlist(id: "p1"), tracks: tracks("x", "y")).value
        XCTAssertEqual(sent("/session/play").first?.json?["deviceId"] as? String, "web1", "what is picked plays where the sound is")
        XCTAssertTrue(engine.loads.isEmpty)
        XCTAssertTrue(rig.socket.reports.isEmpty, "a remote control reports nothing")
    }

    func testTransferToThisPhoneCarriesOnFromTheSamePlace() async throws {
        await rig.connect(makeSession(positionMs: 60_000, on: thatBrowser), test: self)
        rig.socket.emit(.devices([ConnectedDevice(id: "me", name: "Test Phone", kind: .phone, canPlay: true, active: false),
                                  ConnectedDevice(id: "web1", name: "Browser", kind: .web, canPlay: true, active: true)]))
        await eventually { self.player.devices.count == 2 }
        answers["/session/transfer"] = makeSession(rev: 2, seq: 2, positionMs: 61_000)
        let task = player.transferPlayback(to: "me")
        XCTAssertTrue(player.isOutputHere, "shown at once")
        await task.value
        XCTAssertEqual(sent("/session/transfer").first?.json?["deviceId"] as? String, "me")
        XCTAssertEqual(engine.loads.count, 1)
        XCTAssertEqual(engine.loads[0].item.id, "e-a")
        XCTAssertEqual(engine.loads[0].at, 61, accuracy: 0.5)
        XCTAssertTrue(engine.loads[0].play)
        XCTAssertFalse(player.isRemote)
    }

    func testTransferAwayReportsTheExactPlaceFirstAndGoesSilent() async {
        await playingHere()
        engine.currentTime = 77
        answers["/session/transfer"] = makeSession(rev: 3, seq: 3, positionMs: 77_000, on: thatBrowser)
        await player.transferPlayback(to: "web1").value
        XCTAssertEqual(rig.socket.reports.last, .init(entryId: "e-a", positionMs: 77_000, playing: true, controlSeq: 2))
        XCTAssertEqual(engine.unloads, 1)
        XCTAssertNil(rig.output.loaded)
        XCTAssertTrue(player.isRemote)
        XCTAssertTrue(player.isPlaying, "it plays on, there")
        XCTAssertFalse(rig.audio.active)
    }

    func testAnotherDeviceTakingOverStopsThisPhone() async {
        await playingHere()
        rig.socket.emit(.session(makeSession(rev: 3, seq: 3, positionMs: 10_000, on: thatBrowser)))
        await eventually { self.engine.unloads == 1 }
        XCTAssertTrue(player.isRemote)
    }

    // MARK: - Output

    func testAtTheEndOfASongThisPhoneMovesOnShowsItAndTellsTheServer() async {
        await playingHere()
        engine.end()
        XCTAssertEqual(engine.loads.last?.item.id, "e-b")
        XCTAssertEqual(player.current?.id, "b", "shown before the server's session catches up")
        XCTAssertEqual(player.upNext.map(\.track.id), ["c"])
        XCTAssertEqual(player.queueIndex, 1)
        XCTAssertEqual(rig.socket.reports.last, .init(entryId: "e-b", positionMs: 0, playing: true, controlSeq: 2))
        XCTAssertTrue(sent("/session/report").isEmpty, "over the live connection")
        rig.socket.emit(.session(makeSession(["b", "c"], rev: 3, seq: 2)))
        await eventually { self.player.upNext.map(\.track.id) == ["c"] && self.player.currentEntry?.id == "e-b" }
        XCTAssertEqual(engine.loads.count, 2)
    }

    func testWithoutTheLiveConnectionReportsGoAsRequests() async throws {
        await playingHere()
        rig.socket.emit(.closed(code: nil))
        await eventually { self.rig.link.connection == .disconnected }
        answers["/session/report"] = makeSession(["b", "c"], rev: 3, seq: 2)
        engine.end()
        await eventually { !self.sent("/session/report").isEmpty }
        let body = try XCTUnwrap(sent("/session/report").first?.json)
        XCTAssertEqual(body["entryId"] as? String, "e-b")
        XCTAssertEqual(body["playing"] as? Bool, true)
        XCTAssertEqual(body["controlSeq"] as? Int, 2)
        XCTAssertEqual((body["device"] as? [String: Any])?["id"] as? String, "me")
        await eventually { self.player.currentEntry?.id == "e-b" && self.player.queueLength == 2 }
    }

    func testThePositionShownIsThisPhonesOwnSound() async {
        await playingHere()
        engine.currentTime = 12.5
        XCTAssertEqual(player.positionNow(), 12.5, accuracy: 0.01)
        // The session's idea of the position (from an old report) does not pull it back.
        rig.socket.emit(.session(makeSession(rev: 3, seq: 2, positionMs: 5000)))
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(player.positionNow(), 12.5, accuracy: 0.01)
    }

    func testTouchDownWarmsASongOncePerMinuteAndNeverADownloadedOne() async {
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        rig.downloaded = ["kept"]
        player.prewarm(makeTrack("a"))
        player.prewarm(makeTrack("a"))
        player.prewarm(makeTrack("kept"))
        await eventually { !self.sent("/stream/warm").isEmpty }
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(sent("/stream/warm").count, 1)
        XCTAssertEqual(sent("/stream/warm").first?.json?["ids"] as? [String], ["a"])
    }

    // MARK: - Lock screen

    func testTheLockScreenShowsTheSongWhileThisPhonePlays() async throws {
        await playingHere()
        engine.currentTime = 30
        player.updateLockScreen()
        let info = try XCTUnwrap(rig.lockScreen.last)
        XCTAssertEqual(info.id, "a")
        XCTAssertEqual(info.title, "Ta")
        XCTAssertEqual(info.artist, "Artist")
        XCTAssertEqual(info.album, "Album")
        XCTAssertEqual(info.duration, 200)
        XCTAssertEqual(info.elapsed, 30, accuracy: 0.01)
        XCTAssertEqual(info.rate, 1)
        XCTAssertEqual(info.index, 0)
        XCTAssertEqual(info.count, 3)
        XCTAssertFalse(info.liked)

        answers["/session/pause"] = makeSession(rev: 3, seq: 3, playing: false, positionMs: 30_000)
        await player.pause().value
        XCTAssertEqual(rig.lockScreen.last?.rate, 0)
        XCTAssertEqual(rig.lockScreen.last?.elapsed ?? 0, 30, accuracy: 0.01)
    }

    func testBufferingShowsAsNotMovingAndARemoteSessionLeavesTheLockScreenAlone() async {
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        answers["/session/play"] = makeSession(rev: 2, seq: 2)
        await player.play(.album(id: "al1"), tracks: tracks("a", "b", "c")).value
        XCTAssertEqual(rig.lockScreen.last?.rate, 0, "no sound yet")
        engine.heard()
        XCTAssertEqual(rig.lockScreen.last?.rate, 1)
        player.accept(makeSession(rev: 3, seq: 3, on: thatBrowser))
        XCTAssertNotNil(rig.lockScreen.updates.last)
        XCTAssertNil(rig.lockScreen.last, "cleared: this phone is only the remote control")
    }

    func testTheLockScreensButtonsAreThePlayersIntents() async {
        let handlers = player.remoteCommandHandlers()
        XCTAssertFalse(handlers.pause(), "nothing to control")
        XCTAssertFalse(handlers.seek(10))
        await playingHere()
        answers["/session/pause"] = makeSession(rev: 3, seq: 3, playing: false)
        answers["/session/resume"] = makeSession(rev: 4, seq: 4)
        answers["/session/next"] = makeSession(["b", "c"], rev: 5, seq: 5)
        answers["/session/seek"] = makeSession(["b", "c"], rev: 6, seq: 6, positionMs: 15_000)
        XCTAssertTrue(handlers.pause())
        XCTAssertFalse(engine.playing)
        XCTAssertTrue(handlers.play())
        XCTAssertTrue(engine.playing)
        XCTAssertTrue(handlers.next())
        XCTAssertEqual(engine.loads.last?.item.id, "e-b")
        XCTAssertTrue(handlers.seek(15))
        XCTAssertEqual(engine.seeks.last, 15)
        await eventually { self.sent("/session/seek").count == 1 && self.sent("/session/next").count == 1 }
    }

    // MARK: - Offline

    func testOfflineOnlyTheDownloadedSongsOfTheListPlayWithNoServer() async {
        rig.offline = true
        rig.downloaded = ["a", "c"]
        player.play(.album(id: "al1"), tracks: tracks("a", "b", "c"), startAt: 2)
        XCTAssertTrue(player.isOffline)
        XCTAssertEqual(player.current?.id, "c")
        XCTAssertEqual(player.queueLength, 2, "b is not on this phone")
        XCTAssertEqual(engine.loads.count, 1)
        XCTAssertTrue(player.isOutputHere)
        XCTAssertTrue(player.isContext(.album, id: "al1"))
        player.previous()
        XCTAssertEqual(player.current?.id, "a")
        player.next()
        XCTAssertEqual(player.current?.id, "c")
        player.pause()
        XCTAssertFalse(engine.playing)
        XCTAssertFalse(player.isPlaying)
        player.resume()
        XCTAssertTrue(engine.playing)
        player.setRepeat(.all)
        XCTAssertEqual(player.repeatMode, .all)
        XCTAssertEqual(player.upNext.map(\.track.id), ["a", "c"])
        engine.end()
        XCTAssertEqual(player.current?.id, "a", "it moves on by itself here too")
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(StubServer.seen.isEmpty, "nothing was asked of the server")
        XCTAssertNotNil(rig.lockScreen.last)
    }

    func testOfflineASongThatIsNotDownloadedSaysSoAndChangesNothing() {
        rig.offline = true
        rig.downloaded = ["a"]
        player.play(.album(id: "al1"), tracks: tracks("a", "b"), startAt: 1)
        XCTAssertFalse(player.isOffline)
        XCTAssertNil(player.current)
        XCTAssertEqual(rig.notices.count, 1)
        player.play(.playlist(id: "p1"))
        XCTAssertEqual(rig.notices.count, 2, "a list the phone does not have")
        player.play(.album(id: "al1"), tracks: tracks("a", "b"))
        XCTAssertEqual(player.current?.id, "a", "a page's play button starts at the first downloaded song")
    }

    func testAServerThatTurnsOutToBeUnreachablePlaysWhatIsDownloaded() async {
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        unreachable = true
        rig.downloaded = ["a", "b"]
        await player.play(.album(id: "al1"), tracks: tracks("a", "b"), startAt: 0).value
        XCTAssertTrue(player.isOffline)
        XCTAssertEqual(player.current?.id, "a")
        XCTAssertEqual(engine.loads.count, 1)
    }

    func testOfflineAddToQueueTakesDownloadedSongsOnly() async {
        rig.offline = true
        rig.downloaded = ["a", "b"]
        player.play(tracks: tracks("a"))
        let ids = await player.addToQueue(tracks("b", "nope"), next: false).value
        XCTAssertEqual(ids.count, 1)
        XCTAssertEqual(player.upNext.map(\.track.id), ["b"])
        let none = await player.addToQueue(tracks("nope"), next: false).value
        XCTAssertTrue(none.isEmpty)
        XCTAssertEqual(rig.notices.count, 1)
    }

    func testBackOnlineTheQueueIsHandedToTheServerAndTheSoundCarriesOn() async throws {
        rig.offline = true
        rig.downloaded = ["a", "b", "c"]
        player.play(.album(id: "al1"), tracks: tracks("a", "b", "c"), startAt: 1)
        engine.heard()
        engine.currentTime = 40
        rig.offline = false
        var served = makeSession(["b", "c"], rev: 50, seq: 9)
        served.index = 1; served.length = 3
        answers["/session/play"] = served
        await rig.connect(makeSession(["old"], rev: 49, playing: false, on: thatBrowser, online: false), test: self)
        await eventually { !self.player.isOffline }
        let body = try XCTUnwrap(sent("/session/play").first?.json)
        XCTAssertEqual((body["source"] as? [String: Any])?["ids"] as? [String], ["a", "b", "c"])
        XCTAssertEqual(body["startTrackId"] as? String, "b")
        XCTAssertEqual(body["startIndex"] as? Int, 1)
        XCTAssertEqual(body["deviceId"] as? String, "me")
        XCTAssertEqual(body["shuffle"] as? Bool, false, "the order it had is the order it keeps")
        XCTAssertEqual(engine.loads.count, 1, "no reload: not a moment of silence")
        XCTAssertTrue(engine.playing)
        XCTAssertEqual(player.currentEntry?.id, "e-b")
        XCTAssertEqual(player.positionNow(), 40, accuracy: 0.01)
        XCTAssertEqual(rig.socket.reports.last, .init(entryId: "e-b", positionMs: 40_000, playing: true, controlSeq: 9),
                       "the server learns where the song really is")
    }

    func testBackOnlineWhilePausedTheServersSessionSimplyReturns() async {
        rig.offline = true
        rig.downloaded = ["a"]
        player.play(tracks: tracks("a"))
        player.pause()
        rig.offline = false
        await rig.connect(makeSession(["s1", "s2"], rev: 4, playing: false, on: thatBrowser, online: false), test: self)
        await eventually { !self.player.isOffline }
        XCTAssertEqual(player.current?.id, "s1")
        XCTAssertTrue(sent("/session/play").isEmpty)
        XCTAssertNil(rig.output.loaded)
    }

    func testPickingSomethingOnlineLeavesTheOfflineQueue() async {
        rig.offline = true
        rig.downloaded = ["a"]
        player.play(tracks: tracks("a"))
        rig.offline = false
        await rig.connect(makeSession([], playing: false, on: nil), test: self)
        // (Paused or not, a new pick is the server's.)
        answers["/session/play"] = makeSession(["x", "y"], rev: 2, seq: 2)
        await player.play(.album(id: "al9"), tracks: tracks("x", "y")).value
        XCTAssertFalse(player.isOffline)
        XCTAssertEqual(player.currentEntry?.id, "e-x")
    }

    func testSignOutForgetsEverything() async {
        await playingHere()
        player.reset()
        XCTAssertNil(player.current)
        XCTAssertFalse(player.isPlaying)
        XCTAssertNil(rig.output.loaded)
        XCTAssertNil(rig.lockScreen.last)
    }
}

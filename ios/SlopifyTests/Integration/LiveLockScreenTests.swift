import XCTest
import MediaPlayer
import AVFoundation
@testable import Slopify

/// The lock screen, Control Centre and headphone buttons, for real: the real player with the
/// real `NowPlayingCenter` against a real server. What the system is told is read back from
/// `MPNowPlayingInfoCenter`; the system's commands are fired at `MPRemoteCommandCenter` and the
/// server's session has to follow. Skipped unless a server is named (see `LiveServerTests`); its
/// library needs an album of four songs of a minute or longer.
@MainActor
final class LiveLockScreenTests: XCTestCase {
    func testLockScreenInfoAndItsCommandsDriveTheSession() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let address = env["SLOPIFY_TEST_SERVER"], let base = URL(string: address), let password = env["SLOPIFY_TEST_PASSWORD"] else {
            throw XCTSkip("no server given (SLOPIFY_TEST_SERVER, SLOPIFY_TEST_PASSWORD)")
        }
        let account = Account(connectivity: Connectivity(), device: testDevice, storage: MemoryAccountStorage(), watchNetwork: false)
        try await account.signIn(base: base, username: env["SLOPIFY_TEST_USER"] ?? "admin", password: password)
        let api = account.api
        let album = try await LiveLibrary.longAlbum(api)
        let songs = album.tracks

        // The app's own parts, wired as `AppModel` wires them.
        let me = DeviceInfo(testDevice)
        let link = SessionClient(device: me, followsAppLifecycle: false)
        let prefs = Prefs(defaults: UserDefaults(suiteName: "live-\(UUID().uuidString)")!, tablet: false)
        let source = StreamSource(api: api, prefs: prefs, localFile: { _ in nil }, linkWatch: nil)
        let output = LocalOutput(makeEngine: { AVAudioOutput() }, audioSession: AudioSessionController(), source: source, prefs: prefs)
        output.reportEvery = .seconds(1)
        let player = Player(api: api, link: link, output: output)
        let center = NowPlayingCenter(handlers: player.remoteCommandHandlers(), artwork: { await ImageLoader.shared.data($0) })
        player.lockScreen = center
        defer { link.disconnect(); player.reset() }

        func server(_ what: String, _ seconds: Double = 10, _ ok: (Session) -> Bool, line: UInt = #line) async throws -> Session {
            var s = try await api.call(Routes.session)
            for _ in 0..<Int(seconds * 5) where !ok(s) {
                try await Task.sleep(for: .milliseconds(200))
                s = try await api.call(Routes.session)
            }
            XCTAssertTrue(ok(s), "the server's session never showed: \(what)", line: line)
            return s
        }
        var info: [String: Any]? { MPNowPlayingInfoCenter.default().nowPlayingInfo }
        func rate() -> Double? { info?[MPNowPlayingInfoPropertyPlaybackRate] as? Double }
        func elapsed() -> Double { info?[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double ?? -1 }
        func title() -> String? { info?[MPMediaItemPropertyTitle] as? String }

        link.connect(base: base, token: try XCTUnwrap(api.token))
        await eventually(10) { link.connection == .connected }
        await player.play(.album(id: album.id), tracks: songs, startAt: 0).value
        await eventually(30) { player.isPlaying && !player.isLoading && player.positionNow() > 1.5 }

        // What the lock screen shows for a playing song.
        await eventually(5) { title() == songs[0].title && rate() == 1 }
        XCTAssertEqual(info?[MPMediaItemPropertyArtist] as? String, songs[0].artistLine)
        XCTAssertEqual(info?[MPMediaItemPropertyAlbumTitle] as? String, album.title)
        XCTAssertEqual(info?[MPMediaItemPropertyPlaybackDuration] as? Double ?? 0, Double(songs[0].durationMs) / 1000, accuracy: 0.5)
        XCTAssertEqual(elapsed(), player.positionNow(), accuracy: 2.5)
        XCTAssertEqual(info?[MPNowPlayingInfoPropertyPlaybackQueueIndex] as? Int, 0)
        XCTAssertEqual(info?[MPNowPlayingInfoPropertyPlaybackQueueCount] as? Int, songs.count)
        // The cover arrives a moment later, at a size worth a lock screen.
        await eventually(10) { info?[MPMediaItemPropertyArtwork] is MPMediaItemArtwork }
        let cover = try XCTUnwrap(info?[MPMediaItemPropertyArtwork] as? MPMediaItemArtwork)
        XCTAssertGreaterThanOrEqual(cover.bounds.width, 300)
        XCTAssertNotNil(cover.image(at: CGSize(width: 300, height: 300)))

        let commands = MPRemoteCommandCenter.shared()
        for c in [commands.playCommand, commands.pauseCommand, commands.togglePlayPauseCommand, commands.nextTrackCommand,
                  commands.previousTrackCommand, commands.changePlaybackPositionCommand, commands.likeCommand] {
            XCTAssertTrue(c.isEnabled)
        }
        for c in [commands.skipForwardCommand, commands.skipBackwardCommand, commands.seekForwardCommand, commands.seekBackwardCommand] {
            XCTAssertFalse(c.isEnabled, "the lock screen would show 15 s buttons in place of next and previous")
        }

        // Pause, from the lock screen.
        RemoteCommands.fire(commands.pauseCommand)
        var s = try await server("paused by the pause command") { !$0.playing }
        await eventually(5) { !player.isPlaying && rate() == 0 }
        let held = elapsed()
        XCTAssertEqual(held, player.positionNow(), accuracy: 1)
        XCTAssertEqual(Double(s.positionMs) / 1000, held, accuracy: 2.5)
        XCTAssertEqual(title(), songs[0].title, "a paused song stays on the lock screen")

        // Play.
        RemoteCommands.fire(commands.playCommand)
        _ = try await server("playing by the play command") { $0.playing }
        await eventually(10) { player.isPlaying && !player.isLoading && rate() == 1 }

        // The headphone button: toggles both ways.
        RemoteCommands.fire(commands.togglePlayPauseCommand)
        _ = try await server("paused by the toggle") { !$0.playing }
        await eventually(5) { rate() == 0 }
        RemoteCommands.fire(commands.togglePlayPauseCommand)
        _ = try await server("playing by the toggle") { $0.playing }
        await eventually(10) { player.isPlaying && !player.isLoading && rate() == 1 }

        // The scrubber on the lock screen.
        RemoteCommands.fire(commands.changePlaybackPositionCommand, position: 50)
        s = try await server("the lock screen's seek") { $0.positionMs >= 49_000 && $0.positionMs < 70_000 }
        await eventually(30) { !player.isLoading && player.positionNow() > 50.5 && rate() == 1 }
        XCTAssertEqual(elapsed(), player.positionNow(), accuracy: 2.5)
        XCTAssertGreaterThanOrEqual(elapsed(), 50)
        XCTAssertEqual(s.current?.track.id, songs[0].id)

        // Next: the session moves on and the lock screen shows the new song from its start.
        RemoteCommands.fire(commands.nextTrackCommand)
        s = try await server("the second song by the next command") { $0.current?.track.id == songs[1].id && $0.playing }
        await eventually(30) { title() == songs[1].title && !player.isLoading && rate() == 1 }
        XCTAssertEqual(info?[MPNowPlayingInfoPropertyPlaybackQueueIndex] as? Int, 1)
        XCTAssertLessThan(elapsed(), 15)
        XCTAssertEqual(info?[MPMediaItemPropertyPlaybackDuration] as? Double ?? 0, Double(songs[1].durationMs) / 1000, accuracy: 0.5)

        // Previous, early in a song: the song before.
        RemoteCommands.fire(commands.previousTrackCommand)
        s = try await server("the first song by the previous command") { $0.current?.track.id == songs[0].id }
        await eventually(30) { title() == songs[0].title && !player.isLoading && rate() == 1 }

        // A phone call: the sound stops and the server hears it; when the call ends and the
        // system says to carry on, it does.
        let audio = AVAudioSession.sharedInstance()
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: audio,
                                        userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
        await eventually(5) { !player.isPlaying && rate() == 0 }
        _ = try await server("paused by the interruption") { !$0.playing }
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: audio,
                                        userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.ended.rawValue,
                                                   AVAudioSessionInterruptionOptionKey: AVAudioSession.InterruptionOptions.shouldResume.rawValue])
        _ = try await server("playing again after the interruption") { $0.playing }
        await eventually(10) { player.isPlaying && !player.isLoading && rate() == 1 }
        // One that ends without leave to carry on (another app took over): it stays paused.
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: audio,
                                        userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
        _ = try await server("paused by the second interruption") { !$0.playing }
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: audio,
                                        userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.ended.rawValue,
                                                   AVAudioSessionInterruptionOptionKey: UInt(0)])
        try await Task.sleep(for: .seconds(2))
        s = try await api.call(Routes.session)
        XCTAssertFalse(s.playing, "it carried on without the system's leave")
        XCTAssertEqual(rate(), 0)
        RemoteCommands.fire(commands.playCommand)
        _ = try await server("playing again") { $0.playing }
        await eventually(10) { player.isPlaying && !player.isLoading }

        // Another device makes the sound: this phone is a remote control, and must not claim
        // the lock screen for a song it is not playing.
        guard let other = player.devices.first(where: { $0.id != me.id && $0.canPlay }) else {
            await player.pause().value
            throw XCTSkip("no second device on this server: the lock screen while another device plays was not checked")
        }
        await player.transferPlayback(to: other.id, play: true).value
        s = try await server("the other device as the output") { $0.device?.id == other.id }
        await eventually(10) { player.isRemote && info == nil }
        // A headphone button still works the session: pause reaches the other device.
        RemoteCommands.fire(commands.pauseCommand)
        _ = try await server("the other device paused") { !$0.playing && $0.device?.id == other.id }
        XCTAssertNil(info)

        // Back to this phone: the lock screen is this phone's again.
        await player.transferPlayback(to: me.id, play: true).value
        _ = try await server("this phone as the output again") { $0.device?.id == me.id && $0.playing }
        await eventually(30) { player.isOutputHere && !player.isLoading && title() == songs[0].title && rate() == 1 }

        await player.pause().value
        _ = try await server("paused at the end") { !$0.playing }
    }
}

/// An album to play in live tests: four songs or more, each a minute or longer.
enum LiveLibrary {
    @MainActor
    static func longAlbum(_ api: APIClient) async throws -> Album {
        if try await api.call(Routes.me).role == .admin {
            _ = try await api.call(Routes.startScan)
            for _ in 0..<100 {
                if try await !api.call(Routes.scanStatus).running { break }
                try await Task.sleep(for: .milliseconds(200))
            }
        }
        for a in try await api.call(Routes.albums, query: .init(limit: 50)).items where a.trackCount >= 4 {
            let album = try await api.call(Routes.album, params: .init(id: a.id))
            if album.tracks.allSatisfy({ $0.durationMs >= 60_000 }) { return album }
        }
        throw XCTSkip("the server has no album of four songs of a minute or longer")
    }
}

/// Fires a command as the system does when a lock screen button is pressed. MediaPlayer has
/// no public way to do that, so this reaches for the calls the framework makes itself. Test
/// only: nothing like it is in the app.
enum RemoteCommands {
    static func fire(_ command: MPRemoteCommand, position: Double? = nil, file: StaticString = #filePath, line: UInt = #line) {
        let event: AnyObject?
        if let position {
            let make = NSSelectorFromString("newCommandEventWithPositionTime:")
            guard command.responds(to: make) else { return XCTFail("this iOS cannot make a seek event", file: file, line: line) }
            typealias Make = @convention(c) (AnyObject, Selector, Double) -> Unmanaged<AnyObject>?
            event = unsafeBitCast(command.method(for: make), to: Make.self)(command, make, position)?.takeRetainedValue()
        } else {
            let make = NSSelectorFromString("newCommandEvent")
            guard command.responds(to: make) else { return XCTFail("this iOS cannot make a command event", file: file, line: line) }
            event = command.perform(make)?.takeRetainedValue()
        }
        let invoke = NSSelectorFromString("invokeCommandWithEvent:completion:")
        guard let event, command.responds(to: invoke) else { return XCTFail("this iOS cannot fire a command", file: file, line: line) }
        // The completion's argument (a status) is taken as a plain word and left alone.
        let done: @convention(block) (Int) -> Void = { _ in }
        typealias Invoke = @convention(c) (AnyObject, Selector, AnyObject, AnyObject) -> Void
        unsafeBitCast(command.method(for: invoke), to: Invoke.self)(command, invoke, event, unsafeBitCast(done, to: AnyObject.self))
    }
}

import XCTest
@testable import Slopify

/// The real player against a real server: real socket, real streams, real audio engine. Skipped
/// unless a server is named (see `LiveServerTests`). The server's library needs an album of at
/// least four songs, each a minute or longer.
@MainActor
final class LivePlayerTests: XCTestCase {
    func testPlaysAnAlbumAsTheSessionsOutputAndEveryControlReachesTheServer() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let address = env["SLOPIFY_TEST_SERVER"], let base = URL(string: address), let password = env["SLOPIFY_TEST_PASSWORD"] else {
            throw XCTSkip("no server given (SLOPIFY_TEST_SERVER, SLOPIFY_TEST_PASSWORD)")
        }
        let account = Account(connectivity: Connectivity(), device: testDevice, storage: MemoryAccountStorage(), watchNetwork: false)
        try await account.signIn(base: base, username: env["SLOPIFY_TEST_USER"] ?? "admin", password: password)
        let api = account.api
        if account.user?.role == .admin {
            _ = try await api.call(Routes.startScan)
            for _ in 0..<100 {
                if try await !api.call(Routes.scanStatus).running { break }
                try await Task.sleep(for: .milliseconds(200))
            }
        }
        let albums = try await api.call(Routes.albums, query: .init(limit: 50))
        var found: Album?
        for a in albums.items where a.trackCount >= 4 {
            found = try await api.call(Routes.album, params: .init(id: a.id))
            break
        }
        let album = try XCTUnwrap(found, "the server has no album of four songs")
        let songs = album.tracks

        // The app's own parts, wired as `AppModel` wires them.
        let me = DeviceInfo(testDevice)
        let link = SessionClient(device: me, followsAppLifecycle: false)
        let prefs = Prefs(defaults: UserDefaults(suiteName: "live-\(UUID().uuidString)")!, tablet: false)
        let source = StreamSource(api: api, prefs: prefs, localFile: { _ in nil }, linkWatch: nil)
        let output = LocalOutput(makeEngine: { AVAudioOutput() }, audioSession: AudioSessionController(), source: source, prefs: prefs)
        output.reportEvery = .seconds(1)
        let player = Player(api: api, link: link, output: output)
        let lockScreen = FakeLockScreen()
        player.lockScreen = lockScreen
        defer { link.disconnect(); player.reset() }

        func session() async throws -> Session { try await api.call(Routes.session) }
        func server(_ what: String, _ seconds: Double = 10, _ ok: (Session) -> Bool, line: UInt = #line) async throws -> Session {
            var s = try await session()
            for _ in 0..<Int(seconds * 5) where !ok(s) {
                try await Task.sleep(for: .milliseconds(200))
                s = try await session()
            }
            XCTAssertTrue(ok(s), "the server's session never showed: \(what)", line: line)
            return s
        }

        // Connect: the server lists this phone.
        link.connect(base: base, token: try XCTUnwrap(api.token))
        await eventually(10) { link.connection == .connected }
        await eventually(5) { player.devices.contains { $0.id == me.id } }

        // Play the album from its first song.
        await player.play(.album(id: album.id), tracks: songs, startAt: 0).value
        XCTAssertNil(player.error)
        var s = try await session()
        XCTAssertEqual(s.device?.id, me.id, "this phone is the output")
        XCTAssertEqual(s.device?.online, true)
        XCTAssertTrue(s.playing)
        XCTAssertEqual(s.current?.track.id, songs[0].id)
        XCTAssertEqual(s.context?.kind, .album)
        XCTAssertEqual(s.upNext.first?.track.id, songs[1].id)
        XCTAssertTrue(player.isOutputHere)
        XCTAssertEqual(player.current?.id, songs[0].id)
        XCTAssertEqual(player.currentEntry?.id, s.current?.id)

        // Real sound: the stream starts and the playhead moves.
        await eventually(30) { player.isPlaying && !player.isLoading && player.positionNow() > 1.5 }
        XCTAssertNil(player.error)
        if case .hls = player.deliveredProfile {} else { XCTFail("not streaming: \(String(describing: player.deliveredProfile))") }
        let p1 = player.positionNow()
        try await Task.sleep(for: .seconds(2))
        XCTAssertGreaterThan(player.positionNow(), p1 + 1)
        // And the server hears where it is from this phone's reports.
        s = try await server("a position past 2 s") { $0.positionMs > 2000 && $0.playing }
        XCTAssertEqual(lockScreen.last?.title, songs[0].title)
        XCTAssertEqual(lockScreen.last?.rate, 1)

        // Next.
        await player.next().value
        s = try await server("the second song") { $0.current?.track.id == songs[1].id }
        XCTAssertEqual(s.index, 1)
        XCTAssertEqual(player.current?.id, songs[1].id)
        await eventually(30) { !player.isLoading && player.positionNow() > 0.5 }
        // (Nothing went one song too far: reports and the intent did not cross.)
        try await Task.sleep(for: .seconds(2))
        s = try await session()
        XCTAssertEqual(s.current?.track.id, songs[1].id)

        // Pause, resume.
        await player.pause().value
        s = try await server("paused") { !$0.playing }
        XCTAssertFalse(player.isPlaying)
        let held = player.positionNow()
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(player.positionNow(), held, accuracy: 0.2)
        XCTAssertEqual(Double(s.positionMs) / 1000, held, accuracy: 2)
        await player.resume().value
        s = try await server("playing again") { $0.playing }
        XCTAssertEqual(s.device?.id, me.id)
        await eventually(10) { player.isPlaying && !player.isLoading }

        // Seek.
        await player.seek(to: 40).value
        s = try await server("the seek") { $0.positionMs >= 39_000 && $0.positionMs < 60_000 }
        await eventually(30) { !player.isLoading && player.positionNow() > 41 }
        XCTAssertLessThan(player.positionNow(), 60)

        // Add to queue: "Play next" is first in Up next; then take it out again.
        let added = await player.addToQueue([songs[3]], next: true).value
        XCTAssertEqual(added.count, 1)
        s = try await session()
        XCTAssertEqual(s.upNext.first?.track.id, songs[3].id)
        XCTAssertEqual(s.upNext.first?.origin, .next)
        XCTAssertEqual(player.upNext.first?.id, added.first)
        await player.removeFromQueue(added).value
        s = try await session()
        XCTAssertEqual(s.upNext.first?.track.id, songs[2].id)

        // The end of a song: this phone moves on by itself and the server follows its report.
        let end = songs[1].duration
        await player.seek(to: end - 4).value
        s = try await server("the third song, by itself", 40) { $0.current?.track.id == songs[2].id }
        XCTAssertTrue(s.playing)
        XCTAssertEqual(s.index, 2)
        await eventually(5) { player.current?.id == songs[2].id }

        // Repeat and shuffle are the server's.
        await player.setRepeat(.all).value
        await player.setShuffle(.on).value
        s = try await session()
        XCTAssertEqual(s.repeat, .all)
        XCTAssertEqual(s.shuffle, .on)
        await player.setShuffle(.off).value
        await player.setRepeat(.off).value

        await player.pause().value
        _ = try await server("paused at the end") { !$0.playing }
    }
}

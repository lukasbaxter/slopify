import XCTest
@testable import Slopify

final class StreamPolicyTests: XCTestCase {
    private func track(_ id: String, album: String = "al1", ms: Int = 240_000, gain: Double? = nil, albumGain: Double? = nil) -> Track {
        var t = makeTrack(id, albumId: album)
        t.durationMs = ms
        t.gain = .init(track: gain, album: albumGain)
        return t
    }
    private let fromAlbum = PlayContext(kind: .album, id: "al1", name: nil)
    private let fromPlaylist = PlayContext(kind: .playlist, id: "al1", name: nil)

    func testAlbumGainOnlyWhenPlayedFromThatAlbum() {
        let t = track("a")
        XCTAssertEqual(StreamPolicy.normMode(track: t, context: fromAlbum, normalize: true), .album)
        XCTAssertEqual(StreamPolicy.normMode(track: t, context: fromPlaylist, normalize: true), .track, "a playlist with the album's id is not the album")
        XCTAssertEqual(StreamPolicy.normMode(track: t, context: nil, normalize: true), .track)
        XCTAssertNil(StreamPolicy.normMode(track: t, context: fromAlbum, normalize: false))
    }

    func testGainFallsBackFromAlbumToTrackToNothing() {
        XCTAssertEqual(StreamPolicy.gainDb(track: track("a", gain: -3, albumGain: -5), mode: .album), -5)
        XCTAssertEqual(StreamPolicy.gainDb(track: track("a", gain: -3), mode: .album), -3)
        XCTAssertEqual(StreamPolicy.gainDb(track: track("a", gain: -3, albumGain: -5), mode: .track), -3)
        XCTAssertEqual(StreamPolicy.gainDb(track: track("a"), mode: .track), 0)
        XCTAssertEqual(StreamPolicy.gainDb(track: track("a", gain: -3), mode: nil), 0)
    }

    func testThePhoneAppliesGainOnlyWhereTheServerDidNotAndNeverAmplifies() {
        let quiet = track("a", gain: -6), loud = track("b", gain: 4)
        XCTAssertEqual(StreamPolicy.clientGain(track: quiet, context: nil, normalize: true, lossless: false), 1, "the server baked it in")
        XCTAssertEqual(StreamPolicy.clientGain(track: quiet, context: nil, normalize: true, lossless: true), 0.501, accuracy: 0.001)
        XCTAssertEqual(StreamPolicy.clientGain(track: loud, context: nil, normalize: true, lossless: true), 1, "AVPlayer cannot go above 1")
        XCTAssertEqual(StreamPolicy.clientGain(track: quiet, context: nil, normalize: false, lossless: true), 1)
    }

    func testTheStallCapGoesOneRungDown() {
        XCTAssertEqual(StreamPolicy.capped(.alac), .aac320)
        XCTAssertEqual(StreamPolicy.capped(.aac320), .aac160)
        XCTAssertEqual(StreamPolicy.capped(.aac160), .aac96)
        XCTAssertEqual(StreamPolicy.capped(.aac96), .aac96)
    }

    func testAnAlbumInOrderIsAlwaysGaplessAndFadesAreAtMostAThirdOfASong() {
        let a = track("a"), b = track("b"), other = track("c", album: "al2"), short = track("d", album: "al2", ms: 9000)
        func plan(_ cur: Track, _ next: Track, _ ctx: PlayContext?, fade: Double = 6, gapless: Bool = true, one: Bool = false, sleep: Bool = false) -> AudioTransition {
            StreamPolicy.transition(current: cur, next: next, context: ctx, crossfade: fade, gapless: gapless, repeatOne: one, sleepAfterCurrent: sleep)
        }
        XCTAssertEqual(plan(a, b, fromAlbum), .gapless, "an album played in order never fades")
        XCTAssertEqual(plan(a, other, fromAlbum), .crossfade(6))
        XCTAssertEqual(plan(a, b, fromPlaylist), .crossfade(6))
        XCTAssertEqual(plan(a, short, nil), .crossfade(3))
        XCTAssertEqual(plan(a, b, nil, fade: 0), .gapless)
        XCTAssertEqual(plan(a, b, nil, fade: 0, gapless: false), AudioTransition.none)
        XCTAssertEqual(plan(a, b, nil, one: true), AudioTransition.none)
        XCTAssertEqual(plan(a, b, nil, sleep: true), AudioTransition.none)
    }

    func testWhatAnAddressSaysAboutTheStream() {
        XCTAssertEqual(Delivered(AudioItem(id: "e", url: URL(fileURLWithPath: "/files/a.m4a"))), .file)
        XCTAssertEqual(Delivered(AudioItem(id: "e", url: URL(string: "http://s.test/api/v1/stream/a/hls/master.m3u8?max=alac&t=x")!)), .hls(profile: .alac))
        XCTAssertEqual(Delivered(AudioItem(id: "e", url: URL(string: "http://s.test/api/v1/stream/a/hls/master.m3u8?t=x")!)), .hls(profile: .aac320))
    }
}

@MainActor
final class StreamSourceTests: XCTestCase {
    func testDownloadedFilesFirstElseTheStreamAtThePickedQualityWithATicketNeverTheToken() async throws {
        StubServer.reset()
        StubServer.answer = { _ in .json(#"{"ticket":"tick et","expiresAt":\#(SocketClock.localNow() + 86_400_000)}"#) }
        let api = APIClient(baseURL: URL(string: "http://server.test/music")!, token: "secret-token", deviceId: "me", session: StubServer.session())
        let prefs = Prefs(defaults: UserDefaults(suiteName: "src-\(UUID().uuidString)")!, tablet: false)
        let source = StreamSource(api: api, prefs: prefs, localFile: { $0 == "kept" ? URL(fileURLWithPath: "/files/kept.m4a") : nil }, linkWatch: nil)
        let album = PlayContext(kind: .album, id: "al1", name: nil)

        XCTAssertEqual(source.item(for: entry("kept"), context: album)?.url, URL(fileURLWithPath: "/files/kept.m4a"))
        XCTAssertNil(source.item(for: entry("a"), context: album), "no ticket yet")
        let ok = await source.prepare()
        XCTAssertTrue(ok)
        let item = try XCTUnwrap(source.item(for: entry("a"), context: album))
        XCTAssertEqual(item.id, "e-a", "named after the queue entry")
        XCTAssertEqual(item.url.path, "/music/api/v1/stream/a/hls/master.m3u8")
        let query = URLComponents(url: item.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(query.first { $0.name == "max" }?.value, "aac-320", "a phone's default")
        XCTAssertEqual(query.first { $0.name == "norm" }?.value, "album")
        XCTAssertEqual(query.first { $0.name == "t" }?.value, "tick et")
        XCTAssertFalse(item.url.absoluteString.contains("secret-token"))
        // The address in use moved: the next item is built on the new one.
        api.baseURL = URL(string: "http://10.0.0.2:8100")!
        XCTAssertEqual(source.item(for: entry("a"), context: nil)?.url.host, "10.0.0.2")
    }
}

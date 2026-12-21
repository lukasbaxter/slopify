import XCTest
@testable import Slopify

/// A socket that goes nowhere: the test plays the server.
final class FakeSocket: SocketTransport, @unchecked Sendable {
    let request: URLRequest
    let events: AsyncStream<SocketConnection.Event>
    private let continuation: AsyncStream<SocketConnection.Event>.Continuation
    private let lock = NSLock()
    private var _sent: [Data] = []
    private var _started = false
    private var _closed = false

    init(_ request: URLRequest) {
        self.request = request
        (events, continuation) = AsyncStream.makeStream(of: SocketConnection.Event.self)
    }

    func start() { lock.withLock { _started = true } }
    func send(_ data: Data) { lock.withLock { _sent.append(data) } }
    func close() { lock.withLock { _closed = true }; continuation.finish() }

    var started: Bool { lock.withLock { _started } }
    var closed: Bool { lock.withLock { _closed } }
    /// What the client sent, decoded.
    var sent: [SessionClientMessage] {
        lock.withLock { _sent }.compactMap { try? JSONDecoder().decode(SessionClientMessage.self, from: $0) }
    }
    var reports: [SessionClientMessage.State] { sent.compactMap { if case .state(let s) = $0 { s } else { nil } } }

    /// From the server.
    func emit(_ event: SocketConnection.Event) { continuation.yield(event) }
    func emit(_ message: SessionServerMessage) { continuation.yield(.message(message)) }
}

/// Hands out fake sockets and remembers them.
@MainActor
final class FakeSockets {
    private(set) var all: [FakeSocket] = []
    var last: FakeSocket { all[all.count - 1] }
    func make(_ request: URLRequest) -> SocketTransport {
        let s = FakeSocket(request)
        all.append(s)
        return s
    }
}

@MainActor
final class FakeEngine: AudioEngine {
    weak var events: AudioEngineEvents?
    var currentId: String?
    var currentTime: Double = 0
    var playing = false
    var loads: [(item: AudioItem, at: Double, play: Bool)] = []
    var next: (item: AudioItem?, transition: AudioTransition)?
    var unloads = 0
    var seeks: [Double] = []

    func load(_ item: AudioItem, at seconds: Double, play: Bool) {
        loads.append((item, seconds, play)); currentId = item.id; currentTime = seconds; playing = play
    }
    func setNext(_ item: AudioItem?, transition: AudioTransition) { next = (item, transition) }
    func play() { playing = true }
    func pause() { playing = false }
    func seek(to seconds: Double) { seeks.append(seconds); currentTime = seconds }
    func setVolume(_ v: Float) {}
    func unload() { unloads += 1; currentId = nil; playing = false; next = nil }

    /// The song sounds.
    func heard() { if let id = currentId { events?.audioHeard(id) } }
    /// The song ended with nothing queued behind it.
    func end() { if let id = currentId { playing = false; events?.audioEnded(id) } }
    /// The preloaded next song took over by itself.
    func advance() {
        guard let item = next?.item else { return }
        currentId = item.id; currentTime = 0; next = nil
        events?.audioAdvanced(to: item.id)
    }
}

@MainActor
final class FakeAudioSession: AudioSessionControlling {
    var onInterruptionBegan: (() -> Void)?
    var onInterruptionEnded: ((Bool) -> Void)?
    var onRouteLost: (() -> Void)?
    var onMediaServicesReset: (() -> Void)?
    var outputLatency: Double = 0
    var active = false
    func activate() { active = true }
    func deactivate() { active = false }
}

/// Every song is a file named after its track, unless tickets are "missing".
@MainActor
final class FakeSource: StreamSourcing {
    /// False: a stream address cannot be built until `prepare` ran.
    var ready = true
    var reachable = true
    var prepared = 0
    var starves = 0
    func item(for entry: QueueEntry, context: PlayContext?) -> AudioItem? {
        guard ready else { return nil }
        return AudioItem(id: entry.id, url: URL(fileURLWithPath: "/music/\(entry.track.id)"), gain: 1, duration: entry.track.duration)
    }
    func prepare() async -> Bool { prepared += 1; if reachable { ready = true }; return reachable }
    func noteStarve() { starves += 1 }
}

@MainActor
final class FakeLockScreen: NowPlayingPublishing {
    var updates: [LockScreenInfo?] = []
    var last: LockScreenInfo? { updates.last ?? nil }
    func update(_ info: LockScreenInfo?) { updates.append(info) }
}

let thisPhone = DeviceInfo(id: "me", name: "Test Phone", kind: .phone, canPlay: true)
let thatBrowser = DeviceInfo(id: "web1", name: "Browser", kind: .web, canPlay: true)

func entry(_ id: String, origin: QueueEntry.Origin = .context, ms: Int = 200_000) -> QueueEntry {
    var t = makeTrack(id)
    t.durationMs = ms
    return QueueEntry(id: "e-" + id, origin: origin, track: t)
}

/// A session as the server would send it. `ids`: the current song, then what is up next.
func makeSession(_ ids: [String] = ["a", "b", "c"], rev: Int = 1, seq: Int = 1, playing: Bool = true, positionMs: Int = 0, at: Double? = nil,
                 on device: DeviceInfo? = thisPhone, online: Bool = true, repeat repeatMode: Session.Repeat = .off,
                 shuffle: Session.Shuffle = .off, sleep: Session.Sleep? = nil, context: PlayContext? = nil) -> Session {
    let now = SocketClock.localNow()
    let entries = ids.map { entry($0) }
    return Session(rev: rev, playing: playing, positionMs: positionMs, at: at ?? now, serverTime: now, controlSeq: seq, repeat: repeatMode,
                   shuffle: shuffle, context: context, sleep: sleep,
                   device: device.map { OutputDevice(id: $0.id, name: $0.name, kind: $0.kind, canPlay: $0.canPlay, online: online) },
                   current: entries.first, upNext: Array(entries.dropFirst()), length: entries.count, index: entries.isEmpty ? -1 : 0)
}

func json<T: Encodable>(_ value: T) -> String { String(data: try! JSONEncoder().encode(value), encoding: .utf8)! }

/// A whole player on fakes: the server's requests are answered by `StubServer`, its socket is
/// `sockets.last`, the audio is `engine`.
@MainActor
final class PlayerRig {
    let api: APIClient
    let sockets = FakeSockets()
    let link: SessionClient
    let engine = FakeEngine()
    let audio = FakeAudioSession()
    let source = FakeSource()
    let output: LocalOutput
    let lockScreen = FakeLockScreen()
    let player: Player
    var offline = false
    var downloaded: Set<String> = []
    var plays: [String] = []
    var notices: [String] = []

    init() {
        let api = APIClient(baseURL: URL(string: "http://server.test")!, token: "tok", deviceId: thisPhone.id, session: StubServer.session())
        self.api = api
        let sockets = sockets
        link = SessionClient(device: thisPhone, followsAppLifecycle: false) { sockets.make($0) }
        let engine = engine
        let defaults = UserDefaults(suiteName: "rig-\(UUID().uuidString)")!
        output = LocalOutput(makeEngine: { engine }, audioSession: audio, source: source, prefs: Prefs(defaults: defaults, tablet: false))
        output.headStartMs = 0
        let box = Box()
        player = Player(api: api, link: link, output: output, offline: .init(
            isOffline: { box.rig?.offline ?? false }, has: { box.rig?.downloaded.contains($0) ?? false },
            recordPlay: { id, _ in box.rig?.plays.append(id) }))
        box.rig = self
        player.lockScreen = lockScreen
        player.onNotice = { [weak self] in self?.notices.append($0) }
    }

    private final class Box { weak var rig: PlayerRig? }

    /// Opens the live connection; the server answers hello with `session`.
    func connect(_ session: Session, test: XCTestCase) async {
        link.connect(base: api.baseURL, token: "tok")
        let socket = sockets.last
        socket.emit(.open)
        socket.emit(.session(session))
        await test.eventually { self.link.connection == .connected }
    }

    var socket: FakeSocket { sockets.last }
}

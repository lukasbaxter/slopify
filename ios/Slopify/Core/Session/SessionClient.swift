import Foundation
import UIKit

/// The live connection to the play session (`GET /api/v1/session/socket`). It says who this
/// device is, then hands on what the server sends: the session whenever it changes, the
/// account's connected devices, and "something else changed" by topic. The device making the
/// sound reports through it. Nothing here knows what a session means; the `Player` does.
///
/// It keeps itself up: reconnects with backoff, follows the address when it moves between
/// home and main, closes when the app goes to the background with nothing playing, and checks
/// on return that a socket kept through the background is still alive.
@MainActor @Observable
final class SessionClient {
    enum Connection: Equatable { case disconnected, connecting, connected }

    /// `connected` from the server's first session after hello until the socket closes.
    private(set) var connection: Connection = .disconnected
    /// The account's devices that are connected now, this one included.
    private(set) var devices: [ConnectedDevice] = []

    /// Every session the server sends, in order. `fresh`: the first one on a new connection.
    @ObservationIgnored var onSession: ((_ session: Session, _ fresh: Bool) -> Void)?
    /// The connection is up and the server has answered the hello.
    @ObservationIgnored var onConnected: (() -> Void)?
    /// The server does not take this sign-in (close 4401). The client stops until `connect`.
    @ObservationIgnored var onUnauthorized: (() -> Void)?
    /// Whether a "change" message is the echo of a request this device made (`APIClient.isOwnChange`).
    @ObservationIgnored var isOwnChange: (String?) -> Bool = { _ in false }
    /// Whether this device is making sound: the socket then stays open in the background.
    @ObservationIgnored var playsHere: () -> Bool = { false }

    // MARK: private state

    @ObservationIgnored let device: DeviceInfo
    @ObservationIgnored private let makeSocket: (URLRequest) -> SocketTransport
    @ObservationIgnored private var base: URL?
    @ObservationIgnored private var token: String?
    @ObservationIgnored private var socket: SocketTransport?
    /// The socket on the old address during a move, kept until the new one is in.
    @ObservationIgnored private var retiring: SocketTransport?
    @ObservationIgnored private var consumer: Task<Void, Never>?
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var pingTask: Task<Void, Never>?
    @ObservationIgnored private var livenessTask: Task<Void, Never>?
    /// Wanted down: never connected, `disconnect()`, or refused by the server.
    @ObservationIgnored private var stopped = true
    /// Closed because the app went to the background with nothing playing.
    @ObservationIgnored private(set) var suspended = false
    /// The server answered the hello on the socket in use.
    @ObservationIgnored private var greeted = false
    @ObservationIgnored private var everConnected = false
    @ObservationIgnored private var openedAt: Double?
    @ObservationIgnored private var pingSentAt: Double?
    @ObservationIgnored private var lastPongAt: Double = 0
    @ObservationIgnored private(set) var backoff = SocketBackoff()
    @ObservationIgnored private(set) var clock = SocketClock()
    @ObservationIgnored private var changeHandlers: [String: [UUID: () -> Void]] = [:]
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private let encoder = JSONEncoder()

    /// `followsAppLifecycle` off: tests call `foreground()` / `background()` themselves.
    init(device: DeviceInfo, followsAppLifecycle: Bool = true,
         makeSocket: @escaping (URLRequest) -> SocketTransport = { SocketConnection(request: $0) }) {
        self.device = device
        self.makeSocket = makeSocket
        guard followsAppLifecycle else { return }
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.foreground() }
        })
        observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.background() }
        })
    }

    // MARK: - Connecting

    /// The app calls this whenever it is signed in and active: the same server and token is a
    /// no-op unless the connection is down.
    func connect(base: URL, token: String) {
        if !stopped, self.base?.absoluteString == base.absoluteString, self.token == token {
            if connection == .disconnected, !suspended { reconnectNow() }
            return
        }
        self.base = base
        self.token = token
        stopped = false
        suspended = false
        reconnectNow()
    }

    func disconnect() {
        stopped = true
        suspended = false
        retryTask?.cancel(); retryTask = nil
        teardownSocket()
        connection = .disconnected
        base = nil; token = nil
        devices = []
        everConnected = false
        clock = SocketClock()
        backoff.reset()
    }

    /// The address moved (home <-> main): reconnect there. Make before break: when the device
    /// making the sound has no connection the server starts counting it as gone, so the old
    /// socket stays open until the new one has been answered (or fails).
    func move(to base: URL) {
        guard !stopped, self.base?.absoluteString != base.absoluteString else { return }
        self.base = base
        guard !suspended else { return }
        let old = greeted ? socket : nil
        if old != nil { socket = nil }
        reconnectNow()
        if let old { retiring = old }
    }

    /// Sound started while the socket was closed for the background (play on the lock screen).
    func wake() {
        guard !stopped, suspended else { return }
        suspended = false
        reconnectNow()
    }

    /// Waits for the connection to be up, at most `seconds`, waking it when it was closed for
    /// the background. The server plays only on a device it sees: an intent that asks to
    /// play here (Play on the lock screen, the widget's button) has to come after the hello.
    @discardableResult
    func waitUntilConnected(seconds: Double = 2) async -> Bool {
        wake()
        let until = SocketClock.localNow() + seconds * 1000
        while connection != .connected, !stopped, SocketClock.localNow() < until {
            try? await Task.sleep(for: .milliseconds(25))
        }
        return connection == .connected
    }

    // MARK: - Sending

    /// From the device making the sound: what it is on, and where. False when the connection
    /// is not up; the caller then reports with a request instead.
    @discardableResult
    func report(_ state: SessionClientMessage.State) -> Bool {
        send(.state(state))
    }

    // MARK: - Changes

    /// Calls back when something else of the account's changed on another device ("likes",
    /// "playlists", "prefs", "profile", "hidden", "plays"...), and after a reconnect, when
    /// changes may have been missed. This device's own changes do not call back. Returns what
    /// to call to stop.
    @discardableResult
    func onChange(_ topic: String, _ handler: @escaping () -> Void) -> () -> Void {
        let id = UUID()
        changeHandlers[topic, default: [:]][id] = handler
        return { [weak self] in self?.changeHandlers[topic]?[id] = nil }
    }

    // MARK: - Clock

    /// The server's clock now, ms.
    func serverNow() -> Double { clock.serverNow(localNow: SocketClock.localNow()) }
    /// Where the session's current song is now, ms, going by the session.
    func position(of session: Session) -> Double { clock.position(of: session, localNow: SocketClock.localNow()) }
    /// A session that came by a request carries the server's clock as well.
    func noteServerTime(_ serverTime: Double) { clock.rough(serverTime: serverTime, localNow: SocketClock.localNow()) }

    // MARK: - Connection

    private func reconnectNow() {
        retryTask?.cancel(); retryTask = nil
        backoff.reset()
        open()
    }

    private func open() {
        teardownSocket()
        guard !stopped, !suspended, let base, let token, let url = APIClient.sessionSocketURL(base: base) else { return }
        connection = .connecting
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue(device.id, forHTTPHeaderField: "x-device-id")
        let s = makeSocket(request)
        socket = s
        consumer = Task { [weak self] in
            for await ev in s.events {
                guard let self, self.socket === s else { return }
                self.handle(ev)
            }
        }
        s.start()
    }

    private func teardownSocket() {
        consumer?.cancel(); consumer = nil
        pingTask?.cancel(); pingTask = nil
        livenessTask?.cancel(); livenessTask = nil
        socket?.close(); socket = nil
        retiring?.close(); retiring = nil
        greeted = false
        openedAt = nil
        pingSentAt = nil
    }

    private func scheduleRetry() {
        guard !stopped, !suspended else { return }
        let delay = backoff.take()
        retryTask?.cancel()
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.retryTask = nil
            self.open()
        }
    }

    /// Internal so tests can drive the state machine with a fake transport.
    func handle(_ event: SocketConnection.Event) {
        switch event {
        case .open:
            openedAt = SocketClock.localNow()
            clock.newConnection()
            if let d = try? encoder.encode(SessionClientMessage.hello(device: device)) { socket?.send(d) }
        case let .message(m):
            handle(m)
        case let .closed(code):
            closed(code: code)
        }
    }

    private func closed(code: Int?) {
        let lived = openedAt.map { (SocketClock.localNow() - $0) / 1000 }
        teardownSocket()
        connection = .disconnected
        backoff.connectionEnded(lived: lived)
        switch SocketCloseAction(code: code) {
        case .unauthorized:
            stopped = true
            retryTask?.cancel(); retryTask = nil
            onUnauthorized?()
        case .reconnect:
            scheduleRetry()
        }
    }

    private func handle(_ m: SessionServerMessage) {
        switch m {
        case let .session(s):
            clock.rough(serverTime: s.serverTime, localNow: SocketClock.localNow())
            let first = !greeted
            if first {
                // The server's answer to hello: this socket is in, the one it replaces can go.
                greeted = true
                retiring?.close(); retiring = nil
                connection = .connected
                startPings()
            }
            onSession?(s, first)
            if first {
                onConnected?()
                // Changes made while there was no connection were not heard: read everything again.
                if everConnected { for handlers in changeHandlers.values { for h in Array(handlers.values) { h() } } }
                everConnected = true
            }
        case let .devices(d):
            if d != devices { devices = d }
        case let .change(c):
            guard !isOwnChange(c.changeId) else { return }
            for h in Array((changeHandlers[c.topic] ?? [:]).values) { h() }
        case let .pong(serverTime):
            let local = SocketClock.localNow()
            lastPongAt = local
            if let sent = pingSentAt { clock.pong(serverTime: serverTime, sentAt: sent, localNow: local) }
            pingSentAt = nil
        case .error, .unknown:
            break
        }
    }

    @discardableResult
    private func send(_ m: SessionClientMessage) -> Bool {
        // The server takes nothing but hello until it has answered it.
        guard greeted, let socket, let d = try? encoder.encode(m) else { return false }
        socket.send(d)
        return true
    }

    private func ping() {
        pingSentAt = SocketClock.localNow()
        if !send(.ping) { pingSentAt = nil }
    }

    /// The server closes a connection that says nothing for 90 s; a ping also measures the clock.
    private func startPings() {
        pingTask?.cancel()
        pingTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            self?.ping()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(25))
                guard !Task.isCancelled else { return }
                self?.ping()
            }
        }
    }

    // MARK: - App lifecycle

    func foreground() {
        guard !stopped else { return }
        suspended = false
        guard connection == .connected else { reconnectNow(); return }
        // A socket kept through the background can be dead without knowing it: no pong, reopen.
        let sentAt = SocketClock.localNow()
        ping()
        livenessTask?.cancel()
        livenessTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, let self, self.lastPongAt < sentAt else { return }
            self.reconnectNow()
        }
    }

    func background() {
        // Keep the socket while audio plays; otherwise close cleanly instead of being frozen.
        guard !stopped, !playsHere() else { return }
        suspended = true
        retryTask?.cancel(); retryTask = nil
        teardownSocket()
        connection = .disconnected
    }
}

extension DeviceInfo {
    /// This install as the session knows it.
    init(_ identity: DeviceIdentity) {
        self.init(id: identity.id, name: identity.name, kind: Kind(rawValue: identity.kind.rawValue), canPlay: true)
    }
}

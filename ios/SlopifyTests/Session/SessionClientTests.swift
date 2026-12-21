import XCTest
@testable import Slopify

@MainActor
final class SessionClientTests: XCTestCase {
    private var sockets: FakeSockets!
    private var client: SessionClient!
    private var sessions: [(Session, Bool)] = []
    private let base = URL(string: "https://music.test/app")!

    override func setUp() async throws {
        let sockets = FakeSockets()
        self.sockets = sockets
        sessions = []
        client = SessionClient(device: thisPhone, followsAppLifecycle: false) { sockets.make($0) }
        client.onSession = { [weak self] s, fresh in self?.sessions.append((s, fresh)) }
    }

    override func tearDown() async throws { client.disconnect() }

    private func open(_ session: Session = makeSession()) async {
        let s = sockets.last
        s.emit(.open)
        s.emit(.session(session))
        await eventually { self.client.connection == .connected }
    }

    func testConnectsToTheSocketWithTheSignInHeaderAndSaysHello() async {
        client.connect(base: base, token: "tok")
        XCTAssertEqual(client.connection, .connecting)
        let s = sockets.last
        XCTAssertTrue(s.started)
        XCTAssertEqual(s.request.url?.absoluteString, "wss://music.test/app/api/v1/session/socket")
        XCTAssertEqual(s.request.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertNil(s.request.url?.query, "neither the token nor a ticket in the address")
        s.emit(.open)
        await eventually { !s.sent.isEmpty }
        XCTAssertEqual(s.sent, [.hello(device: thisPhone)])
        XCTAssertEqual(client.connection, .connecting, "not in until the server answers")
        s.emit(.session(makeSession(rev: 7)))
        await eventually { self.client.connection == .connected }
        XCTAssertEqual(sessions.map(\.0.rev), [7])
        XCTAssertEqual(sessions.map(\.1), [true], "the first session of a connection is marked")
        s.emit(.session(makeSession(rev: 8)))
        await eventually { self.sessions.count == 2 }
        XCTAssertEqual(sessions.map(\.1), [true, false])
    }

    func testPlainHttpUsesWs() {
        XCTAssertEqual(APIClient.sessionSocketURL(base: URL(string: "http://10.0.0.2:8100")!)?.absoluteString, "ws://10.0.0.2:8100/api/v1/session/socket")
    }

    func testTheSameServerAndTokenAgainIsANoOp() async {
        client.connect(base: base, token: "tok")
        await open()
        client.connect(base: base, token: "tok")
        XCTAssertEqual(sockets.all.count, 1)
        client.connect(base: base, token: "other")
        XCTAssertEqual(sockets.all.count, 2, "another sign-in connects anew")
        XCTAssertTrue(sockets.all[0].closed)
    }

    func testDevicesAreKept() async {
        client.connect(base: base, token: "tok")
        await open()
        let list = [ConnectedDevice(id: "me", name: "Test Phone", kind: .phone, canPlay: true, active: true),
                    ConnectedDevice(id: "web1", name: "Browser", kind: .web, canPlay: true, active: false)]
        sockets.last.emit(.devices(list))
        await eventually { self.client.devices == list }
    }

    func testReportsGoOutOnlyOnceTheServerHasAnswered() async {
        client.connect(base: base, token: "tok")
        let state = SessionClientMessage.State(entryId: "e-a", positionMs: 1500, playing: true, controlSeq: 3)
        XCTAssertFalse(client.report(state), "not connected: the caller reports by request")
        sockets.last.emit(.open)
        await eventually { !self.sockets.last.sent.isEmpty }
        XCTAssertFalse(client.report(state), "hello not answered yet")
        await open()
        XCTAssertTrue(client.report(state))
        XCTAssertEqual(sockets.last.reports, [state])
    }

    func testChangesFanOutByTopicAndOwnEchoesAreIgnored() async {
        var likes = 0, playlists = 0
        client.isOwnChange = { $0 == "mine" }
        client.onChange("likes") { likes += 1 }
        let stop = client.onChange("playlists") { playlists += 1 }
        client.connect(base: base, token: "tok")
        await open()
        let s = sockets.last
        s.emit(.change(.init(topic: "likes", changeId: nil)))
        s.emit(.change(.init(topic: "likes", changeId: "someone-else")))
        s.emit(.change(.init(topic: "likes", changeId: "mine")))
        s.emit(.change(.init(topic: "playlists", changeId: nil)))
        s.emit(.change(.init(topic: "never-heard-of", changeId: nil)))
        await eventually { likes == 2 && playlists == 1 }
        stop()
        s.emit(.change(.init(topic: "playlists", changeId: nil)))
        s.emit(.change(.init(topic: "likes", changeId: nil)))
        await eventually { likes == 3 }
        XCTAssertEqual(playlists, 1, "unsubscribed")
    }

    func testAfterAReconnectEverythingIsReadAgainButNotOnTheFirstConnect() async {
        var likes = 0
        client.onChange("likes") { likes += 1 }
        client.connect(base: base, token: "tok")
        await open()
        XCTAssertEqual(likes, 0)
        sockets.last.emit(.closed(code: nil))
        await eventually { self.client.connection == .disconnected }
        await eventually(4) { self.sockets.all.count == 2 }   // retried after 1 s
        await open()
        XCTAssertEqual(likes, 1, "changes made while it was down were not heard")
    }

    func testARefusedSignInStopsAndSaysSo() async {
        var refused = 0
        client.onUnauthorized = { refused += 1 }
        client.connect(base: base, token: "tok")
        sockets.last.emit(.open)
        sockets.last.emit(.closed(code: 4401))
        await eventually { refused == 1 }
        XCTAssertEqual(client.connection, .disconnected)
        try? await Task.sleep(for: .milliseconds(1300))
        XCTAssertEqual(sockets.all.count, 1, "no retry")
        client.connect(base: base, token: "tok")
        XCTAssertEqual(sockets.all.count, 2, "asked again after a new sign-in")
    }

    func testAMoveKeepsTheOldSocketUntilTheNewOneIsAnswered() async {
        client.connect(base: base, token: "tok")
        await open()
        let old = sockets.last
        let home = URL(string: "http://192.168.1.5:8100")!
        client.move(to: home)
        XCTAssertEqual(sockets.all.count, 2)
        XCTAssertEqual(sockets.last.request.url?.host, "192.168.1.5")
        XCTAssertFalse(old.closed, "make before break: the server must not count this device as gone")
        sockets.last.emit(.open)
        await eventually { !self.sockets.last.sent.isEmpty }
        XCTAssertFalse(old.closed)
        sockets.last.emit(.session(makeSession(rev: 2)))
        await eventually { old.closed }
        XCTAssertEqual(client.connection, .connected)
        client.move(to: home)
        XCTAssertEqual(sockets.all.count, 2, "the same address again is a no-op")
    }

    func testBackgroundClosesUnlessThisPhonePlaysAndForegroundReopens() async {
        var playing = true
        client.playsHere = { playing }
        client.connect(base: base, token: "tok")
        await open()
        client.background()
        XCTAssertEqual(client.connection, .connected, "kept while audio plays")
        playing = false
        client.background()
        XCTAssertEqual(client.connection, .disconnected)
        XCTAssertTrue(sockets.last.closed)
        XCTAssertTrue(client.suspended)
        client.connect(base: base, token: "tok")
        XCTAssertEqual(sockets.all.count, 1, "the app's start does not reopen a suspended socket in the background")
        client.foreground()
        XCTAssertEqual(sockets.all.count, 2)
    }

    func testPlayOnTheLockScreenWakesASuspendedSocket() async {
        client.connect(base: base, token: "tok")
        await open()
        client.background()
        XCTAssertEqual(sockets.all.count, 1)
        client.wake()
        XCTAssertEqual(sockets.all.count, 2)
        XCTAssertFalse(client.suspended)
    }

    func testForegroundPingsAndASocketThatDoesNotAnswerIsReopened() async {
        client.playsHere = { true }
        client.connect(base: base, token: "tok")
        await open()
        client.background()
        client.foreground()
        await eventually { self.sockets.last.sent.contains(.ping) }
        XCTAssertEqual(sockets.all.count, 1)
        await eventually(6) { self.sockets.all.count == 2 }   // no pong within 4 s
    }

    func testAPongKeepsTheSocketAndSetsTheClock() async {
        client.playsHere = { true }
        client.connect(base: base, token: "tok")
        await open()
        client.foreground()
        await eventually { self.sockets.last.sent.contains(.ping) }
        let ahead = SocketClock.localNow() + 60_000
        sockets.last.emit(.pong(serverTime: ahead))
        await eventually { abs(self.client.serverNow() - SocketClock.localNow() - 60_000) < 1000 }
        try? await Task.sleep(for: .milliseconds(4300))
        XCTAssertEqual(sockets.all.count, 1, "it answered: left alone")
    }

    func testDisconnectForgetsEverything() async {
        client.connect(base: base, token: "tok")
        await open()
        sockets.last.emit(.devices([ConnectedDevice(id: "me", name: "Test Phone", kind: .phone, canPlay: true, active: false)]))
        await eventually { !self.client.devices.isEmpty }
        client.disconnect()
        XCTAssertEqual(client.connection, .disconnected)
        XCTAssertTrue(client.devices.isEmpty)
        XCTAssertTrue(sockets.last.closed)
        try? await Task.sleep(for: .milliseconds(1200))
        XCTAssertEqual(sockets.all.count, 1, "no retry after a wanted close")
    }
}

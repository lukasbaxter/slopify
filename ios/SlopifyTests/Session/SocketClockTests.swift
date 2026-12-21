import XCTest
@testable import Slopify

final class SocketClockTests: XCTestCase {
    func testAPongSetsTheOffsetFromTheMiddleOfTheRoundTrip() {
        var c = SocketClock()
        // Sent at 1000, back at 1100 (50 ms each way); the server's clock said 5050.
        c.pong(serverTime: 5050, sentAt: 1000, localNow: 1100)
        XCTAssertEqual(c.offset, 4000)
        XCTAssertEqual(c.serverNow(localNow: 2000), 6000)
    }

    func testASlowRoundTripDoesNotDragTheOffset() {
        var c = SocketClock()
        c.pong(serverTime: 5050, sentAt: 1000, localNow: 1100)
        c.pong(serverTime: 9999, sentAt: 2000, localNow: 2900)
        XCTAssertEqual(c.offset, 4000, "900 ms round trip: ignored")
        c.pong(serverTime: 7020, sentAt: 3000, localNow: 3040)
        XCTAssertEqual(c.offset, 4000, "a shorter trip wins")
        XCTAssertEqual(c.bestRtt, 40)
    }

    func testASessionGivesARoughOffsetOnlyUntilTheFirstPong() {
        var c = SocketClock()
        c.rough(serverTime: 9000, localNow: 1000)
        XCTAssertEqual(c.offset, 8000)
        c.rough(serverTime: 9999, localNow: 1000)
        XCTAssertEqual(c.offset, 8000, "kept")
        c.pong(serverTime: 9010, sentAt: 1000, localNow: 1020)
        XCTAssertEqual(c.offset, 8000)
    }

    func testANewConnectionMeasuresAgain() {
        var c = SocketClock()
        c.pong(serverTime: 5005, sentAt: 1000, localNow: 1010)
        c.newConnection()
        c.pong(serverTime: 7250, sentAt: 2000, localNow: 2500)
        XCTAssertEqual(c.offset, 5000, "the new path's first sample counts, slow as it is")
    }

    func testPositionRunsOnTheServersClockWhilePlayingAndStopsAtTheEnd() {
        var c = SocketClock()
        c.pong(serverTime: 5000, sentAt: 1000, localNow: 1000)   // server = local + 4000
        var s = makeSession(["a"], playing: true, positionMs: 10_000, at: 5000)
        XCTAssertEqual(c.position(of: s, localNow: 1000), 10_000)
        XCTAssertEqual(c.position(of: s, localNow: 3500), 12_500)
        XCTAssertEqual(c.position(of: s, localNow: 900_000), 200_000, "never past the end")
        XCTAssertEqual(c.position(of: s, localNow: 500), 10_000, "never before where it was")
        s.playing = false
        XCTAssertEqual(c.position(of: s, localNow: 3500), 10_000, "paused: it stays")
        s.current = nil
        XCTAssertEqual(c.position(of: s, localNow: 3500), 0)
    }
}

import XCTest
@testable import Slopify

final class SocketBackoffTests: XCTestCase {
    func testDoublesFromOneSecondUpToTwenty() {
        var b = SocketBackoff()
        XCTAssertEqual((0..<7).map { _ in b.take() }, [1, 2, 4, 8, 16, 20, 20])
    }

    func testOnlyAConnectionThatLivedEarnsAQuickRetry() {
        var b = SocketBackoff()
        _ = b.take(); _ = b.take()
        b.connectionEnded(lived: nil)
        XCTAssertEqual(b.take(), 4, "never opened: keeps doubling")
        b.connectionEnded(lived: 2)
        XCTAssertEqual(b.take(), 8, "died at once: keeps doubling")
        b.connectionEnded(lived: 6)
        XCTAssertEqual(b.take(), 1)
    }

    func testOnlyTheServersRefusalStopsTheClient() {
        XCTAssertEqual(SocketCloseAction(code: 4401), .unauthorized)
        XCTAssertEqual(SocketCloseAction(code: 1006), .reconnect)
        XCTAssertEqual(SocketCloseAction(code: 1000), .reconnect)
        XCTAssertEqual(SocketCloseAction(code: nil), .reconnect)
    }
}

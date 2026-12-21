import Foundation

/// An estimate of the server's clock, so a position the session gives ("it was at 61 s at
/// server time T") can be moved forward to now on this device. All times epoch ms.
struct SocketClock: Equatable, Sendable {
    /// server = local + offset. nil until the first session or pong.
    private(set) var offset: Double?
    private(set) var bestRtt: Double = .infinity

    static func localNow() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// A ping came back. `sentAt` is our clock when it left. The shortest round trips win, so
    /// one slow sample does not drag the offset.
    mutating func pong(serverTime: Double, sentAt: Double, localNow: Double) {
        let rtt = localNow - sentAt
        guard rtt >= 0, rtt <= bestRtt + 15 else { return }
        bestRtt = min(bestRtt, rtt)
        offset = serverTime - (sentAt + rtt / 2)
    }

    /// A session carries the server's clock too, without a round trip to measure: good enough
    /// until the first pong, never used after.
    mutating func rough(serverTime: Double, localNow: Double) {
        guard offset == nil else { return }
        offset = serverTime - localNow
    }

    /// A new connection may be a new path (home, mobile data): measure again from scratch,
    /// keeping the offset until the first pong on it.
    mutating func newConnection() { bestRtt = .infinity }

    func serverNow(localNow: Double) -> Double { localNow + (offset ?? 0) }

    /// Where the session's current song is now, in ms, going by the session alone.
    func position(of s: Session, localNow: Double) -> Double {
        guard let current = s.current else { return 0 }
        let p = s.playing ? Double(s.positionMs) + max(0, serverNow(localNow: localNow) - s.at) : Double(s.positionMs)
        let length = Double(current.track.durationMs)
        return max(0, length > 0 ? min(p, length) : p)
    }
}

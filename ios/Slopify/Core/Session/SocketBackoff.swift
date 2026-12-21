import Foundation

/// Reconnect delay: 1 s, doubling per failure, at most 20 s; back to 1 s when the previous
/// connection lived longer than 5 s.
struct SocketBackoff: Equatable, Sendable {
    static let initial: TimeInterval = 1
    static let maximum: TimeInterval = 20
    static let livedLongEnough: TimeInterval = 5

    private(set) var next: TimeInterval = SocketBackoff.initial

    mutating func reset() { next = Self.initial }

    /// A connection ended. `lived` is nil when it never opened, so a server refusing us right
    /// away keeps doubling instead of looping every second.
    mutating func connectionEnded(lived: TimeInterval?) {
        if let lived, lived > Self.livedLongEnough { reset() }
    }

    /// Delay for the reconnect about to be scheduled; doubles the following one.
    mutating func take() -> TimeInterval {
        let d = next
        next = min(next * 2, Self.maximum)
        return d
    }
}

/// What to do when the socket closes.
enum SocketCloseAction: Equatable, Sendable {
    /// Normal path: reconnect with backoff.
    case reconnect
    /// 4401: the server does not take this sign-in (signed out elsewhere, or the password has
    /// to be changed first). Stop; the app finds out which with an ordinary request.
    case unauthorized

    init(code: Int?) {
        self = code == 4401 ? .unauthorized : .reconnect
    }
}

import SwiftUI

/// The one thing Design asks of the player: put these songs in the queue. A track row's
/// swipe-right calls it. Rows never play or navigate by themselves, and whether a row is the
/// current song is passed in by the screen (`TrackRow.isCurrent`, `isPlaying`), so nothing
/// else of the player reaches into Design.
///
/// The player step makes its player conform and the root installs it:
///
///     .environment(\.queueing, app.player)
///
/// Without one (previews, tests, signed out) the swipe is off.
@MainActor
protocol Queueing: AnyObject {
    /// Adds to the end of the queue (the session's `queueAdd` intent, `where: end`).
    func addToQueue(_ tracks: [Track])
}

private struct QueueingKey: EnvironmentKey {
    static let defaultValue: (any Queueing)? = nil
}

extension EnvironmentValues {
    /// The player as Design sees it. Nil: no swipe to queue.
    var queueing: (any Queueing)? {
        get { self[QueueingKey.self] }
        set { self[QueueingKey.self] = newValue }
    }
}

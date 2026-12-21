import Foundation

/// Tickets for media addresses. An AVPlayer item or a background download cannot send the
/// Authorization header, so its address carries "?t=<ticket>": it opens only the media routes,
/// ends after a day and dies with the sign-in. Never the token.
///
/// One ticket is kept and handed out until it has less than an hour left; then the next
/// caller gets a new one. Callers at the same time share one request.
@MainActor
final class MediaTickets {
    /// Renew when less than this is left, in ms. An address made now must outlive a long song.
    static let renewBefore: Double = 3_600_000

    private let fetch: () async throws -> CreateStreamTicketResponse
    private var kept: CreateStreamTicketResponse?
    private var renewing: Task<CreateStreamTicketResponse, Error>?
    /// Goes up on `reset`, so a request that was under way for the last sign-in is not kept.
    private var generation = 0
    /// Now in ms since 1970 (tests move it).
    var now: () -> Double = { Date().timeIntervalSince1970 * 1000 }

    init(fetch: @escaping () async throws -> CreateStreamTicketResponse) {
        self.fetch = fetch
    }

    /// The kept ticket while it is still fresh enough to hand out, without asking the server.
    var current: String? {
        guard let kept, kept.expiresAt - now() > Self.renewBefore else { return nil }
        return kept.ticket
    }

    /// A ticket with at least an hour left.
    func ticket() async throws -> String {
        if let current { return current }
        if let renewing { return try await renewing.value.ticket }
        let generation = generation
        let task = Task { try await fetch() }
        renewing = task
        defer { if self.generation == generation { renewing = nil } }
        let got = try await task.value
        if self.generation == generation { kept = got }
        return got.ticket
    }

    /// Signed out, or signed in as someone else: the ticket is theirs no longer.
    func reset() {
        generation += 1
        kept = nil
        renewing = nil
    }
}

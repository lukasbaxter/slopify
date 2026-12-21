import Foundation

/// The songs a person hid ("Exclude from your taste profile"): the server leaves them out of
/// mixes, stations and autoplay. Kept whole (ids only) so the track menu knows without asking,
/// and changed here first so it answers at once.
@MainActor @Observable
final class HiddenTracks {
    /// Track id -> when it was hidden.
    private(set) var tracks: [String: Timestamp] = [:]

    @ObservationIgnored private weak var api: APIClient?

    func attach(_ api: APIClient) { self.api = api }

    func isHidden(_ id: String) -> Bool { tracks[id] != nil }

    /// Reads them again: at start, and when the socket says "hidden" changed elsewhere.
    func refresh() async {
        guard let api, let got = try? await api.call(Routes.hiddenTrackIds) else { return }
        tracks = got
    }

    /// Signed out: the next account must not see these.
    func reset() { tracks = [:] }

    /// Optimistic: shown at once, rolled back and rethrown when the server says no.
    func set(_ id: String, hidden: Bool) async throws {
        guard let api else { throw APIError.offline }
        let was = tracks[id]
        guard (was != nil) != hidden else { return }
        tracks[id] = hidden ? .now : nil
        do {
            if hidden { _ = try await api.call(Routes.hideTrack, params: .init(id: id)) }
            else { _ = try await api.call(Routes.unhideTrack, params: .init(id: id)) }
        } catch {
            tracks[id] = was
            throw error
        }
    }
}

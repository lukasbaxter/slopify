import Foundation

/// The account's playlists as a list (name, cover, count), for everything that offers "Add to
/// playlist", and the two things a menu does with them: make one, add songs to one. A
/// playlist's own page reads its songs itself.
@MainActor @Observable
final class Playlists {
    private(set) var list: [PlaylistSummary] = []
    /// True once they came back from the server in this run.
    private(set) var loaded = false
    /// Goes up for a playlist whose songs changed here: its open page reloads.
    private(set) var revision: [String: Int] = [:]

    @ObservationIgnored private weak var api: APIClient?
    /// The "Already added" question (song, playlist, whether to offer "Do this for all").
    /// The root wires it to the dialog; tests answer it.
    @ObservationIgnored var askDuplicate: (_ song: Track, _ playlist: PlaylistSummary, _ showAll: Bool) async -> PlaylistAdd.Answer = { _, _, _ in .init(add: true, forAll: true) }

    func attach(_ api: APIClient) { self.api = api }

    /// Signed out: the next account must not see these.
    func reset() { list = []; loaded = false; revision = [:] }

    /// Reads them again: at start, and when the socket says "playlists" changed elsewhere.
    func refresh() async {
        guard let api, let got = try? await api.call(Routes.playlists) else { return }
        if got != list { list = got }
        loaded = true
    }

    /// Makes a playlist, with these songs in it.
    func create(name: String, tracks: [Track] = []) async throws -> PlaylistSummary {
        guard let api else { throw APIError.offline }
        let made = try await api.call(Routes.createPlaylist, body: .init(name: name, trackIds: tracks.isEmpty ? nil : tracks.map(\.id)))
        await refresh()
        return made
    }

    /// The one way every "Add to playlist" goes: asks about each song that is already there
    /// (or twice in `tracks`), then one request with what is kept. Answers how many were
    /// added and how many skipped (`PlaylistAdd.toast` words it).
    func add(_ tracks: [Track], to p: PlaylistSummary) async throws -> (added: Int, skipped: Int) {
        guard let api, !tracks.isEmpty else { throw APIError.offline }
        let ids = tracks.map(\.id)
        let existing = Set(try await api.call(Routes.playlistContains, params: .init(id: p.id), body: .init(trackIds: ids)).ids)
        let dup = PlaylistAdd.duplicates(ids, existing: existing)
        let ask = askDuplicate
        let (kept, skipped) = await PlaylistAdd.resolve(ids, duplicates: dup) { i, left in await ask(tracks[i], p, left > 1) }
        if !kept.isEmpty {
            _ = try await api.call(Routes.addPlaylistItems, params: .init(id: p.id), body: .init(trackIds: kept))
            revision[p.id, default: 0] += 1
            await refresh()
        }
        return (kept.count, skipped)
    }
}

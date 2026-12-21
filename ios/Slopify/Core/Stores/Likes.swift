import Foundation

/// Liked songs, saved albums, followed artists. Kept whole (ids only), so a heart can be drawn
/// anywhere without asking, and changed here first so it answers at once.
@MainActor @Observable
final class Likes {
    enum Kind: Sendable { case track, album, artist }

    /// Track id -> when it was liked.
    private(set) var tracks: [String: Timestamp] = [:]
    private(set) var albums: Set<String> = []
    private(set) var artists: Set<String> = []
    /// True once the liked tracks came back from the server in this run (a heart showing
    /// "not liked" before that may just be unknown).
    private(set) var loaded = false

    @ObservationIgnored private weak var api: APIClient?

    func attach(_ api: APIClient) { self.api = api }

    func isLiked(_ id: String, kind: Kind = .track) -> Bool {
        switch kind {
        case .track: tracks[id] != nil
        case .album: albums.contains(id)
        case .artist: artists.contains(id)
        }
    }

    /// Reads all three again: at start, and when the socket says "likes" changed elsewhere.
    func refresh() async {
        guard let api else { return }
        if let m = try? await api.call(Routes.likedTrackIds) { tracks = m; loaded = true }
        if let a = try? await api.call(Routes.savedAlbums) { albums = Set(a.map(\.album.id)) }
        if let a = try? await api.call(Routes.followedArtists) { artists = Set(a.map(\.artist.id)) }
    }

    /// Signed out: the next account must not see these hearts.
    func reset() { tracks = [:]; albums = []; artists = []; loaded = false }

    /// Flips a like. The server's error comes back after the heart flipped back.
    func toggle(_ id: String, kind: Kind = .track) async throws {
        try await set(id, kind: kind, liked: !isLiked(id, kind: kind))
    }

    /// Optimistic: shown at once, rolled back and rethrown when the server says no.
    /// No-op when already in that state.
    func set(_ id: String, kind: Kind = .track, liked: Bool) async throws {
        guard let api else { throw APIError.offline }
        let was = isLiked(id, kind: kind), wasAt = tracks[id]
        guard was != liked else { return }
        apply(id, kind: kind, liked: liked, at: nil)
        do {
            switch (kind, liked) {
            case (.track, true): _ = try await api.call(Routes.likeTrack, params: .init(id: id))
            case (.track, false): _ = try await api.call(Routes.unlikeTrack, params: .init(id: id))
            case (.album, true): _ = try await api.call(Routes.saveAlbum, params: .init(id: id))
            case (.album, false): _ = try await api.call(Routes.unsaveAlbum, params: .init(id: id))
            case (.artist, true): _ = try await api.call(Routes.followArtist, params: .init(id: id))
            case (.artist, false): _ = try await api.call(Routes.unfollowArtist, params: .init(id: id))
            }
        } catch {
            apply(id, kind: kind, liked: was, at: wasAt)
            throw error
        }
    }

    private func apply(_ id: String, kind: Kind, liked: Bool, at: Timestamp?) {
        switch kind {
        case .track: tracks[id] = liked ? (at ?? .now) : nil
        case .album: if liked { albums.insert(id) } else { albums.remove(id) }
        case .artist: if liked { artists.insert(id) } else { artists.remove(id) }
        }
    }
}

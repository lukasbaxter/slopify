import SwiftUI

/// What picture to show. Every picture of the server is one thing now: an art id (`Track.art`,
/// `Album.art`, `Artist.backdrop`, `PlaylistSummary.art`, `User.avatar`, a mix's or a folder's
/// `art`), fetched from the public `/art/{id}` at the size wanted. The id is the picture's
/// hash, so a changed cover is a new id and nothing needs a cache-buster.
enum CoverSource: Hashable, Sendable {
    /// A picture of the server by its id; nil shows the placeholder.
    case art(String?)
    /// Any absolute URL (a picture from somewhere else).
    case url(URL?)

    init(_ a: Album) { self = .art(a.art) }
    init(_ a: AlbumSummary) { self = .art(a.art) }
    init(_ t: Track) { self = .art(t.art) }
    init(_ p: Playlist) { self = .art(p.art) }
    init(_ p: PlaylistSummary) { self = .art(p.art) }
    init(_ a: Artist) { self = .art(a.art) }
    init(_ a: ArtistSummary) { self = .art(a.art) }
    init(_ m: Mix) { self = .art(m.art) }
    init(_ f: LibraryFolder) { self = .art(f.art) }
    init(_ u: User) { self = .art(u.avatar) }

    /// `size` in pixels (callers pass points x display scale). Nil without an API client or a picture.
    @MainActor
    func url(_ api: APIClient?, size: Int) -> URL? {
        switch self {
        case .url(let u): u
        case .art(let id): api?.artURL(id, size: size)
        }
    }
}

private struct APIClientKey: EnvironmentKey {
    static let defaultValue: APIClient? = nil
}

extension EnvironmentValues {
    /// The signed-in API client, for image URLs. The shell sets it: `.environment(\.apiClient, account.api)`.
    var apiClient: APIClient? {
        get { self[APIClientKey.self] }
        set { self[APIClientKey.self] = newValue }
    }
}

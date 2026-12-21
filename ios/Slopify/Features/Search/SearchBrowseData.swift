import Foundation

/// What the Browse state paints: the genre tiles, the Made For You row and the covers of the
/// "Start browsing" tiles. Painted from the local copy first, then refreshed. Kept per server
/// and account so two accounts never share tiles.
@MainActor @Observable
final class SearchBrowseData {
    typealias Genre = ListGenresResponseItem

    struct Saved: Codable, Equatable {
        var genres: [Genre]?
        /// Picture of the artist played most, else of the library's first artist.
        var madeForYouCover: String?
        /// Cover of the album added last.
        var newReleasesCover: String?
        /// The Made For You row.
        var made: [Mix]?
    }

    private(set) var saved = Saved()
    @ObservationIgnored private var key: String?
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    var genres: [Genre]? { saved.genres }
    var made: [Mix] { saved.made ?? [] }

    static func storageKey(server: String, userId: String) -> String { "slopify.browse.\(server).\(userId)" }
    static func storageKey(account: Account) -> String? {
        guard let user = account.user, let main = account.saved?.main else { return nil }
        return storageKey(server: main, userId: user.id)
    }

    func use(key: String?) {
        guard key != self.key else { return }
        self.key = key
        saved = key.flatMap { defaults.data(forKey: $0) }.flatMap { try? JSONDecoder().decode(Saved.self, from: $0) } ?? Saved()
    }

    private func persist() {
        guard let key, let d = try? JSONEncoder().encode(saved) else { return }
        defaults.set(d, forKey: key)
    }

    /// The genre tiles alone (a genre page needs only them, for its colour and counts).
    func refreshGenres(api: APIClient) async {
        guard let g = try? await api.call(Routes.genres), !Task.isCancelled else { return }
        saved.genres = g
        persist()
    }

    /// Tiles and the start tiles' covers. A part that fails keeps its kept copy.
    func refresh(api: APIClient) async {
        async let genres: Void = refreshGenres(api: api)
        if let home = try? await api.call(Routes.home) {
            if let cover = home.newestAlbums.first?.art { saved.newReleasesCover = cover }
            // The artists of a song's credits carry no picture: the top one is asked for.
            var art: String?
            if let top = SearchLogic.topArtistIds(home.topTracks).first {
                art = (try? await api.call(Routes.artist, params: .init(id: top)))?.art
            }
            if art == nil { art = (try? await api.call(Routes.artists, query: .init(limit: 1)))?.items.first?.art }
            if let art { saved.madeForYouCover = art }
        }
        await genres
        persist()
    }

    /// The Made For You row, on its own: the server may take a while to make it the first time,
    /// and the tiles must not wait for it. A failure keeps the kept row.
    func refreshMade(api: APIClient) async {
        guard let m = try? await api.call(Routes.made, query: .init(tzOffset: SearchLogic.tzOffset)), !Task.isCancelled else { return }
        saved.made = m
        persist()
    }

    /// The colour a genre's tile has, the same on its page. Nil for a genre the list does not have.
    nonisolated static func tileColor(genre: String, genres: [Genre]?) -> RGB? {
        guard let i = genres?.firstIndex(where: { $0.name == genre }) else { return nil }
        return SearchLogic.tileColor(i)
    }
}

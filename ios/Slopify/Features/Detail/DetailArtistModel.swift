import Foundation

/// Artist page data: the artist with their albums, the songs they are credited on, and how
/// often this account played them. Paints the kept copy, then refreshes.
@MainActor @Observable
final class DetailArtistModel {
    let id: String
    private(set) var artist: Artist?
    /// In popular order.
    private(set) var tracks: [Track] = []
    /// Every song they are credited on (the page holds the first 200).
    private(set) var total = 0
    /// Track id -> this account's plays in the last weeks.
    private(set) var plays: [String: Int] = [:]
    private(set) var loading = true
    private(set) var sampled: RGB?

    private let cache: DetailCache

    init(id: String, cache: DetailCache = DetailCache()) { self.id = id; self.cache = cache }

    var hero: RGB { ColorMath.detailHero(sampled: sampled, isArtist: true) }
    /// A wide picture of their own, else their portrait; neither: a flat hero.
    var hasBanner: Bool { artist?.backdrop != nil || artist?.art != nil }
    var entries: [DetailLogic.Entry] { DetailLogic.entries(artist?.albums ?? []) }

    /// What is kept of an artist page.
    struct Page: Codable {
        var artist: Artist
        var tracks: [Track]
        var total: Int
        var plays: [String: Int]
    }

    func load(api: APIClient, scope: String?) async {
        let key = "ar.\(id)"
        if artist == nil, let kept: Page = cache.load(key, scope: scope) {
            apply(kept)
            await sampleColour(api: api)
        }
        do {
            async let a = api.call(Routes.artist, params: .init(id: id))
            async let t = api.call(Routes.artistTracks, params: .init(id: id), query: .init(limit: 200))
            // Only orders the list: the page is whole without it.
            async let home = try? api.call(Routes.home)
            let (artist, songs) = try await (a, t)
            var counts = plays
            if let top = await home?.topTracks { counts = Dictionary(top.map { ($0.track.id, $0.plays) }, uniquingKeysWith: max) }
            let page = Page(artist: artist, tracks: songs.items, total: songs.total, plays: counts)
            apply(page)
            cache.save(page, key, scope: scope)
            await sampleColour(api: api)
        } catch {
            loading = false
        }
    }

    private func apply(_ p: Page) {
        artist = p.artist; total = p.total; plays = p.plays
        tracks = DetailLogic.popularOrder(p.tracks, plays: p.plays)
        loading = false
    }

    private func sampleColour(api: APIClient) async {
        guard let url = api.artURL(artist?.art, size: 160) else { return }
        if let c = await ArtworkColor.shared.vibrant(url) { sampled = c }
    }
}

import Foundation

/// Album page data: paint the kept copy, then refresh.
@MainActor @Observable
final class DetailAlbumModel {
    let id: String
    private(set) var album: Album?
    /// The album artist's picture for the owner line. Credits carry no picture, so the artist
    /// is asked for; `ownerKnown` once the answer (or a kept one) is in.
    private(set) var ownerArt: String?
    private(set) var ownerKnown = false
    private(set) var loading = true
    private(set) var loadFailed = false
    private(set) var failedOffline = false
    /// The cover's vibrant colour (raw), once sampled.
    private(set) var sampled: RGB?

    private let cache: DetailCache

    init(id: String, cache: DetailCache = DetailCache()) { self.id = id; self.cache = cache }

    var tracks: [Track] { album?.tracks ?? [] }
    var hero: RGB { ColorMath.detailHero(sampled: sampled) }

    /// What is kept of an album page.
    struct Page: Codable {
        var album: Album
        var ownerArt: String?
    }

    func load(api: APIClient, scope: String?) async {
        let key = "al.\(id)"
        if album == nil, let kept: Page = cache.load(key, scope: scope) {
            album = kept.album; ownerArt = kept.ownerArt; ownerKnown = true; loading = false
            await sampleColour(api: api)
        }
        let hadKept = album != nil
        do {
            let a = try await api.call(Routes.album, params: .init(id: id))
            album = a; loading = false; loadFailed = false
            cache.save(Page(album: a, ownerArt: ownerArt), key, scope: scope)
            async let colour: Void = sampleColour(api: api)
            if let owner = try? await api.call(Routes.artist, params: .init(id: a.artist.id)) {
                ownerArt = owner.art
                cache.save(Page(album: a, ownerArt: ownerArt), key, scope: scope)
            }
            ownerKnown = true
            await colour
        } catch {
            loading = false
            loadFailed = !hadKept
            failedOffline = (error as? APIError) == .offline
            ownerKnown = true
        }
    }

    private func sampleColour(api: APIClient) async {
        guard let url = api.artURL(album?.art, size: 160) else { return }
        if let c = await ArtworkColor.shared.vibrant(url) { sampled = c }
    }

    /// The placeholder note under an empty list.
    var emptyNote: String? {
        guard tracks.isEmpty, !loading else { return nil }
        if loadFailed { return failedOffline ? L("Not available offline. Open it once with a connection, or download it.") : L("Couldn’t load this — try again.") }
        return L("This album is empty.")
    }
}

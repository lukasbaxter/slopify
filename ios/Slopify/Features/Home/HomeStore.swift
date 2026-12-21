import Foundation

/// What Home shows, kept between visits (UI.md 6.1.3, 6.0.15): every list paints from its kept
/// copy first, all sources are asked again in parallel behind it, failures are silent (the
/// section keeps what it had or stays hidden). All of it is the account's real history, nothing
/// sampled. One per app (`AppModel.home`); switching accounts empties it.
@MainActor @Observable
final class HomeStore {
    struct Snapshot: Codable, Sendable {
        /// The albums, playlists and artists last picked and played from, newest first.
        var recents: [HomeShortcut] = []
        var topTracks: [GetHomeResponse.TopTrack] = []
        /// Whoever was played last, newest first.
        var recentArtists: [ArtistRef] = []
        var dailyMixes: [Mix] = []
        var topMixes: [Mix] = []
        var topYears: [ListTopSongsYearsResponseItem] = []
        /// The library's albums and artists: the "Show all" grids, a new account's shortcuts,
        /// and the artists' pictures.
        var albums: [AlbumSummary] = []
        var artists: [ArtistSummary] = []
        /// Pictures of artists the library list did not have, asked for one by one.
        var foundArt: [String: String] = [:]
    }

    private(set) var data = Snapshot() { didSet { derive() } }
    /// The whole ranking, most played first: Show all lists it, Home's shelf the first 16.
    private(set) var topArtists: [ArtistRef] = []
    private(set) var loadedAt: Date?

    @ObservationIgnored private var key: String?
    @ObservationIgnored private var inflight: Task<Void, Never>?
    @ObservationIgnored private var catalogLoaded = false
    @ObservationIgnored private var artAsked = Set<String>()
    @ObservationIgnored private var libraryArt: [String: String] = [:]
    @ObservationIgnored private var stops: [() -> Void] = []
    @ObservationIgnored private var again: Task<Void, Never>?
    /// Where kept copies live; nil keeps nothing (tests).
    @ObservationIgnored var cacheDir: URL? = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
        .appendingPathComponent("slopify-home", isDirectory: true)
    /// A play is announced to every device: ask again at most this often, seconds.
    @ObservationIgnored var playsPause: Double = 5

    init() {}

    // MARK: Derived

    private func derive() {
        let ranked = HomeLogic.rankTopArtists(data.topTracks)
        if ranked != topArtists { topArtists = ranked }
        libraryArt = Dictionary(data.artists.compactMap { a in a.art.map { (a.id, $0) } }, uniquingKeysWith: { a, _ in a })
    }

    func shortcuts(playlists: [PlaylistSummary]) -> [HomeLogic.Shortcut] {
        HomeLogic.shortcuts(recents: data.recents, playlists: playlists, albums: data.albums)
    }

    func sections(_ filter: HomeLogic.Filter) -> [HomeLogic.Section] {
        HomeLogic.sections(filter: filter, counts: .init(
            mixes: data.dailyMixes.count, topMixes: data.topMixes.count, years: data.topYears.count,
            recentArtists: data.recentArtists.count, topArtists: topArtists.count))
    }

    /// An artist's picture. Shelves get their artists out of songs' credits, which carry none.
    func art(artist id: String) -> String? { libraryArt[id] ?? data.foundArt[id] }

    func name(artist id: String) -> String? {
        topArtists.first { $0.id == id }?.name ?? data.recentArtists.first { $0.id == id }?.name ?? data.artists.first { $0.id == id }?.name
    }

    /// A mix Home already has (its tile was just tapped), so its page has a header at once.
    func mix(_ id: String) -> Mix? { (data.dailyMixes + data.topMixes).first { $0.id == id } }

    /// Where a Daily Mix stands on Home; -1 when it is not there.
    func place(ofDaily id: String) -> Int { data.dailyMixes.firstIndex { $0.id == id } ?? -1 }

    /// A mix as its tile and its page show it, the same on both.
    func made(_ mix: Mix) -> HomeLogic.Made {
        HomeLogic.made(mix, place: place(ofDaily: mix.id), artistPicture: HomeLogic.dailySeed(mix.id).flatMap { art(artist: $0) })
    }

    // MARK: Loading

    /// Switch to this account's kept copy (no-op when already on it).
    func use(key: String?) {
        guard key != self.key else { return }
        clear()
        self.key = key
        if let k = key, let url = fileURL(k), let d = try? Data(contentsOf: url),
           let snap = try? JSONDecoder().decode(Snapshot.self, from: d) { data = snap }
    }

    /// Signed out: nothing of the last account stays.
    func reset() { clear(); key = nil }

    private func clear() {
        inflight?.cancel(); inflight = nil
        again?.cancel(); again = nil
        stops.forEach { $0() }; stops = []
        data = Snapshot(); loadedAt = nil; catalogLoaded = false; artAsked = []
    }

    /// Hear what changes elsewhere: a song that has played is in the play log, so the shortcuts
    /// (what was picked last) are asked for again and the pick shows without a relaunch; a
    /// changed library is read again.
    func follow(_ session: SessionClient, api: APIClient) {
        guard stops.isEmpty else { return }
        stops = [
            session.onChange("plays") { [weak self, weak api] in if let api { self?.played(api: api) } },
            session.onChange("library") { [weak self, weak api] in
                guard let self, let api, self.catalogLoaded else { return }
                Task { await self.loadCatalog(api); self.persist() }
            },
        ]
    }

    /// Refresh every source. `maxAge`: skip when the last load is newer than this. `catalog`:
    /// read the library's lists again too (they are otherwise read once, and when the library changes).
    func load(api: APIClient, maxAge: TimeInterval = 0, catalog: Bool = false) async {
        if let at = loadedAt, Date().timeIntervalSince(at) < maxAge { return }
        if let inflight { await inflight.value; return }
        let task = Task {
            await withTaskGroup(of: Void.self) { g in
                g.addTask { await self.loadHistory(api) }
                g.addTask { await self.loadPicks(api) }
                g.addTask { await self.loadMixes(api) }
                g.addTask { await self.loadYears(api) }
                if catalog || !self.catalogLoaded { g.addTask { await self.loadCatalog(api) } }
            }
            await self.findArt(api)
        }
        inflight = task
        await task.value
        inflight = nil
        guard !Task.isCancelled else { return }
        loadedAt = Date()
        persist()
    }

    /// After a play: everything but the library again, once however many plays are announced.
    private func played(api: APIClient) {
        guard again == nil else { return }
        let wait = max(0, playsPause - Date().timeIntervalSince(loadedAt ?? .distantPast))
        again = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard let self, !Task.isCancelled else { return }
            self.again = nil
            await self.load(api: api)
        }
    }

    private func loadPicks(_ api: APIClient) async {
        guard let h = try? await api.call(Routes.home), !Task.isCancelled else { return }
        if h.recents != data.recents { data.recents = h.recents }
        if h.topTracks != data.topTracks { data.topTracks = h.topTracks }
    }

    private func loadHistory(_ api: APIClient) async {
        guard let plays = try? await api.call(Routes.history, query: .init(limit: 200)), !Task.isCancelled else { return }
        let artists = HomeLogic.lastPlayedArtists(plays.map(\.track))
        if artists != data.recentArtists { data.recentArtists = artists }
    }

    private func loadMixes(_ api: APIClient) async {
        let tz = HomeLogic.tzOffset()
        async let daily = try? api.call(Routes.stations, query: .init(tzOffset: tz))
        async let top = try? api.call(Routes.topMixes, query: .init(tzOffset: tz))
        let (d, t) = await (daily, top)
        guard !Task.isCancelled else { return }
        if let d, d != data.dailyMixes { data.dailyMixes = d }
        if let t, t != data.topMixes { data.topMixes = t }
    }

    private func loadYears(_ api: APIClient) async {
        guard let y = try? await api.call(Routes.topSongsYears, query: .init(tzOffset: HomeLogic.tzOffset())), !Task.isCancelled else { return }
        if y != data.topYears { data.topYears = y }
    }

    private func loadCatalog(_ api: APIClient) async {
        async let albums = try? api.call(Routes.albums, query: .init(limit: 500))
        async let artists = try? api.call(Routes.artists, query: .init(limit: 500))
        let (al, ar) = await (albums, artists)
        guard !Task.isCancelled else { return }
        if let al, al.items != data.albums { data.albums = al.items }
        if let ar, ar.items != data.artists { data.artists = ar.items }
        if al != nil && ar != nil { catalogLoaded = true }
    }

    /// The pictures of the shelves' artists that the library list did not carry, each asked once.
    private func findArt(_ api: APIClient) async {
        let wanted = (topArtists.prefix(16) + data.recentArtists + data.dailyMixes.compactMap { m in
            HomeLogic.dailySeed(m.id).map { ArtistRef(id: $0, name: "") }
        }).map(\.id).filter { art(artist: $0) == nil && artAsked.insert($0).inserted }
        guard !wanted.isEmpty else { return }
        await withTaskGroup(of: (String, String?, Bool).self) { g in
            for id in wanted {
                g.addTask { @MainActor in
                    guard let a = try? await api.call(Routes.artist, params: .init(id: id)) else { return (id, nil, false) }
                    return (id, a.art, true)
                }
            }
            for await (id, art, answered) in g {
                if !answered { artAsked.remove(id) } else if let art, !Task.isCancelled { data.foundArt[id] = art }
            }
        }
    }

    /// A Daily Mix page opened before Home has its mixes (a link, a cold start): its number
    /// and colour come from its place among them.
    func ensureDailyMixes(api: APIClient) async {
        guard data.dailyMixes.isEmpty else { return }
        guard let d = try? await api.call(Routes.stations, query: .init(tzOffset: HomeLogic.tzOffset())), !Task.isCancelled else { return }
        if data.dailyMixes.isEmpty { data.dailyMixes = d }
    }

    func ensureTopYears(api: APIClient) async {
        guard data.topYears.isEmpty else { return }
        await loadYears(api)
    }

    /// The "Show all" grids open on the library's lists.
    func ensureCatalog(api: APIClient) async {
        guard !catalogLoaded else { return }
        await loadCatalog(api)
        persist()
    }

    // MARK: Keeping

    private func fileURL(_ key: String) -> URL? {
        let safe = key.map { $0.isLetter || $0.isNumber ? $0 : "_" }
        return cacheDir?.appendingPathComponent(String(safe) + ".json")
    }

    private func persist() {
        guard let k = key, let url = fileURL(k), let d = try? JSONEncoder().encode(data) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? d.write(to: url, options: .atomic)
    }

    /// The kept-copy key of the signed-in account: server + user (never a hard-coded name).
    static func key(for account: Account) -> String? {
        guard let main = account.saved?.main, let user = account.user?.id else { return nil }
        return main + "|" + user
    }
}

import SwiftUI

/// A genre page (UI.md 6.3.8), coloured like the tile it was opened from (DECISIONS): text-only
/// hero, Shuffle + Play of the genre's mix, then its albums and what was added last.
struct GenreView: View {
    let name: String

    @Environment(AppModel.self) private var app
    @Environment(Account.self) private var account
    @Environment(Connectivity.self) private var connectivity
    @Environment(Player.self) private var player
    @Environment(Navigator.self) private var nav

    /// The genre list as the search page kept it: the tile's colour and the counts.
    @State private var browse = SearchBrowseData()
    @State private var albums: [AlbumSummary]?
    @State private var failed = false
    /// The name of the mix this page started, to know it is the one playing.
    @State private var mixName: String?
    @State private var menu: MenuSheet?

    private var hero: RGB {
        ColorMath.heroTint(SearchBrowseData.tileColor(genre: name, genres: browse.genres) ?? Theme.Fixed.defaultHero)
    }

    private var isCurrentMix: Bool {
        guard let mixName, let c = player.context else { return false }
        return c.kind == .tracks && c.name == mixName
    }

    var body: some View {
        let hero = hero
        DetailScaffold(title: name, heroColor: hero, onRefresh: { await load() }) {
            GenreHero(color: hero, title: name, meta: meta)
            ActionRow(heroColor: hero) {
                EmptyView()
            } trailing: {
                IconButton(label: L("Shuffle"), action: { playMix(shuffle: true) }) { ShuffleGlyph(mode: .off, size: 24) }
                BigPlayButton(playing: isCurrentMix && player.isPlaying) {
                    if isCurrentMix { player.togglePlay() } else { playMix(shuffle: false) }
                }
                .padding(.leading, 4)
            }
            sections
        }
        .contextMenuSheet($menu)
        .task(id: name) {
            browse.use(key: SearchBrowseData.storageKey(account: account))
            await load()
        }
    }

    // MARK: data

    private func load() async {
        failed = false
        let api = account.api
        async let genres: Void = browse.refreshGenres(api: api)
        do {
            albums = try await api.call(Routes.genreAlbums, params: .init(name: name), query: .init()).items
        } catch {
            if !(error is CancellationError) { failed = true }
        }
        await genres
    }

    private var meta: String {
        if let g = browse.genres?.first(where: { $0.name == name }) {
            return L("{songs} songs • {albums} albums", ["songs": Self.number(g.tracks), "albums": Self.number(g.albums)])
        }
        if albums == nil && !failed { return L("Loading…") }
        if failed { return connectivity.offline ? L("Not available offline") : L("Couldn’t load this — try again") }
        return albums?.isEmpty == false ? "" : L("Nothing in this genre yet")
    }

    static func number(_ n: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Localizer.shared.locale
        return f.string(from: NSNumber(value: n)) ?? String(n)
    }

    /// The genre's mix: everything in the genre, leaning toward plays and likes. The server put
    /// it together; its songs are played as they are (shuffled: the server picks the first).
    private func playMix(shuffle: Bool) {
        Task {
            do {
                let mix = try await account.api.call(Routes.mix, params: .init(id: "genre:\(name)"), query: .init(tzOffset: SearchLogic.tzOffset))
                guard !mix.tracks.isEmpty else { return }
                mixName = mix.title
                player.play(.tracks(.init(ids: mix.tracks.map(\.id), name: mix.title)), tracks: mix.tracks,
                            startAt: shuffle ? nil : 0, shuffle: shuffle ? true : nil)
            } catch {
                ToastCenter.shared.show(error.localizedDescription)
            }
        }
    }

    // MARK: sections

    /// The newest twelve, by when they were added.
    static func recent(_ albums: [AlbumSummary]) -> [AlbumSummary] {
        Array(albums.enumerated().sorted { a, b in
            a.element.addedAt != b.element.addedAt ? a.element.addedAt > b.element.addedAt : a.offset < b.offset
        }.map(\.element).prefix(12))
    }

    private func albumMenu(_ a: AlbumSummary) -> MenuSheet {
        CardMenuBuilder(app: app).album(a.id, name: a.title, artist: a.artist.name, artistId: a.artist.id, art: a.art)
    }

    @ViewBuilder private var sections: some View {
        let all = albums ?? []
        if !all.isEmpty {
            SectionHeader(L("Albums"), first: true)
            CardGrid(items: Array(all.prefix(18))) { a in
                MediaCard(CoverSource(a), title: a.title,
                          subtitle: [a.artist.name, a.year.map(String.init) ?? ""].filter { !$0.isEmpty }.joined(separator: " • "),
                          artSize: 175) { nav.push(.album(id: a.id)) } onLongPress: { menu = albumMenu(a) }
            }
            SectionHeader(L("New additions"))
            Shelf(items: Self.recent(all)) { a in
                MediaCard(CoverSource(a), title: a.title, subtitle: a.artist.name) { nav.push(.album(id: a.id)) } onLongPress: { menu = albumMenu(a) }
            }
        }
    }
}

/// The text-only hero of a genre page: `--hero` with the page wash, padding `56 + inset` 16 8,
/// 24/700 title (2 lines), meta 13 pt white 70 %. The "Genre" kind label is hidden on phone.
private struct GenreHero: View {
    var color: RGB
    var title: String
    var meta: String
    @Environment(\.detailTopInset) private var topInset
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).textStyle(.pageTitle).foregroundStyle(theme.heroIsland.fg).lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Text(meta).font(.system(size: 13)).foregroundStyle(theme.heroIsland.fg(0.7))
        }
        .padding(.top, Shell.topBar + topInset)
        .padding(.horizontal, Spacing.gutter)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            color.color.overlay(LinearGradient(colors: [theme.page(0), theme.heroIsland.page(0.3)], startPoint: .top, endPoint: .bottom))
        }
        .heroIsland()
        .reportsHeroHeight()
    }
}

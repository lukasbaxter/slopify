import SwiftUI

/// The one page for every list the server put together for the listener (UI.md 6.3.6): a Daily
/// Mix, a top mix, a mix made for you, Your Top Songs of a year, a station. It opens at once
/// with skeleton rows, the Home tile composite as cover, mix mark + "Made for you",
/// ⋯ | Shuffle, Play, rows with art.
struct HomeMixPage: View {
    /// Nil until it is known what the page is (the title shows as a skeleton bar).
    var made: HomeLogic.Made?
    /// What the play button and the rows start: the page's songs under its name, or the station.
    var source: ([Track]) -> PlayBody.Source
    /// The page's "Go to radio"; nil hides it.
    var radio: (seed: RadioSeed, name: String?)? = nil
    /// A station's page: its ⋯ has Refresh, which puts it together anew.
    var refreshable = false
    /// Changes when the page is another one: it loads again.
    var id: String
    /// `fresh`: make it again (a station's Refresh); the other pages ignore it.
    var load: @MainActor (APIClient, _ fresh: Bool) async throws -> [Track]

    @Environment(AppModel.self) private var app
    @Environment(Account.self) private var account
    @Environment(Player.self) private var player
    @Environment(Navigator.self) private var nav

    @State private var tracks: [Track] = []
    @State private var loading = true
    @State private var failure: Failure?
    @State private var menu: MenuSheet?
    @State private var nameDialog: NameDialog?

    /// Why the page has no rows. Offline shows its own note and no banner.
    enum Failure: Equatable {
        case offline
        case error(String)

        init(_ e: Error) {
            if case APIError.offline = e { self = .offline } else { self = .error((e as? APIError)?.errorDescription ?? e.localizedDescription) }
        }
    }

    private var title: String { made?.title ?? "" }
    private var color: RGB { made?.color ?? Theme.Fixed.mixPalette[0] }
    private var hero: RGB { ColorMath.heroTint(color) }
    private var isContext: Bool { Self.isContext(player.context, source: source(tracks)) }

    /// Whether what plays was started from this page. A list of songs has no id of its own:
    /// it is known by the name it was played under.
    static func isContext(_ playing: PlayContext?, source: PlayBody.Source) -> Bool {
        let mine = Player.context(of: source)
        guard let playing, playing.kind == mine.kind, playing.id == mine.id else { return false }
        return mine.kind != .tracks || (mine.name?.isEmpty == false && playing.name == mine.name)
    }

    var body: some View {
        DetailScaffold(title: title, heroColor: hero) {
            HeroHeader(color: hero, title: title.isEmpty ? nil : title, coverSize: 208) {
                HomeMixArt(art: made?.art, color: color, label: title.isEmpty ? nil : title, large: true, pixelSize: 208)
            } meta: {
                HeroOwner(name: L("Made for you")) { HomeMixMark(color: color) }
                Text(HomeLogic.mixStats(sub: made?.sub, totalMs: tracks.reduce(0) { $0 + $1.durationMs }))
            }
            ActionRow(heroColor: hero) {
                IconButton(.dots24, label: L("More options")) { menu = pageMenu() }
            } trailing: {
                let shuffleOn = player.shuffle != .off
                IconButton(on: shuffleOn, label: shuffleOn ? L("Disable shuffle") : L("Enable shuffle"), action: {
                    player.setShuffle(shuffleOn ? .off : .on)
                }) { ShuffleGlyph(mode: player.shuffle == .smart ? .smart : shuffleOn ? .on : .off, size: 24) }
                BigPlayButton(playing: isContext && player.isPlaying) { playPage() }
                    .padding(.leading, 4)
            }
            if let failure, case .error(let m) = failure { ErrorBanner(message: m).pageBanner() }
            rows
        }
        .contextMenuSheet($menu)
        .nameDialog($nameDialog)
        .task(id: id) { await fetch(fresh: false) }
    }

    @ViewBuilder private var rows: some View {
        if loading && tracks.isEmpty {
            SkeletonRows(count: 8, art: true)
        } else if tracks.isEmpty {
            PlaceholderNote(text: failure == .offline ? L("Not available offline. Open it once with a connection, or download it.")
                                : failure != nil ? L("Couldn’t load this — try again.") : L("Nothing here yet."))
        } else {
            LazyVStack(spacing: 0) {
                ForEach(Array(tracks.enumerated()), id: \.offset) { i, t in
                    TrackRow(track: t, showArt: true, isCurrent: player.isCurrent(t),
                             isPlaying: player.isPlaying,
                             onTap: { playRow(i) },
                             onMore: { menu = trackMenus.sheet(t) },
                             onArt: { nav.push(.album(id: t.album.id)) },
                             onTouchDown: { player.prewarm(t) })
                }
            }
        }
    }

    private func fetch(fresh: Bool) async {
        loading = true
        do {
            let items = try await load(account.api, fresh)
            guard !Task.isCancelled else { return }
            tracks = items
            failure = nil
        } catch {
            guard !Task.isCancelled else { return }
            failure = Failure(error)
        }
        loading = false
    }

    /// The page's play button: toggle when this page is playing, else play from the top.
    private func playPage() {
        if isContext { player.togglePlay(); return }
        guard !tracks.isEmpty else { return }
        player.play(source(tracks), tracks: tracks, startAt: 0)
    }

    private func playRow(_ i: Int) {
        if player.isCurrent(tracks[i]) { player.togglePlay(); return }
        player.play(source(tracks), tracks: tracks, startAt: i)
    }

    // MARK: Menus

    private var trackMenus: TrackMenuBuilder { TrackMenuBuilder(app: app) { nameDialog = $0 } }

    /// The page's ⋯ sheet (UI.md 5.6.1, Mix column): Add to queue, its own line (a station's
    /// Refresh, a Daily Mix's Go to radio), Add to playlist.
    private func pageMenu() -> MenuSheet {
        let tracks = tracks, player = player, nav = nav, menus = trackMenus
        var items: [MenuItem] = [
            MenuItem(L("Add to queue"), icon: .queue, offline: true) { if !tracks.isEmpty { player.addToQueue(tracks) } },
        ]
        if refreshable { items.append(MenuItem(L("Refresh"), icon: .radio) { Task { await fetch(fresh: true) } }) }
        if let radio {
            items.append(MenuItem(L("Go to radio"), icon: .radio) { nav.open(.radio(seed: radio.seed, name: radio.name)) })
        }
        if let first = tracks.first {
            // One request with every song, one toast; New playlist is seeded with the first song.
            let sub = TrackMenu.playlistSub(app.playlists.list, new: { nameDialog = menus.newPlaylistDialog(seed: first) },
                                            add: { p in menus.add(tracks, to: p) })
            items.append(MenuItem(L("Add to playlist"), icon: .plus, sub: sub))
        }
        let shown = app.connectivity.offline ? MenuItem.offlineSubset(items) : MenuItem.tidy(items)
        let header = MenuHeader(art: made?.art.map { .cover(.art($0)) } ?? .icon(.musicNote), title: title, subtitle: L("Playlist"))
        return MenuSheet(header: header, items: shown)
    }
}

// MARK: - The pages

/// One of the server's mixes (`Routes.mix`): a Daily Mix, a top mix, a mix made for this
/// listener, a genre's. Its header is the Home tile's until its own answer is in.
struct MixView: View {
    let id: String
    /// Its name when the caller knows it, shown before it loads.
    var title: String? = nil

    @Environment(AppModel.self) private var app
    @State private var loaded: Mix?

    var body: some View {
        let store = app.home
        let known = loaded ?? store.mix(id)
        let made = known.map { store.made($0) } ?? title.map { HomeLogic.Made(title: $0, color: HomeLogic.seedColor(id)) }
        let name = made?.title
        // A Daily Mix's radio is its artist's.
        let seed = HomeLogic.dailySeed(id)
        HomeMixPage(made: made,
                    source: { .tracks(.init(ids: $0.map(\.id), name: name)) },
                    radio: seed.map { (RadioSeed(kind: .artist, id: $0), store.name(artist: $0)) },
                    id: id) { api, _ in
            async let mix = api.call(Routes.mix, params: .init(id: id), query: .init(tzOffset: HomeLogic.tzOffset()))
            if seed != nil { await store.ensureDailyMixes(api: api) }
            let m = try await mix
            loaded = Mix(id: m.id, kind: m.kind, title: m.title, description: m.description, art: m.art, artists: m.artists, count: m.count, day: m.day)
            return m.tracks
        }
    }
}

/// Your Top Songs of a year: the year's most played songs (the server ranks the account's
/// own plays), shown like a Daily Mix.
struct TopSongsView: View {
    let year: Int

    @Environment(AppModel.self) private var app
    @State private var firstArt: String?

    var body: some View {
        let years = app.home.data.topYears
        let place = years.firstIndex { $0.year == year }
        let made = HomeLogic.topSongs(year: year, place: place ?? 0, art: place.flatMap { years[$0].top?.art } ?? firstArt,
                                      currentYear: Calendar.current.component(.year, from: Date()))
        HomeMixPage(made: made, source: { .tracks(.init(ids: $0.map(\.id), name: made.title)) }, id: "top:\(year)") { api, _ in
            async let top = api.call(Routes.topSongs, params: .init(year: year), query: .init(tzOffset: HomeLogic.tzOffset()))
            await app.home.ensureTopYears(api: api)
            let tracks = try await top.map(\.track)
            firstArt = tracks.first?.art
            return tracks
        }
    }
}

/// Go to radio (an artist, song, album or playlist): the listener's station around it, kept a
/// day, drawn like a Daily Mix page. It does not start by itself (owner 11-13): its play button does.
struct RadioView: View {
    let seed: RadioSeed
    /// The seed's name from the caller, for the title before the station loads.
    var name: String? = nil

    @Environment(AppModel.self) private var app
    @State private var station: GetRadioResponse?

    var body: some View {
        let art = HomeLogic.radioArt(seed: seed, tracks: station?.tracks ?? [],
                                     artistPicture: seed.kind == .artist ? app.home.art(artist: seed.id) : nil,
                                     playlistPicture: seed.kind == .playlist ? app.playlists.list.first { $0.id == seed.id }?.art : nil)
        let made = HomeLogic.radio(seed: seed, name: station?.name ?? name, tracks: station?.tracks ?? [], art: art)
        HomeMixPage(made: made.title.isEmpty ? nil : made, source: { _ in .radio(.init(seed: seed)) }, refreshable: true,
                    id: "radio:\(seed.kind.rawValue):\(seed.id)") { api, fresh in
            let r = try await api.call(Routes.radio, params: .init(kind: seed.kind, id: seed.id), query: .init(fresh: fresh ? ._1 : ._0))
            station = r
            return r.tracks
        }
    }
}

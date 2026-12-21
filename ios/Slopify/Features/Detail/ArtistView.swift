import SwiftUI

/// Artist page (UI.md 6.3.7): banner hero, Follow / ⋯ | Shuffle / Play, then Popular,
/// Popular releases or Discography, Appears On.
struct ArtistView: View {
    let id: String

    @Environment(AppModel.self) private var app
    @Environment(Player.self) private var player
    @Environment(Likes.self) private var likes
    @Environment(OfflineStore.self) private var offline
    @Environment(Connectivity.self) private var connectivity
    @Environment(\.theme) private var theme
    @State private var model: DetailArtistModel
    @State private var actions = DetailActions()
    @State private var popularExpanded = false
    @State private var discoOpen = false

    init(id: String) {
        self.id = id
        _model = State(initialValue: DetailArtistModel(id: id))
    }

    private var source: PlayBody.Source { .artist(id: id) }
    private var here: Bool { player.isContext(.artist, id: id) }
    private var following: Bool { likes.isLiked(id, kind: .artist) }

    var body: some View {
        @Bindable var actions = actions
        Group {
            if connectivity.offline && !model.loading && model.artist == nil {
                offlineEmpty
            } else {
                page
            }
        }
        .overlay(alignment: .top) { DetailErrorBanner(error: $actions.error) }
        .contextMenuSheet($actions.menu)
        .nameDialog($actions.nameDialog)
        .confirmDialog($actions.confirm)
        .task { await load() }
    }

    private func load() async {
        await model.load(api: app.account.api, scope: app.account.detailScope)
    }

    private var page: some View {
        let hero = model.hero
        return DetailScaffold(title: model.artist?.name ?? "", heroColor: hero, barStyle: .artist, onRefresh: { await load() }) {
            ArtistHero(model: model, hero: hero)
            ActionRow(heroColor: hero, artist: true) {
                FollowPill(following: following) { toggleFollow() }
                    .accessibilityLabel(following ? L("Unfollow") : L("Follow"))
                    .padding(.trailing, 4)
                IconButton(.dots24, label: L("More options for {name}", ["name": model.artist?.name ?? ""])) { openPageMenu() }
            } trailing: {
                let shuffled = player.shuffle != .off
                IconButton(on: shuffled, label: shuffled ? L("Disable shuffle") : L("Enable shuffle"), action: {
                    player.setShuffle(shuffled ? .off : .on)
                }) { ShuffleGlyph(mode: .off, size: 24) }
                BigPlayButton(playing: here && player.isPlaying) {
                    if here { player.togglePlay() } else if !model.tracks.isEmpty { player.play(source, tracks: model.tracks) }
                }
                .padding(.leading, 4)
            }
            VStack(alignment: .leading, spacing: 0) {
                popularSection
                if discoOpen {
                    DetailDiscographySection(entries: model.entries, onOpen: openAlbum)
                } else {
                    releasesSection
                }
                appearsOnSection
            }
            .padding(.top, 8)
        }
    }

    // MARK: Popular

    @ViewBuilder private var popularSection: some View {
        let tracks = model.tracks
        let off = connectivity.offline
        // A composer's page: the songs are credited to their performers, so there are none to list.
        if !tracks.isEmpty || model.loading { SectionHeader(L("Popular"), style: .artist, first: true) }
        VStack(spacing: 0) {
            ForEach(Array(tracks.prefix(popularExpanded ? 10 : 5).enumerated()), id: \.offset) { i, t in
                let current = player.isCurrent(t)
                let held = offline.has(t.id)
                TrackRow(track: t, showArt: true, number: i + 1, isCurrent: current, isPlaying: current && player.isPlaying,
                         isDownloaded: held, isUnavailable: off && !held,
                         subtitle: DetailLogic.playsSubtitle(t, plays: model.plays[t.id], locale: Localizer.shared.locale),
                         onTap: { if current { player.togglePlay() } else { player.play(source, tracks: tracks, startAt: i) } },
                         onMore: { actions.openTrackMenu(t, app: app) },
                         onArt: { app.nav.push(.album(id: t.album.id)) },
                         onTouchDown: { player.prewarm(t) })
            }
        }
        if tracks.count > 5 {
            DetailOutlinePill(popularExpanded ? L("Show less") : L("See more")) { popularExpanded.toggle() }
                .padding(.top, 8).padding(.horizontal, Spacing.gutter)
        }
    }

    // MARK: Popular releases (phone default)

    @ViewBuilder private var releasesSection: some View {
        let all = model.entries
        if !all.isEmpty {
            SectionHeader(L("Popular releases"), style: .artist)
            VStack(spacing: 0) {
                ForEach(DetailLogic.newestFirst(all).prefix(5)) { e in
                    DetailReleaseRow(entry: e, onOpen: openAlbum)
                }
            }
            .padding(.horizontal, Spacing.gutter)
            DetailOutlinePill(L("See discography")) { discoOpen = true }
                .padding(.top, 12).padding(.bottom, 4).padding(.horizontal, Spacing.gutter)
        }
    }

    // MARK: Appears On

    @ViewBuilder private var appearsOnSection: some View {
        if let on = model.artist?.appearsOn, !on.isEmpty {
            SectionHeader(L("Appears On"), style: .artist)
            Shelf(items: on) { a in
                MediaCard(.init(a), title: a.title, subtitle: a.artist.name) { app.nav.push(.album(id: a.id)) } onLongPress: {
                    actions.menu = CardMenuBuilder(app: app).album(a.id, name: a.title, artist: a.artist.name, artistId: a.artist.id, art: a.art)
                }
            }
        }
    }

    // MARK: Offline, never opened

    private var offlineEmpty: some View {
        VStack(spacing: 8) {
            Text(L("Not available offline")).font(.system(size: 20, weight: .bold)).foregroundStyle(theme.fg)
            Text(L("Open this artist once with a connection, and they show up here offline too."))
                .font(.system(size: 14)).foregroundStyle(theme.fgSub).lineSpacing(4)
                .multilineTextAlignment(.center).frame(maxWidth: 320)
        }
        .padding(.vertical, 120).padding(.horizontal, 32)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(theme.page.ignoresSafeArea())
    }

    // MARK: Actions

    private func openAlbum(_ albumId: String) { app.nav.push(.album(id: albumId)) }

    /// The pill flips at once; it flips back and the banner says why when the server says no.
    private func toggleFollow() {
        let on = !following
        Task {
            do { try await likes.set(id, kind: .artist, liked: on) }
            catch { actions.error = DetailActions.message(error) }
        }
    }

    private func openPageMenu() {
        guard let a = model.artist else { return }
        let tracks = model.tracks
        var items: [MenuItem] = [
            MenuItem(L("Add to queue"), icon: .queue, offline: true) { player.addToQueue(tracks) },
            MenuItem(following ? L("Unfollow") : L("Follow"), icon: .follow) { toggleFollow() },
            MenuItem(L("Go to radio"), icon: .radio) { app.nav.open(.radio(seed: RadioSeed(kind: .artist, id: id), name: a.name)) },
        ]
        if !tracks.isEmpty { items.append(MenuItem(L("Add to playlist"), icon: .plus, sub: actions.playlistSub(tracks: tracks, app: app))) }
        items.append(MenuItem(L("Share"), icon: .share) { TrackMenuBuilder.share(.artist(id: id), title: a.name, by: nil, account: app.account) })
        let header = MenuHeader(art: .cover(.init(a), round: true), title: a.name, subtitle: L("Artist"))
        actions.menu = MenuSheet(header: header, items: connectivity.offline ? MenuItem.offlineSubset(items) : MenuItem.tidy(items))
    }
}

/// The artist hero (UI.md 6.3.7): at least 300 pt, content at the bottom, the banner melting into
/// the action-row band (or a flat `--hero`), verified badge, 48 pt name, song count.
private struct ArtistHero: View {
    let model: DetailArtistModel
    let hero: RGB
    @Environment(\.theme) private var theme
    @Environment(\.apiClient) private var api
    @State private var width: CGFloat = 393

    private var bannerURL: URL? {
        guard let a = model.artist else { return nil }
        // The wide picture as stored (the sized copies are squares); else the portrait at 640.
        if a.backdrop != nil { return api?.artURL(a.backdrop) }
        return api?.artURL(a.art, size: 640)
    }

    var body: some View {
        let banner = model.hasBanner
        let shadow = Color.black.opacity(banner ? 0.5 : 0)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                IconView(.verified, size: 18).foregroundStyle(Theme.Fixed.verified)
                Text(L("Verified Artist")).font(.system(size: 12, weight: .bold)).foregroundStyle(Color.white)
            }
            .shadow(color: shadow, radius: 6, y: 2)
            .padding(.bottom, 4)
            if let name = model.artist?.name {
                let size: CGFloat = width <= 380 ? 34 : 48
                Text(name)
                    .font(.system(size: size, weight: .bold))
                    .lineSpacing(size * 0.05 - (UIFont.systemFont(ofSize: size, weight: .bold).lineHeight - size))
                    .foregroundStyle(Color.white)
                    .fixedSize(horizontal: false, vertical: true)
                    .shadow(color: shadow, radius: 6, y: 2)
                    .padding(.bottom, 4)
            } else {
                SkeletonTitle()
            }
            Text(L("{n} songs in your library", ["n": model.total]))
                .font(.system(size: 13)).foregroundStyle(Color.white)
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, minHeight: 300, alignment: .bottomLeading)
        .background {
            if banner {
                DetailFocalImage(url: bannerURL, x: 0.5, y: 0.25)
                    .overlay(LinearGradient(stops: [
                        .init(color: .clear, location: 0.3),
                        .init(color: .black.opacity(0.35), location: 0.7),
                        .init(color: hero.colorMix(0.8, theme.rgb.page).color, location: 1),
                    ], startPoint: .top, endPoint: .bottom))
                    .background(hero.color)
            } else {
                hero.color
            }
        }
        .background(GeometryReader { g in
            Color.clear.onAppear { width = g.size.width }.onChange(of: g.size.width) { _, w in width = w }
        })
        .heroIsland()
        .reportsHeroHeight()
    }
}

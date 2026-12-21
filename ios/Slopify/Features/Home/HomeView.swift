import SwiftUI

/// Home tab root (UI.md 6.1): floating avatar over a sticky All / Music / Artists chip row, the
/// shortcut grid, then the shelves. No greeting on phone, no loading states: sections appear
/// when their data does. Pull to refresh reloads every source.
struct HomeView: View {
    @Environment(Account.self) private var account
    @Environment(Navigator.self) private var nav
    @Environment(AppModel.self) private var app
    @Environment(Playlists.self) private var playlists
    @Environment(\.theme) private var theme

    @State private var filter: HomeLogic.Filter = .all
    /// The page has scrolled: the chip row gets its solid background.
    @State private var stuck = false
    @State private var menu: MenuSheet?

    private var store: HomeStore { app.home }

    var body: some View {
        let shortcuts = store.shortcuts(playlists: playlists.list)
        GeometryReader { outer in
            let topInset = outer.safeAreaInsets.top
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                        Section {
                            content(shortcuts).padding(.top, 16).padding(.bottom, 24)
                        } header: {
                            chipBar(topInset: topInset)
                        }
                    }
                    .id("home-top")
                    .shellContentPadding()
                    .background(alignment: .top) {
                        // The soft wash over the first 250 pt scrolls with the content.
                        LinearGradient(colors: [theme.chip, theme.page], startPoint: .top, endPoint: .bottom)
                            .frame(height: 250)
                    }
                }
                .scrollIndicators(.hidden)
                .ignoresSafeArea(edges: .top)
                .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 8 } action: { _, now in stuck = now }
                .refreshable { await store.load(api: account.api, catalog: true) }
                .onChange(of: nav.scrollToTop[.home]) { _, _ in
                    withAnimation(Motion.ease(0.3)) { proxy.scrollTo("home-top", anchor: .top) }
                }
            }
            .overlay(alignment: .topLeading) {
                Button { nav.drawerOpen = true } label: {
                    Avatar(art: account.user?.avatar, name: account.user?.name, size: 32)
                }
                .buttonStyle(.pressFade)
                // The reader's frame starts below the status bar: 8 + safe-area-top from the screen top.
                .padding(.top, 8)
                .padding(.leading, Spacing.gutter)
                .accessibilityLabel(account.user?.name ?? L("Account"))
                .accessibilityIdentifier("header.avatar")
            }
        }
        .background(theme.bgBase.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .contextMenuSheet($menu)
        .task(id: HomeStore.key(for: account)) {
            store.use(key: HomeStore.key(for: account))
            guard account.state == .signedIn else { return }
            store.follow(app.session, api: account.api)
            await store.load(api: account.api, maxAge: 60)
        }
        // The medium widget shows the same shortcuts (Liked Songs has no cover of its own).
        .onChange(of: shortcuts, initial: true) { _, list in app.widgets.showRecents(list.compactMap(Self.recent)) }
    }

    private static func recent(_ s: HomeLogic.Shortcut) -> WidgetFeed.Recent? {
        switch s {
        case .liked: nil
        case .album(let a): .init(link: .album(a.id), title: s.title, cover: .init(a))
        case .playlist(let p): .init(link: .playlist(p.id), title: s.title, cover: .init(p))
        case .artist(let a): .init(link: .artist(a.id), title: s.title, cover: .init(a), round: true)
        }
    }

    // MARK: Header

    private func chipBar(topInset: CGFloat) -> some View {
        HStack(spacing: 8) {
            Chip(L("All"), on: filter == .all) { filter = .all }
            Chip(L("Music"), on: filter == .music) { filter = .music }
            Chip(L("Artists"), on: filter == .artists) { filter = .artists }
        }
        .padding(.top, 8 + topInset)
        .padding(.trailing, Spacing.gutter)
        .padding(.bottom, 8)
        .padding(.leading, 56)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.bgBase.opacity(stuck ? 1 : 0).animation(.linear(duration: 0.2), value: stuck))
    }

    // MARK: Body

    private func content(_ shortcuts: [HomeLogic.Shortcut]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(store.sections(filter), id: \.self) { s in
                section(s, shortcuts).padding(.bottom, 24)
            }
        }
    }

    @ViewBuilder private func section(_ s: HomeLogic.Section, _ shortcuts: [HomeLogic.Shortcut]) -> some View {
        switch s {
        case .shortcuts: shortcutGrid(shortcuts)
        case .madeForYou:
            shelf(L("Made For You"), seeAll: nil) { Shelf(items: store.data.dailyMixes, style: .home) { mixTile($0) } }
        case .topMixes:
            shelf(L("Your top mixes"), seeAll: nil) { Shelf(items: store.data.topMixes, style: .home) { mixTile($0) } }
        case .jumpBackIn:
            shelf(L("Jump back in"), seeAll: { nav.push(.seeAll(.artists)) }) { artistShelf(store.data.recentArtists) }
        case .topArtists:
            shelf(L("Your top artists"), seeAll: { nav.push(.seeAll(.topArtists)) }) { artistShelf(Array(store.topArtists.prefix(16))) }
        case .topSongs: topSongs
        }
    }

    private func shortcutGrid(_ shortcuts: [HomeLogic.Shortcut]) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
            ForEach(shortcuts) { s in
                HomeShortcutTile(shortcut: s) { nav.pushFromHome(s.route) } onLongPress: {
                    let m = CardMenuBuilder(app: app)
                    switch s {
                    case .liked: menu = m.likedSongs()
                    case .album(let a): menu = m.album(a.id, name: a.title, artist: a.artist.name, artistId: a.artist.id, art: a.art)
                    case .playlist(let p): menu = m.playlist(p.id, name: p.name, art: p.art)
                    case .artist(let a): menu = m.artist(a.id, name: a.name, art: a.art)
                    }
                }
                .homeZoomSource(s.route)
            }
        }
        .padding(.horizontal, Spacing.gutter)
    }

    /// A mix tile: photo, name band, title and who is in it.
    private func mixTile(_ mix: Mix) -> some View {
        let made = store.made(mix)
        let route = AppRoute.mix(id: mix.id, title: made.title)
        return MediaCard(title: made.title, subtitle: made.sub, style: .home, action: { nav.pushFromHome(route) }) {
            HomeMixArt(art: made.art, color: made.color, label: made.title, pixelSize: 150)
        }
        .accessibilityLabel(made.title)
        .homeZoomSource(route)
    }

    private var topSongs: some View {
        let now = Calendar.current.component(.year, from: Date())
        let years = Array(store.data.topYears.enumerated()).map { YearItem(index: $0.offset, year: $0.element) }
        return shelf(L("Your Top Songs"), seeAll: nil) {
            Shelf(items: years, style: .home) { y in
                let made = HomeLogic.topSongs(year: y.year.year, place: y.index, art: y.year.top?.art, currentYear: now)
                MediaCard(title: made.title, subtitle: made.sub, style: .home, action: { nav.pushFromHome(.topSongs(year: y.year.year)) }) {
                    HomeMixArt(art: made.art, color: made.color, label: made.title, pixelSize: 150)
                }
                .homeZoomSource(.topSongs(year: y.year.year))
            }
        }
    }

    private func artistShelf(_ list: [ArtistRef]) -> some View {
        Shelf(items: list, style: .home) { a in
            let art = store.art(artist: a.id)
            MediaCard(.art(art), title: a.name, subtitle: L("Artist"), round: true, style: .home, artSize: 150) {
                nav.pushFromHome(.artist(id: a.id))
            } onLongPress: {
                menu = CardMenuBuilder(app: app).artist(a.id, name: a.name, art: art)
            }
            .homeZoomSource(.artist(id: a.id))
        }
    }

    /// A Home shelf: 24/700 heading (tappable when it has a see-all target; no "Show all" on Home).
    private func shelf<C: View>(_ title: String, seeAll: (() -> Void)?, @ViewBuilder rows: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title, style: .home)
                .contentShape(Rectangle())
                .onTapGesture { seeAll?() }
                .accessibilityAddTraits(seeAll == nil ? [] : .isButton)
            rows()
        }
    }
}

private struct YearItem: Identifiable { let index: Int; let year: ListTopSongsYearsResponseItem; var id: Int { year.year } }

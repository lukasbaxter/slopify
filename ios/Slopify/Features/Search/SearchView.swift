import SwiftUI

/// The Search tab root (UI.md 6.2): header row, sticky white field with Cancel and the type
/// chips, then Browse tiles, Recent searches or the flat result list.
struct SearchView: View {
    @Environment(AppModel.self) private var app
    @Environment(Account.self) private var account
    @Environment(Player.self) private var player
    @Environment(Navigator.self) private var nav
    @Environment(\.theme) private var theme

    @State private var model = SearchModel(backend: .idle)
    @State private var browse = SearchBrowseData()
    @State private var recents = SearchRecents()
    @State private var menu: MenuSheet?
    @State private var nameDialog: NameDialog?
    @FocusState private var fieldFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            if !model.focusMode { header }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                        Section {
                            content
                        } header: {
                            searchBar
                        }
                    }
                    .id(Self.topAnchor)
                    .shellContentPadding()
                }
                .scrollIndicators(.hidden)
                .scrollDismissesKeyboard(.immediately)
                .onChange(of: nav.scrollToTop[.search]) { _, _ in
                    withAnimation { proxy.scrollTo(Self.topAnchor, anchor: .top) }
                }
            }
        }
        // The list scrolls under the pinned bar; with the header folded away, nothing else
        // covers it behind the status bar.
        .overlay(alignment: .top) {
            GeometryReader { g in
                theme.bgBase.frame(height: g.safeAreaInsets.top).offset(y: -g.safeAreaInsets.top)
            }
            .allowsHitTesting(false)
        }
        .background(theme.bgBase.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .contextMenuSheet($menu)
        .nameDialog($nameDialog)
        .onAppear {
            model.backend = .live(account.api, playlists: app.playlists, connectivity: app.connectivity, offline: app.offline)
        }
        .task(id: storageKey) {
            let api = account.api
            browse.use(key: storageKey?.browse)
            recents.use(key: storageKey?.recents)
            async let made: Void = browse.refreshMade(api: api)
            await browse.refresh(api: api)
            await made
            // The library itself changed (a scan, another device): the tiles are read again.
            for await _ in libraryChanges() { await browse.refresh(api: api) }
        }
        .onChange(of: fieldFocused) { _, f in if f { model.focused = true } }
        .onChange(of: nav.tab) { _, t in
            if t != .search { model.leftTab(); fieldFocused = false }
            else { Task { await browse.refreshMade(api: account.api) } }
        }
    }

    private static let topAnchor = "search-top"

    private struct StorageKey: Hashable { var browse: String, recents: String }

    private var storageKey: StorageKey? {
        guard let user = account.user, let main = account.saved?.main else { return nil }
        return StorageKey(browse: SearchBrowseData.storageKey(server: main, userId: user.id),
                          recents: SearchRecents.storageKey(server: main, userId: user.id))
    }

    private func libraryChanges() -> AsyncStream<Void> {
        let session = app.session
        return AsyncStream { c in
            let stop = session.onChange("library") { c.yield() }
            c.onTermination = { _ in Task { @MainActor in stop() } }
        }
    }

    // MARK: header + bar

    /// Not focused: avatar + "Search" (UI.md 6.2.2). Focused: folded away.
    private var header: some View {
        HStack(spacing: 12) {
            Button { nav.drawerOpen = true } label: {
                Avatar(art: account.user?.avatar, name: account.user?.name, size: 32)
            }
            .buttonStyle(.pressFade)
            .accessibilityLabel(account.user?.name ?? L("Account"))
            .accessibilityIdentifier("header.avatar")
            Text(L("Search")).textStyle(.pageTitle).foregroundStyle(theme.fg).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Spacing.gutter)
        .frame(height: Shell.header)
    }

    private var searchBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                field
                if model.focusMode {
                    Button {
                        model.cancel(); fieldFocused = false
                    } label: {
                        Text(L("Cancel")).font(.system(size: 16)).foregroundStyle(theme.fg)
                            .padding(.leading, 4).frame(height: 44)
                    }
                    .buttonStyle(.pressFade)
                    .transition(.opacity.combined(with: .offset(x: 8)))
                    .accessibilityIdentifier("search.cancel")
                }
            }
            .animation(.easeOut(duration: 0.2), value: model.focusMode)
            if model.showsChips { chips }
        }
        .padding(.top, model.focusMode ? 8 : 4)
        .padding(.horizontal, Spacing.gutter)
        .padding(.bottom, 8)
        .background(theme.bgBase)
    }

    private var field: some View {
        ZStack(alignment: .leading) {
            TextField("", text: Binding(get: { model.query }, set: { model.setQuery($0) }),
                      prompt: Text(L("What do you want to listen to?")).foregroundStyle(Theme.Fixed.searchFieldPlaceholder))
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Theme.Fixed.searchFieldText)
                .tint(Theme.Fixed.searchFieldText)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                .focused($fieldFocused)
                .padding(.leading, 48).padding(.trailing, 16)
                .accessibilityIdentifier("search.field")
            IconView(.searchTab, size: 24).foregroundStyle(Theme.Fixed.searchFieldText)
                .padding(.leading, 12)
                .allowsHitTesting(false)
        }
        .frame(height: 44)
        .frame(maxWidth: .infinity)
        .background(Theme.Fixed.searchFieldBackground, in: RoundedRectangle(cornerRadius: Radius.art))
        .contentShape(Rectangle())
        .onTapGesture { fieldFocused = true }
    }

    private var chips: some View {
        ScrollViewReader { proxy in
            ChipRow {
                ForEach(SearchType.allCases, id: \.self) { ty in
                    Chip(L(ty.rawValue), on: model.type == ty) {
                        model.setType(ty)
                        withAnimation { proxy.scrollTo(ty) }
                    }
                    .id(ty)
                }
            }
        }
        .padding(.horizontal, -Spacing.gutter)
    }

    // MARK: body

    @ViewBuilder private var content: some View {
        let empty = model.trimmed.isEmpty
        VStack(alignment: .leading, spacing: 0) {
            if let err = model.error {
                ErrorBanner(message: err) { model.clearError() }.pageBanner()
            }
            if empty && model.focusMode && !recents.list.isEmpty { recentSection }
            if empty && !model.focusMode { browseSections }
            if let rows = model.rows {
                if rows.isEmpty { noResults } else { resultList(rows) }
            }
        }
        .padding(.top, 4)
        .padding(.bottom, 24)
    }

    // MARK: browse

    @ViewBuilder private var browseSections: some View {
        SectionHeader(L("Start browsing"), style: .search, first: true)
        tileGrid {
            SearchBrowseTile(title: L("Made For You"), color: Theme.Fixed.madeForYouTile, action: { nav.select(.home) }) {
                if let id = browse.saved.madeForYouCover { CoverImage(.art(id), size: 100, placeholder: .none) }
            }
            SearchBrowseTile(title: L("New Releases"), color: Theme.Fixed.newReleasesTile, action: { nav.push(.seeAll(.albums)) }) {
                if let id = browse.saved.newReleasesCover { CoverImage(.art(id), size: 100, placeholder: .none) }
            }
            SearchBrowseTile(title: L("Liked Songs"), color: Theme.Fixed.likedHero, action: { nav.push(.likedSongs) }) {
                LikedCover(heart: 0.5)
            }
        }
        if !browse.made.isEmpty { madeRow(browse.made) }
        SectionHeader(L("Browse all"), style: .search)
        if let genres = browse.genres {
            tileGrid {
                ForEach(Array(genres.enumerated()), id: \.element.name) { i, g in
                    SearchBrowseTile(title: g.name, color: SearchLogic.tileColor(i), action: { nav.push(.genre(name: g.name)) }) {
                        if let art = g.art { CoverImage(.art(art), size: 100, placeholder: .none) }
                    }
                }
            }
        }
    }

    /// The listener's themed playlists (Rock Classics, This Is ...) as a card row.
    private func madeRow(_ list: [Mix]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(L("Made For You"), style: .search)
            Shelf(items: list, style: .home) { m in
                MediaCard(CoverSource(m), title: m.title, subtitle: m.description, style: .home, artSize: 150) {
                    nav.push(.mix(id: m.id, title: m.title))
                }
            }
        }
    }

    private func tileGrid<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12, content: c)
            .padding(.horizontal, Spacing.gutter)
    }

    // MARK: recent searches

    @ViewBuilder private var recentSection: some View {
        SectionHeader(L("Recent searches"), style: .search, first: true)
        ForEach(recents.list, id: \.key) { x in
            SearchRow(source: .art(x.art), round: x.kind == .artist, name: x.name, sub: x.subtitle,
                      onTap: { openRecent(x) }, onRemove: { recents.remove(x) })
                .padding(.horizontal, Spacing.gutter)
        }
        Button { recents.clear() } label: {
            Text(L("Clear recent searches")).font(.system(size: 14, weight: .bold)).foregroundStyle(theme.fg)
                .padding(.horizontal, 16).frame(minHeight: 32)
                .overlay(Capsule().strokeBorder(theme.fgFaint, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.pressFade)
        .frame(maxWidth: .infinity)
        .padding(.top, 16)
    }

    /// Reopens it and moves it to the top; a song plays.
    private func openRecent(_ x: SearchRecent) {
        switch x.kind {
        case .song: player.play(.tracks(.init(ids: [x.id], name: x.name)))
        case .artist: nav.push(.artist(id: x.id))
        case .playlist: nav.push(.playlist(id: x.id))
        case .album: nav.push(.album(id: x.id))
        }
        recents.add(x)
    }

    // MARK: results

    private func resultList(_ rows: [SearchItem]) -> some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(rows, id: \.key) { item in
                switch item {
                case .song(let t):
                    TrackRow(track: t, showArt: true, isCurrent: player.isCurrent(t),
                             isDownloaded: app.offline.has(t.id), isUnavailable: app.offline.unavailable(t.id),
                             subtitle: SearchItem.songSubtitle(t),
                             onTap: { tapSong(t) },
                             onMore: { menu = TrackMenuBuilder(app: app) { nameDialog = $0 }.sheet(t) },
                             onArt: { open(item) },
                             onTouchDown: { player.prewarm(t) })
                default:
                    SearchRow(source: .art(item.art), round: item.kind == .artist, name: item.name, sub: item.subtitle,
                              onTap: { open(item) })
                        .padding(.horizontal, Spacing.gutter)
                }
            }
        }
        .padding(.top, 4)
    }

    /// The playing song toggles; any other plays, on its own: the server carries on from it.
    /// Its album is behind the cover and the ⋯ menu.
    private func tapSong(_ t: Track) {
        if player.isCurrent(t) { player.togglePlay(); return }
        recents.add(SearchRecent(query: model.query, item: .song(t)))
        player.play(tracks: [t], name: t.title)
    }

    /// Opening a result records it under what was typed.
    private func open(_ item: SearchItem) {
        recents.add(SearchRecent(query: model.query, item: item))
        switch item {
        case .song(let t): if !t.album.id.isEmpty { nav.push(.album(id: t.album.id)) }
        case .artist(let a): nav.push(.artist(id: a.id))
        case .album(let a): nav.push(.album(id: a.id))
        case .playlist(let p): nav.push(.playlist(id: p.id))
        }
    }

    private var noResults: some View {
        VStack(spacing: 8) {
            Text(L("Couldn’t find “{query}”", ["query": model.trimmed])).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.fg)
            Text(L("Try searching again using a different spelling or keyword.")).font(.system(size: 13)).foregroundStyle(theme.fgSub)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.top, 96)
        .padding(.horizontal, 24)
    }
}

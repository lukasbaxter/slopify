import SwiftUI
import PhotosUI

/// "Your Library" (UI.md 5.2): header with find / create, filter chips, the static "Recents"
/// sort row with the grid/list toggle, then the list. Tree mode (no filter, query or offline)
/// shows folders, opened in place, and lets rows be dragged into a new order and into folders.
struct LibraryView: View {
    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var nav
    @Environment(Account.self) private var account
    @Environment(Connectivity.self) private var connectivity
    @Environment(Prefs.self) private var prefs
    @Environment(Likes.self) private var likes
    @Environment(OfflineStore.self) private var offlineStore
    @Environment(LibraryStore.self) private var store
    @Environment(\.theme) private var theme

    @State private var filter: LibraryFilter?
    @State private var searching = false
    @State private var query = ""
    /// In memory only (UI.md 5.2.4): survives tab switches, not relaunches.
    @State private var grid = false
    @State private var openFolders = LibraryOpenFolders.load()
    /// The folder being dragged: it shows shut while it moves (it moves as one row).
    @State private var shut: String?
    @State private var settled = false
    @State private var menu: MenuSheet?
    @State private var naming: LibraryNaming?
    @State private var confirm: ConfirmDialog?
    @State private var drag = LibraryDragController()
    /// What the list shows now, for the drag (it asks on every touch; nothing is worked out twice).
    @State private var showing = Showing()
    @State private var gridFrames: [String: CGRect] = [:]
    @State private var listWidth: CGFloat = 0
    @State private var photoFolder: String?
    @State private var photoItem: PhotosPickerItem?
    @FocusState private var findFocused: Bool

    private let contentSpace = "lib-content"
    private let topId = "lib-top"

    /// The list as last drawn. A class, so writing it while drawing redraws nothing.
    private final class Showing {
        var arrangement = LibraryArrangement(items: [], pinned: [])
        var rows: [LibraryArrangement.Row] = []
        var showLiked = false
        var flat = true
    }

    private var pinned: [String] { prefs["libraryPinned"]?.array?.compactMap(\.string) ?? [] }

    var body: some View {
        let offline = connectivity.offline
        let arrangement = store.arrangement(pinned: pinned)
        let flat = LibraryArrangement.isFlat(filter: filter, query: query, offline: offline)
        let downloaded = offlineStore.heldCollections
        let shown = arrangement.shown(filter: filter, query: query, offline: offline, downloaded: downloaded, openFolders: openFolders, shut: shut)
        let showLiked = LibraryArrangement.showLiked(filter: filter, query: query, likedName: L("Liked Songs"), offline: offline, likedDownloaded: downloaded.contains(LibraryRowModel.likedId))
        let _ = remember(arrangement, shown, showLiked: showLiked, flat: flat)
        VStack(spacing: 0) {
            header
            chips(offline: offline)
            if searching { findRow } else { sortRow }
            list(arrangement: arrangement, shown: shown, showLiked: showLiked, flat: flat, offline: offline)
        }
        .background(theme.bgBase.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .contextMenuSheet($menu)
        .overlayCover(item: $naming) { n, close in
            LibraryNamingPage(naming: n, close: close) { n, name in submitNaming(n, name) }
        }
        .confirmDialog($confirm)
        .photosPicker(isPresented: Binding(get: { photoFolder != nil }, set: { if !$0 && photoItem == nil { photoFolder = nil } }),
                      selection: $photoItem, matching: .images)
        .onChange(of: photoItem) { _, item in uploadFolderPhoto(item) }
        .onChange(of: offline) { _, off in if off && filter == .artist { filter = nil } }
        .onChange(of: nav.scrollToTop[.library]) { _, _ in scrollTopRequest += 1 }
        .task { await store.refresh() }
        .task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            settled = true
        }
    }

    @State private var scrollTopRequest = 0

    private func remember(_ a: LibraryArrangement, _ rows: [LibraryArrangement.Row], showLiked: Bool, flat: Bool) {
        showing.arrangement = a; showing.rows = rows; showing.showLiked = showLiked; showing.flat = flat
    }

    // MARK: - Header (5.1, 5.2.2)

    private var header: some View {
        HStack(spacing: 12) {
            Button { nav.drawerOpen = true } label: {
                Avatar(art: account.user?.avatar, name: account.user?.name, size: 32)
            }
            .buttonStyle(.pressFade)
            .accessibilityLabel(account.user?.name ?? L("Account"))
            .accessibilityIdentifier("header.avatar")
            Text(L("Your Library")).textStyle(.pageTitle).foregroundStyle(theme.fg).lineLimit(1)
            Spacer(minLength: 0)
            HStack(spacing: 4) {
                headerButton(.libSearch, label: L("Find in Your Library"), on: searching) {
                    searching.toggle(); query = ""
                    if searching { DispatchQueue.main.async { findFocused = true } }
                }
                headerButton(.libPlus, label: L("Create playlist"), on: false) { openCreate() }
            }
            .padding(.trailing, 8 - Spacing.gutter)
        }
        .padding(.horizontal, Spacing.gutter)
        .frame(minHeight: Shell.header)
    }

    /// 40x40, 24 pt glyph `--fg`; green `--accent-ink` while on.
    private func headerButton(_ icon: Icon, label: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            IconView(icon, size: 24).foregroundStyle(on ? theme.accentInk : theme.fg).frame(width: 40, height: 40).contentShape(Rectangle())
        }
        .buttonStyle(.pressFade)
        .accessibilityLabel(label)
    }

    // MARK: - Chips (5.2.3)

    private func chips(offline: Bool) -> some View {
        ChipRow {
            if filter != nil {
                Button { filter = nil } label: {
                    Text(verbatim: "×").font(.system(size: 18)).foregroundStyle(theme.fg)
                        .frame(width: 32, height: 32).background(theme.chip, in: Circle())
                }
                .buttonStyle(.pressFade)
                .accessibilityLabel(L("Clear filter"))
            }
            ForEach(LibraryFilter.allCases.filter { !(offline && $0 == .artist) }, id: \.self) { f in
                if filter == nil || filter == f {
                    Chip(label(f), on: filter == f, small: true) { filter = filter == f ? nil : f }
                }
            }
        }
        .padding(.vertical, 8)
    }

    private func label(_ f: LibraryFilter) -> String {
        switch f { case .playlist: L("Playlists"); case .album: L("Albums"); case .artist: L("Artists") }
    }

    // MARK: - Sort row (5.2.4) / find row (5.2.5)

    private var sortRow: some View {
        HStack(spacing: 6) {
            IconView(.sort, size: 16)
            Text(L("Recents")).font(.system(size: 13, weight: .semibold))
            Spacer(minLength: 0)
            Button { grid.toggle() } label: {
                IconView(grid ? .list : .grid, size: 20).frame(width: 40, height: 40).contentShape(Circle())
            }
            .buttonStyle(.pressFade)
            .padding(.trailing, -10)
            .accessibilityLabel(grid ? L("List view") : L("Grid view"))
        }
        .foregroundStyle(theme.fg)
        .frame(minHeight: 40)
        .padding(.horizontal, Spacing.gutter)
        .padding(.vertical, 8)
    }

    private var findRow: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                IconView(.libSearch, size: 20).foregroundStyle(theme.fgSub)
                TextField("", text: $query, prompt: Text(L("Find in Your Library")).foregroundStyle(theme.fgSub))
                    .font(.system(size: 16)).foregroundStyle(theme.fg)
                    .autocorrectionDisabled().textInputAutocapitalization(.never)
                    .focused($findFocused)
            }
            .padding(.leading, 10).padding(.trailing, 12)
            .frame(height: 36)
            .background(theme.chip, in: RoundedRectangle(cornerRadius: Radius.art))
            Button { searching = false; query = "" } label: {
                Text(L("Cancel")).font(.system(size: 14, weight: .semibold)).foregroundStyle(theme.fg)
                    .padding(.horizontal, 4).frame(height: 36)
            }
            .buttonStyle(.pressFade)
        }
        .padding(.horizontal, Spacing.gutter)
        .padding(.top, 4).padding(.bottom, 8)
    }

    // MARK: - List (5.2.6 - 5.2.13)

    private func rowModel(_ r: LibraryArrangement.Row, pinned: Set<String>) -> LibraryRowModel {
        let e = r.entry
        let held = e.kind == .artist || e.kind == .folder ? nil : offlineStore.summary(e.id)
        return LibraryRowModel(entry: e, depth: r.depth, subtitle: LibraryText.subtitle(e),
                               pinned: e.kind != .folder && pinned.contains(e.id),
                               downloaded: Self.fullyHeld(held), partial: partialText(held),
                               folderOpen: e.kind == .folder && openFolders.contains(e.id) && shut != e.id)
    }

    private var likedModel: LibraryRowModel {
        let held = offlineStore.summary(OfflineIndex.likedId)
        return LibraryRowModel(entry: nil, subtitle: LibraryText.likedSubtitle(count: likedCount), pinned: true,
                               downloaded: Self.fullyHeld(held), partial: partialText(held))
    }

    /// The mark once every song is here; offline, partial shows as text.
    private static func fullyHeld(_ h: OfflineSummary?) -> Bool { h.map { $0.total > 0 && $0.have >= $0.total } ?? false }

    private func partialText(_ h: OfflineSummary?) -> String? {
        guard connectivity.offline, let h, h.have > 0, h.have < h.total else { return nil }
        return L("{have} of {total} downloaded", ["have": h.have, "total": h.total]) + " • "
    }

    /// How many songs are liked; nil until it is known (offline: as it was when last read).
    private var likedCount: Int? {
        if likes.loaded || !likes.tracks.isEmpty { return likes.tracks.count }
        return store.likedLoaded ? store.likedAt.count : nil
    }
    private var likedCountKnown: Bool { likedCount != nil || !store.loading }

    @ViewBuilder
    private func list(arrangement a: LibraryArrangement, shown: [LibraryArrangement.Row], showLiked: Bool, flat: Bool, offline: Bool) -> some View {
        let pinned = Set(pinned)
        let models = shown.map { rowModel($0, pinned: pinned) }
        let empty = LibraryEmptyState.pick(offline: offline, showLiked: showLiked, shownCount: shown.count, query: query, filter: filter,
                                           loading: store.loading, settled: settled, likedCountKnown: likedCountKnown)
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id(topId)
                    if grid {
                        gridBody(models: models, showLiked: showLiked, flat: flat)
                    } else {
                        listBody(models: models, showLiked: showLiked, flat: flat)
                    }
                    if let empty { emptyBlock(empty) }
                }
                .padding(.horizontal, Spacing.gutter)
                .coordinateSpace(name: contentSpace)
                .overlay(alignment: .topLeading) { LibraryDropLine(rect: drag.dropLine) }
                .background(GeometryReader { g in
                    Color.clear.onAppear { listWidth = g.size.width }.onChange(of: g.size.width) { _, w in listWidth = w }
                })
                // The drag's one recognizer lives on this scroll view; points are in this view's space.
                .background(LibraryDragProbe(drag: drag))
                .shellContentPadding()
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.immediately)
            .refreshable { await store.refresh() }
            .onAppear { wireDrag() }
            .onChange(of: scrollTopRequest) { _, _ in withAnimation(.easeOut(duration: 0.3)) { proxy.scrollTo(topId, anchor: .top) } }
        }
    }

    @ViewBuilder
    private func listBody(models: [LibraryRowModel], showLiked: Bool, flat: Bool) -> some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            if showLiked { likedRow { LibraryListRow(model: likedModel) } }
            ForEach(models) { m in
                row(m, flat: flat) { LibraryListRow(model: m) }
            }
        }
    }

    @ViewBuilder
    private func gridBody(models: [LibraryRowModel], showLiked: Bool, flat: Bool) -> some View {
        // Not lazy: a drag measures every cell at the lift.
        let cells: [LibraryRowModel?] = (showLiked ? [nil] : []) + models.map { Optional($0) }
        let pairs = stride(from: 0, to: cells.count, by: 2).map { Array(cells[$0..<min($0 + 2, cells.count)]) }
        VStack(alignment: .leading, spacing: LibraryLayoutMetrics.gridGap) {
            ForEach(Array(pairs.enumerated()), id: \.offset) { _, pair in
                HStack(alignment: .top, spacing: LibraryLayoutMetrics.gridGap) {
                    ForEach(0..<2, id: \.self) { i in
                        if i < pair.count {
                            if let m = pair[i] {
                                row(m, flat: flat) { LibraryGridCell(model: m) }
                                    .frame(maxWidth: .infinity)
                                    .background(GeometryReader { g in
                                        Color.clear.preference(key: LibraryFramesKey.self, value: [m.id: g.frame(in: .named(contentSpace))])
                                    })
                            } else {
                                likedRow { LibraryGridCell(model: likedModel) }.frame(maxWidth: .infinity)
                            }
                        } else {
                            Color.clear.frame(maxWidth: .infinity, maxHeight: 1)
                        }
                    }
                }
            }
        }
        .padding(.top, 8)
        .onPreferenceChange(LibraryFramesKey.self) { gridFrames = $0 }
    }

    /// Liked Songs: always first, never dragged; long-press opens its menu in both modes (DECISIONS).
    private func likedRow<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        content()
            .pressable(.row, onTap: { nav.push(.likedSongs) }, onLongPress: { menu = likedMenu() })
    }

    @ViewBuilder
    private func row<C: View>(_ m: LibraryRowModel, flat: Bool, @ViewBuilder content: () -> C) -> some View {
        let e = m.entry!
        let lifted = drag.lift?.id == e.id
        let target = drag.targetFolder == e.id
        if flat {
            content().pressable(.row, onTap: { open(e) }, onLongPress: { menu = entryMenu(e) })
        } else {
            content()
                .background { if target { theme.fg(0.14).overlay(Rectangle().strokeBorder(theme.accentInk, lineWidth: 2)) } }
                .background { if lifted { theme.cardHover.shadow(color: .black.opacity(0.45), radius: 12, y: 8) } }
                // Tap opens; the 380 ms hold (drag or menu) is the scroll view's recognizer.
                .pressable(.row, onTap: { open(e) })
                .scaleEffect(lifted ? 1.02 : 1)
                .offset(drag.offset(for: e.id))
                .zIndex(lifted ? 1 : 0)
                .animation(lifted ? nil : .timingCurve(0.2, 0, 0, 1, duration: 0.18), value: drag.lift?.target)
        }
    }

    // MARK: - Drag

    /// Tree mode only: the rows, a dragged folder shutting, and what a drop or hold does.
    private func wireDrag() {
        let showing = showing
        drag.rows = { currentRows() }
        drag.canEnter = { id, folder in
            LibraryArrangement.fits(showing.arrangement.entry(id), into: showing.rows.first { $0.id == folder })
        }
        drag.willLift = { id in
            guard showing.arrangement.entry(id)?.kind == .folder, openFolders.contains(id), shut == nil else { return false }
            shut = id
            return true
        }
        drag.coveredBottom = Shell.contentBottom - 24
        drag.onFinish = { finishDrag($0) }
    }

    /// Drag rows in content coordinates. The list has fixed 80 pt rows; the grid is measured.
    private func currentRows() -> [LibraryDrag.Row] {
        guard !showing.flat else { return [] }
        let shown = showing.rows
        if grid {
            return shown.compactMap { r in gridFrames[r.id].map { LibraryDrag.Row(id: r.id, folder: r.entry.kind == .folder, rect: $0) } }
        }
        let width = max(0, listWidth - 2 * Spacing.gutter)
        let y0: CGFloat = showing.showLiked ? LibraryLayoutMetrics.listRow : 0
        return shown.enumerated().map { i, r in
            LibraryDrag.Row(id: r.id, folder: r.entry.kind == .folder,
                            rect: CGRect(x: Spacing.gutter, y: y0 + CGFloat(i) * LibraryLayoutMetrics.listRow, width: width, height: LibraryLayoutMetrics.listRow))
        }
    }

    private func finishDrag(_ outcome: LibraryDragController.Outcome?) {
        // The list as it is now (a dragged folder shows shut).
        let a = showing.arrangement
        switch outcome {
        case .hold(let id):
            shut = nil
            if let e = a.entry(id) { menu = entryMenu(e) }
        case let .drop(id, to, into, rows):
            var t = Transaction(); t.disablesAnimations = true
            withTransaction(t) {
                let open = openFolders, dragged = shut
                let next = a.dropping(id: id, to: to, into: into, rows: rows, shown: showing.rows) { open.contains($0) && $0 != dragged }
                shut = nil
                store.arrange(next)
            }
        case nil:
            withAnimation(.timingCurve(0.2, 0, 0, 1, duration: 0.2)) { shut = nil }
        }
    }

    // MARK: - Taps and menus (5.2.9)

    private func open(_ e: LibraryEntry) {
        switch e.kind {
        case .playlist: nav.push(.playlist(id: e.id))
        case .album: nav.push(.album(id: e.id))
        case .artist: nav.push(.artist(id: e.id))
        case .folder:
            if openFolders.contains(e.id) { openFolders.remove(e.id) } else { openFolders.insert(e.id) }
            LibraryOpenFolders.save(openFolders)
        }
    }

    /// "Add to queue" and "Play" of a card's menu, without its header (library menus have none).
    private func playItems(_ card: MenuSheet) -> [MenuItem] { Array(card.items.prefix { $0.kind != .separator }) }

    private func likedMenu() -> MenuSheet { MenuSheet(items: playItems(CardMenuBuilder(app: app).likedSongs())) }

    private func togglePin(_ id: String) {
        let next = LibraryArrangement.togglingPin(pinned, id: id)
        let prefs = prefs
        Task { try? await prefs.update(["libraryPinned": .array(next.map(JSONValue.string))]) }
    }

    private func entryMenu(_ e: LibraryEntry) -> MenuSheet {
        let store = store, nav = nav, account = account
        let cards = CardMenuBuilder(app: app)
        let isPinned = pinned.contains(e.id)
        switch e.kind {
        case .folder:
            return MenuSheet(items: [
                MenuItem(L("Rename"), icon: .edit) { naming = LibraryNaming(kind: .rename(id: e.id), name: e.name) },
                MenuItem(L("Choose photo"), icon: .photo) { photoItem = nil; photoFolder = e.id },
                MenuItem(L("Delete"), icon: .trash, danger: true) {
                    confirm = ConfirmDialog(message: L("Delete \"{name}\"?", ["name": e.name]), confirm: L("Delete"), destructive: true) {
                        store.deleteFolder(e.id)
                    }
                },
            ])
        case .album:
            let artist = e.album?.artist
            var items = playItems(cards.album(e.id, name: e.name, artist: artist?.name, artistId: artist?.id)) + [.separator,
                         MenuItem(isPinned ? L("Unpin album") : L("Pin album")) { togglePin(e.id) }]
            if let artistId = artist?.id, !artistId.isEmpty { items.append(MenuItem(L("Go to artist")) { nav.push(.artist(id: artistId)) }) }
            items.append(MenuItem(L("Share")) { TrackMenuBuilder.share(.album(id: e.id), title: e.name, by: artist?.name, account: account) })
            items.append(MenuItem(L("Remove from Your Library")) { store.removeSavedAlbum(e.id) })
            return MenuSheet(items: items)
        case .artist:
            return MenuSheet(items: playItems(cards.artist(e.id, name: e.name)) + [.separator,
                MenuItem(isPinned ? L("Unpin artist") : L("Pin artist")) { togglePin(e.id) },
                MenuItem(L("Share")) { TrackMenuBuilder.share(.artist(id: e.id), title: e.name, by: nil, account: account) },
                MenuItem(L("Unfollow")) { store.unfollowArtist(e.id) },
            ])
        case .playlist:
            return MenuSheet(items: playItems(cards.playlist(e.id, name: e.name)) + [.separator,
                MenuItem(isPinned ? L("Unpin playlist") : L("Pin playlist")) { togglePin(e.id) },
                MenuItem(L("Edit details")) {
                    store.pendingEditDetails = e.id
                    nav.push(.playlist(id: e.id))
                },
                MenuItem(L("Delete"), icon: .trash, danger: true) {
                    confirm = ConfirmDialog(message: L("Delete \"{name}\"?", ["name": e.name]), confirm: L("Delete"), destructive: true) {
                        Task { _ = await store.deletePlaylist(e.id, name: e.name) }
                    }
                },
            ])
        }
    }

    // MARK: - Create (5.2.10)

    private func openCreate() {
        menu = MenuSheet(items: LibraryCreate.items(
            playlist: { naming = LibraryNaming(kind: .playlist) },
            folder: { naming = LibraryNaming(kind: .folder) }))
    }

    private func submitNaming(_ n: LibraryNaming, _ name: String) {
        switch n.kind {
        case .playlist: Task { await store.createPlaylist(name: name) }
        case .folder: store.createFolder(name)
        case .rename(let id): if showing.arrangement.entry(id)?.name != name { store.renameFolder(id, name: name) }
        }
    }

    private func uploadFolderPhoto(_ item: PhotosPickerItem?) {
        guard let item, let id = photoFolder else { return }
        photoFolder = nil
        Task {
            guard let data = try? await item.loadTransferable(type: Data.self),
                  let jpeg = UIImage(data: data).flatMap({ LibraryStore.coverJPEG($0) }) else { return }
            store.setFolderCover(id, jpeg: jpeg)
            photoItem = nil
        }
    }

    // MARK: - Empty states (5.2.13)

    private func emptyBlock(_ s: LibraryEmptyState) -> some View {
        let (title, line, button): (String, String, Bool) = {
            switch s {
            case .nothingDownloaded: (L("Nothing downloaded"), L("Download a playlist or album while you have a connection and it shows here."), false)
            case .createFirst: (L("Create your first playlist"), L("It's easy, we'll help you."), true)
            case .noMatch(let q): (L("Couldn’t find “{query}”", ["query": q]), L("Try a different playlist, album or artist name."), false)
            case .noArtists: (L("No artists yet"), L("Follow an artist and they show up here."), false)
            case .noAlbums: (L("Save your first album"), L("Add an album to Your Library and it shows up here."), false)
            }
        }()
        return VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.fg)
            Text(line).font(.system(size: 13)).foregroundStyle(theme.fgSub).padding(.bottom, 6)
            if button {
                Button { openCreate() } label: {
                    Text(L("Create playlist")).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.onFg)
                        .padding(.horizontal, 16).frame(minHeight: 32).background(theme.fg, in: Capsule())
                }
                .buttonStyle(.pressFade)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 24).padding(.bottom, 8)
    }
}

private struct LibraryFramesKey: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) { value.merge(nextValue()) { $1 } }
}


/// The "+" sheet: a plain playlist or a folder.
enum LibraryCreate {
    static func items(playlist: @escaping () -> Void, folder: @escaping () -> Void) -> [MenuItem] {
        [
            MenuItem(L("Playlist"), icon: .playlist, action: playlist),
            MenuItem(L("Folder"), icon: .folder, action: folder),
        ]
    }
}

/// Where a dragged row lands: a 2 pt accent line with a ring at its start, in the list's own
/// coordinates. Nothing while it would land where it started or in a folder.
struct LibraryDropLine: View {
    var rect: CGRect?
    @Environment(\.theme) private var theme

    var body: some View {
        if let r = rect {
            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: 1).fill(theme.accentInk).frame(width: r.width, height: 2)
                Circle().fill(theme.page).overlay(Circle().strokeBorder(theme.accentInk, lineWidth: 2))
                    .frame(width: 8, height: 8).offset(x: -4)
            }
            .offset(x: r.minX, y: r.minY)
            .allowsHitTesting(false)
        }
    }
}

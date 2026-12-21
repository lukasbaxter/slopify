import SwiftUI

/// A user playlist (UI.md 6.3.2-6.3.4, 6.3.11): hero with the cover and title as "Edit details"
/// buttons, action row, the songs (art, ⋯ with "Remove from this playlist"), Recommended.
/// Songs reorder by hold-to-drag, the same feel as Your Library: hold lifts the row, the others
/// slide aside, the list scrolls near the edges, the drop moves that one place on the server;
/// hold and let go without moving opens the song menu (owner decision, DECISIONS: reorder
/// works by touch).
struct PlaylistView: View {
    let id: String

    @Environment(AppModel.self) private var app
    @Environment(Navigator.self) private var nav
    @Environment(Account.self) private var account
    @Environment(Connectivity.self) private var connectivity
    @Environment(Player.self) private var player
    @Environment(Playlists.self) private var playlists
    @Environment(OfflineStore.self) private var offline
    @Environment(LibraryStore.self) private var store
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss

    @State private var playlist: Playlist?
    /// The places of the playlist in order; each has its own id (a song can be there twice).
    @State private var entries: [PlaylistItem] = []
    @State private var loading = true
    @State private var failed = false
    @State private var hero: RGB?
    @State private var menu: MenuSheet?
    @State private var nameDialog: NameDialog?
    @State private var confirm: ConfirmDialog?
    @State private var editing: LibraryEditDetails?
    @State private var drag = LibraryDragController()
    @State private var listWidth: CGFloat = 0
    @State private var reco: [Track] = []
    @State private var recoLoading = false

    private var menus: TrackMenuBuilder { TrackMenuBuilder(app: app) { nameDialog = $0 } }
    private var tracks: [Track] { entries.map(\.track) }
    private var summary: PlaylistSummary? { playlists.list.first { $0.id == id } }
    private var name: String? { playlist?.name ?? summary?.name }
    private var art: String? { playlist?.art ?? summary?.art }
    private var heroColor: RGB { hero ?? ColorMath.detailHero() }
    private var source: PlayBody.Source { .playlist(id: id) }
    private var isContext: Bool { player.isContext(.playlist, id: id) }

    var body: some View {
        page
        .contextMenuSheet($menu)
        .nameDialog($nameDialog)
        .confirmDialog($confirm)
        .overlayCover(item: $editing) { e, close in
            LibraryEditDetailsDialog(edit: e, close: close) { name, jpeg in
                guard let p = summary ?? playlist.map(Self.summary) else { return }
                Task { if await store.edit(p, name: name, jpeg: jpeg) { await load() } }
            }
        }
        .task {
            if let d = store.details[id] { apply(d) }
            await load()
            openPendingEdit()
        }
        // Songs added from a menu here, or anything changed on another device.
        .onChange(of: playlists.revision[id]) { _, _ in Task { await load() } }
        .onChange(of: store.remoteChanges) { _, _ in Task { await load() } }
    }

    private var page: some View {
        DetailScaffold(title: name ?? "", heroColor: heroColor, onRefresh: { await load() }) {
            HeroHeader(color: heroColor, title: name, onTitleTap: openEdit) {
                Button(action: openEdit) {
                    CoverImage(.art(art), size: 250, shape: .rounded(Radius.art), placeholder: .cardHover)
                }
                .buttonStyle(.pressPlain)
                .accessibilityLabel(L("Choose photo"))
            } meta: {
                HeroOwner(name: account.user?.name ?? L("You"), action: { nav.push(.profile) }) {
                    Avatar(art: account.user?.avatar, name: account.user?.name, size: 20, drawer: true)
                }
                if !loading || !entries.isEmpty { Text(LibraryText.playlistStats(tracks: tracks)) }
            }
            ActionRow(heroColor: heroColor) {
                if !tracks.isEmpty { OfflineDownloadButton(actions: download) }
                IconButton(.dots24, label: L("More options")) { menu = heroMenu() }
            } trailing: {
                IconButton(on: player.shuffle != .off, label: player.shuffle == .off ? L("Enable shuffle") : L("Disable shuffle"),
                           action: { player.setShuffle(player.shuffle == .off ? .on : .off) }) {
                    ShuffleGlyph(mode: player.shuffle == .smart ? .smart : player.shuffle == .on ? .on : .off, size: 24)
                }
                BigPlayButton(playing: isContext && player.isPlaying) { LibraryPlay.page(player, source, tracks: tracks, isContext: isContext) }
                    .padding(.leading, 4)
            }
            trackList
            recommended
        }
    }

    // MARK: - Songs

    @ViewBuilder
    private var trackList: some View {
        let off = connectivity.offline
        if entries.isEmpty && loading {
            SkeletonRows(count: 8, art: true)
        } else if entries.isEmpty {
            PlaceholderNote(text: failed
                ? (off ? L("Not available offline. Open it once with a connection, or download it.") : L("Couldn’t load this — try again."))
                : L("This playlist is empty."))
        } else {
            LazyVStack(spacing: 0) {
                ForEach(Array(entries.enumerated()), id: \.element.id) { i, e in
                    let lifted = drag.lift?.id == e.id
                    TrackRow(track: e.track, showArt: true, isCurrent: player.isCurrent(e.track), isPlaying: player.isPlaying,
                             isDownloaded: offline.has(e.track.id),
                             isUnavailable: off && !offline.has(e.track.id),
                             onTap: { LibraryPlay.row(player, source, tracks: tracks, at: i, isContext: isContext) },
                             onMore: { menu = trackMenu(e) },
                             onArt: { if !e.track.album.id.isEmpty { nav.push(.album(id: e.track.album.id)) } },
                             onTouchDown: { player.prewarm(e.track) })
                        .frame(height: Shell.trackRow)
                        .background { if lifted { theme.cardHover.shadow(color: .black.opacity(0.45), radius: 12, y: 8) } }
                        .scaleEffect(lifted ? 1.02 : 1)
                        .offset(drag.offset(for: e.id))
                        .zIndex(lifted ? 1 : 0)
                        .animation(lifted ? nil : .timingCurve(0.2, 0, 0, 1, duration: 0.18), value: drag.lift?.target)
                }
            }
            .overlay(alignment: .topLeading) { LibraryDropLine(rect: drag.dropLine) }
            .background(GeometryReader { g in
                Color.clear.onAppear { listWidth = g.size.width }.onChange(of: g.size.width) { _, w in listWidth = w }
            })
            // The hold-to-drag recognizer goes on the page's scroll view; points are in this list's space.
            .background(LibraryDragProbe(drag: drag))
            .onAppear { wireDrag() }
        }
    }

    // MARK: - Hold to drag

    /// The rows (fixed 64 pt, so the lazy list needs no measuring) and what a drop or hold does.
    private func wireDrag() {
        drag.rows = { songRows() }
        drag.canEnter = { _, _ in false }
        drag.coveredTop = Shell.topBar
        drag.coveredBottom = Shell.contentBottom - 24
        drag.onFinish = { finishSongDrag($0) }
    }

    private func songRows() -> [LibraryDrag.Row] {
        entries.enumerated().map { i, e in
            LibraryDrag.Row(id: e.id, folder: false, rect: CGRect(x: 0, y: CGFloat(i) * Shell.trackRow, width: listWidth, height: Shell.trackRow))
        }
    }

    /// Nothing to arrange with one song or offline: a hold is then just the menu.
    private func finishSongDrag(_ outcome: LibraryDragController.Outcome?) {
        let canMove = entries.count > 1 && !connectivity.offline
        switch outcome {
        case .hold(let key):
            if let e = entries.first(where: { $0.id == key }) { menu = trackMenu(e) }
        case let .drop(key, to, _, rows):
            guard canMove, let from = rows.firstIndex(of: key) else { return }
            var t = Transaction(); t.disablesAnimations = true
            withTransaction(t) { move(from: from, to: to) }
        case nil:
            break
        }
    }

    private func trackMenu(_ e: PlaylistItem) -> MenuSheet {
        menus.sheet(e.track, remove: { _ in remove(e) })
    }

    // MARK: - Recommended (6.3.4)

    @ViewBuilder
    private var recommended: some View {
        if !loading && !connectivity.offline && (recoLoading || !reco.isEmpty) {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(L("Recommended")).textStyle(.sectionDetail).foregroundStyle(theme.fg)
                    Text(L("Based on what’s in this playlist")).font(.system(size: 13)).foregroundStyle(theme.fgSub)
                }
                .padding(.horizontal, Spacing.gutter).padding(.bottom, 8)
                if recoLoading && reco.isEmpty {
                    PlaceholderNote(text: L("Finding songs…"))
                } else {
                    ForEach(reco) { t in
                        HStack(spacing: 0) {
                            // Played as a list of their own: they are not in the playlist, so its
                            // page must not show itself as playing.
                            TrackRow(track: t, showArt: true, isCurrent: player.isCurrent(t),
                                     onTap: { player.play(tracks: reco, startAt: reco.firstIndex(of: t) ?? 0, name: L("Recommended")) },
                                     onArt: { nav.push(.album(id: t.album.id)) },
                                     onTouchDown: { player.prewarm(t) })
                                .padding(.trailing, -Spacing.gutter)
                            Button { addRecommended(t) } label: {
                                Text(L("Add")).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                                    .padding(.horizontal, 16).frame(minHeight: 32)
                                    .overlay(Capsule().strokeBorder(theme.fgDim, lineWidth: 1))
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(.pressFade)
                            .padding(.leading, 12)
                            .padding(.trailing, Spacing.gutter)
                        }
                    }
                    Button { Task { await loadRecommended() } } label: {
                        Text(L("Refresh")).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                            .padding(.vertical, 14).padding(.horizontal, 16)
                    }
                    .buttonStyle(.pressFade)
                }
            }
            .padding(.top, 24 + 16)
        }
    }

    // MARK: - Data

    private static func summary(_ p: Playlist) -> PlaylistSummary {
        PlaylistSummary(id: p.id, name: p.name, art: p.art, trackCount: p.trackCount, durationMs: p.durationMs, createdAt: p.createdAt, updatedAt: p.updatedAt)
    }

    private func apply(_ p: Playlist) {
        playlist = p
        if entries != p.items { entries = p.items }
    }

    private func load() async {
        do {
            let p = try await account.api.call(Routes.playlist, params: .init(id: id))
            store.remember(p)
            apply(p)
            failed = false
        } catch {
            // Offline and never opened in this run: the downloaded songs still show.
            let held = offline.downloadedTracks(of: id)
            if entries.isEmpty && !held.isEmpty {
                entries = held.enumerated().map { PlaylistItem(id: "held-\($0.offset)", addedAt: 0, track: $0.element) }
            }
            failed = entries.isEmpty
        }
        loading = false
        await sampleHero()
        if reco.isEmpty { await loadRecommended() }
    }

    private func sampleHero() async {
        let sampled = await ArtworkColor.shared.vibrant(account.api.artURL(art, size: 120))
        hero = ColorMath.detailHero(sampled: sampled)
    }

    /// Asking again brings other songs ("Refresh").
    private func loadRecommended() async {
        guard !connectivity.offline else { return }
        recoLoading = true
        defer { recoLoading = false }
        let items = (try? await account.api.call(Routes.playlistRecommended, params: .init(id: id), query: .init(limit: 10))) ?? []
        reco = items.filter { !app.hidden.isHidden($0.id) }
    }

    private func addRecommended(_ t: Track) {
        reco.removeAll { $0.id == t.id }
        // The shared add: its revision bump reloads this page.
        guard let p = summary ?? playlist.map(Self.summary) else { return }
        menus.add([t], to: p)
    }

    /// Takes one place out, by its own id (the same song elsewhere in the list stays).
    private func remove(_ e: PlaylistItem) {
        guard let pos = entries.firstIndex(where: { $0.id == e.id }) else { return }
        entries.remove(at: pos)
        Task {
            do {
                _ = try await account.api.call(Routes.removePlaylistItem, params: .init(id: id, itemId: e.id))
                ToastCenter.shared.show(L("Removed from playlist"))
                await playlists.refresh()
            } catch {
                ToastCenter.shared.show(L("Could not remove: {error}", ["error": error.localizedDescription]))
                await load()
            }
        }
    }

    /// Optimistic: move here first, then tell the server where that place went; toast and
    /// reload on failure.
    private func move(from: Int, to: Int) {
        guard from != to, entries.indices.contains(from), entries.indices.contains(to) else { return }
        let item = entries[from]
        entries = LibraryText.moved(entries, from: from, to: to)
        Task {
            do { _ = try await account.api.call(Routes.movePlaylistItem, params: .init(id: id, itemId: item.id), body: .init(to: to)) }
            catch {
                ToastCenter.shared.show(L("Could not reorder: {error}", ["error": error.localizedDescription]))
                await load()
            }
        }
    }

    // MARK: - Menus and dialogs

    private func heroMenu() -> MenuSheet {
        let tracks = tracks
        let title = name ?? ""
        let player = player, nav = nav, store = store, menus = menus
        var items: [MenuItem] = [
            MenuItem(L("Add to queue"), icon: .queue, offline: true) { player.addToQueue(tracks) },
            MenuItem(L("Go to radio"), icon: .radio) { nav.open(.radio(seed: RadioSeed(kind: .playlist, id: id), name: title.isEmpty ? nil : title)) },
        ]
        if !tracks.isEmpty {
            var sub: [MenuItem] = [MenuItem(L("New playlist"), icon: .plus) { nameDialog = menus.newPlaylistDialog(seed: tracks.first) }]
            sub += playlists.list.filter { $0.id != id }.map { other in
                MenuItem(other.name) { menus.add(tracks, to: other) }
            }
            items.append(MenuItem(L("Add to playlist"), icon: .plus, sub: sub))
        }
        // "Download as zip" is out (DECISIONS 5).
        items += download.menuItems
        items.append(.separator)
        items.append(MenuItem(L("Edit details"), icon: .edit) { openEdit() })
        items.append(MenuItem(L("Delete"), icon: .trash, danger: true) {
            confirm = ConfirmDialog(message: L("Delete \"{name}\"?", ["name": title]), confirm: L("Delete"), destructive: true) {
                Task { if await store.deletePlaylist(id, name: title) { dismiss() } }
            }
        })
        let header = MenuHeader(art: .cover(.art(art)), title: title, subtitle: L("Playlist"))
        return MenuSheet(header: header, items: connectivity.offline ? MenuItem.offlineSubset(items) : items)
    }

    private var download: OfflineCollectionActions {
        OfflineCollectionActions(store: offline, id: id, name: name ?? "", kind: .playlist, tracks: tracks) { confirm = $0 }
    }

    private func openEdit() {
        guard playlist != nil else { return }
        editing = LibraryEditDetails(id: id, art: art, name: name ?? "")
    }

    /// "Edit details" from Your Library: open the dialog 300 ms after the page.
    private func openPendingEdit() {
        guard store.pendingEditDetails == id else { return }
        store.pendingEditDetails = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { openEdit() }
    }
}

/// What a tap on a song row or on the big play button does on a page that is one of the
/// server's own lists (a playlist, Liked Songs).
@MainActor
enum LibraryPlay {
    /// Play the page's songs from `index`, or pause/resume when that row is already the
    /// current song of this page. Offline only the downloaded songs play (the player sees to it).
    static func row(_ player: Player, _ source: PlayBody.Source, tracks: [Track], at index: Int, isContext: Bool) {
        guard tracks.indices.contains(index) else { return }
        if isContext, player.isCurrent(tracks[index]) { player.togglePlay(); return }
        player.play(source, tracks: tracks, startAt: index)
    }

    /// The page's play button: pause/resume when this page is what plays, else start it (with
    /// shuffle on the server picks the first song).
    static func page(_ player: Player, _ source: PlayBody.Source, tracks: [Track], isContext: Bool) {
        if isContext, player.current != nil { player.togglePlay(); return }
        guard !tracks.isEmpty else { return }
        player.play(source, tracks: tracks, startAt: player.shuffle == .off ? 0 : nil)
    }
}

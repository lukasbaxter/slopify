import SwiftUI

/// Album page (UI.md 6.3.2-6.3.4): hero, action row, the album's songs (no art, no numbers).
/// A song link opens it with that row lit and centred.
struct AlbumView: View {
    let id: String
    /// A song to mark (a shared link to a song opens its album).
    var highlightTrack: String? = nil

    @Environment(AppModel.self) private var app
    @Environment(Player.self) private var player
    @Environment(Likes.self) private var likes
    @Environment(OfflineStore.self) private var offline
    @Environment(Connectivity.self) private var connectivity
    @State private var model: DetailAlbumModel
    @State private var actions = DetailActions()
    @State private var scrolledToHighlight = false

    init(id: String, highlightTrack: String? = nil) {
        self.id = id
        self.highlightTrack = highlightTrack
        _model = State(initialValue: DetailAlbumModel(id: id))
    }

    private var album: Album? { model.album }
    private var source: PlayBody.Source { .album(id: id) }
    private var here: Bool { player.isContext(.album, id: id) }
    private var saved: Bool { likes.isLiked(id, kind: .album) }

    var body: some View {
        @Bindable var actions = actions
        let hero = model.hero
        ScrollViewReader { proxy in
            DetailScaffold(title: album?.title ?? "", heroColor: hero, onRefresh: { await load() }) {
                header(hero)
                ActionRow(heroColor: hero) { leadingActions } trailing: { trailingActions }
                trackList
            }
            .onChange(of: model.tracks.count) { _, _ in scrollToHighlight(proxy) }
            .onAppear { scrollToHighlight(proxy) }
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

    // MARK: Hero

    private func header(_ hero: RGB) -> some View {
        HeroHeader(color: hero, title: album?.title) {
            CoverImage(.art(album?.art), size: 250, placeholder: .chip)
        } meta: {
            if let a = album, !a.artist.id.isEmpty {
                let open = { app.nav.push(.artist(id: a.artist.id)) }
                if model.ownerKnown && model.ownerArt == nil {
                    // No picture of the artist: the name alone, no empty disc before it.
                    Text(a.artist.name).font(.system(size: 13, weight: .bold)).foregroundStyle(Color.white)
                        .onTapGesture(perform: open)
                } else {
                    HeroOwner(name: a.artist.name, action: open) {
                        CoverImage(.art(model.ownerArt), size: 20, shape: .circle, placeholder: .none)
                    }
                }
            }
            if let a = album {
                Text(DetailLogic.albumStats(a))
            }
        }
    }

    // MARK: Actions

    @ViewBuilder private var leadingActions: some View {
        IconButton(saved ? .heartFilled : .heart, on: saved, label: saved ? L("Remove from Your Library") : L("Save to Your Library")) {
            toggleSave()
        }
        if !model.tracks.isEmpty { OfflineDownloadButton(actions: download) }
        IconButton(.dots24, label: L("More options for {name}", ["name": album?.title ?? ""])) { openPageMenu() }
    }

    private var download: OfflineCollectionActions {
        OfflineCollectionActions(store: offline, id: id, name: album?.title ?? "", kind: .album, tracks: model.tracks) { [actions] in actions.confirm = $0 }
    }

    @ViewBuilder private var trailingActions: some View {
        let shuffled = player.shuffle != .off
        IconButton(on: shuffled, label: shuffled ? L("Disable shuffle") : L("Enable shuffle"), action: {
            player.setShuffle(shuffled ? .off : .on)
        }) { ShuffleGlyph(mode: .off, size: 24) }
        BigPlayButton(playing: here && player.isPlaying) {
            if here { player.togglePlay() } else if !model.tracks.isEmpty { player.play(source, tracks: model.tracks) }
        }
        .padding(.leading, 4)
    }

    /// Save to Your Library: the heart flips at once; the toast follows the server.
    private func toggleSave() {
        let on = !saved
        Task {
            do {
                try await likes.set(id, kind: .album, liked: on)
                ToastCenter.shared.show(on ? L("Added to Your Library") : L("Removed from Your Library"))
            } catch {
                ToastCenter.shared.show(L("Could not update: {error}", ["error": DetailActions.message(error)]))
            }
        }
    }

    private func openPageMenu() {
        guard let a = album else { return }
        let tracks = model.tracks
        let leadId = a.artist.id.isEmpty ? nil : a.artist.id
        var items: [MenuItem] = [
            MenuItem(L("Add to queue"), icon: .queue, offline: true) { player.addToQueue(tracks) },
            MenuItem(L("Go to radio"), icon: .radio) { app.nav.open(.radio(seed: RadioSeed(kind: .album, id: id), name: a.title)) },
        ]
        if !tracks.isEmpty { items.append(MenuItem(L("Add to playlist"), icon: .plus, sub: actions.playlistSub(tracks: tracks, app: app))) }
        if let leadId { items.append(MenuItem(L("Go to artist"), icon: .artist, offline: true) { app.nav.push(.artist(id: leadId)) }) }
        items.append(MenuItem(saved ? L("Remove from Your Library") : L("Save to Your Library"), icon: saved ? .heartFilled : .heart) { toggleSave() })
        items.append(MenuItem(L("Share"), icon: .share) {
            TrackMenuBuilder.share(.album(id: id), title: a.title, by: leadId == nil ? nil : a.artist.name, account: app.account)
        })
        items += download.menuItems
        let header = MenuHeader(art: .cover(.init(a)), title: a.title, subtitle: leadId == nil ? L("Album") : a.artist.name)
        actions.menu = MenuSheet(header: header, items: connectivity.offline ? MenuItem.offlineSubset(items) : MenuItem.tidy(items))
    }

    // MARK: Tracks

    @ViewBuilder private var trackList: some View {
        let tracks = model.tracks
        if tracks.isEmpty {
            if model.loading { SkeletonRows(count: 8) }
            else if let note = model.emptyNote { PlaceholderNote(text: note) }
        } else {
            let off = connectivity.offline
            VStack(spacing: 0) {
                ForEach(Array(tracks.enumerated()), id: \.offset) { i, t in
                    let current = player.isCurrent(t)
                    let held = offline.has(t.id)
                    TrackRow(track: t, isCurrent: current, isPlaying: current && player.isPlaying,
                             isDownloaded: held, isUnavailable: off && !held,
                             isHighlighted: t.id == highlightTrack,
                             onTap: { if current { player.togglePlay() } else { player.play(source, tracks: tracks, startAt: i) } },
                             onMore: { actions.openTrackMenu(t, app: app) },
                             onTouchDown: { player.prewarm(t) })
                    .id(t.id)
                }
            }
        }
    }

    private func scrollToHighlight(_ proxy: ScrollViewProxy) {
        guard let hl = highlightTrack, !scrolledToHighlight, model.tracks.contains(where: { $0.id == hl }) else { return }
        scrolledToHighlight = true
        DispatchQueue.main.async { withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo(hl, anchor: .center) } }
    }
}

import SwiftUI
import PhotosUI

/// Profile (UI.md 7.4): grey hero with the 128 pt avatar (tap to change it), Edit + ⋯, then
/// this month's top artists and top tracks (the server's count of the last four weeks) and
/// the account's playlists.
struct ProfileView: View {
    @Environment(AppModel.self) private var app
    @Environment(Account.self) private var account
    @Environment(Navigator.self) private var nav
    @Environment(Player.self) private var player
    @Environment(Playlists.self) private var playlistStore
    @Environment(\.theme) private var theme

    @State private var loading = true
    @State private var error: String?
    @State private var tracks: [Track] = []
    @State private var artists: [ArtistSummary] = []
    @State private var showAllTracks = false
    @State private var pickerOpen = false
    @State private var picked: PhotosPickerItem?
    @State private var menuOpen = false
    @State private var trackMenu: MenuSheet?
    @State private var nameDialog: NameDialog?

    private var name: String { account.user?.name.isEmpty == false ? account.user!.name : L("You") }

    private var playlists: [PlaylistSummary] { playlistStore.list }

    var body: some View {
        DetailScaffold(title: name, heroColor: Theme.Fixed.profileHero) {
            AccountProfileHero(name: name, art: account.user?.avatar, playlistCount: playlists.count) { pickerOpen = true }
            actions
            VStack(alignment: .leading, spacing: 0) {
                if let error { ErrorBanner(message: error).padding(.horizontal, Spacing.gutter).padding(.top, 8) }
                if !artists.isEmpty { artistsSection(first: true) }
                if !tracks.isEmpty { tracksSection(first: artists.isEmpty) }
                if !playlists.isEmpty { playlistsSection(first: artists.isEmpty && tracks.isEmpty) }
                if loading { PlaceholderNote(text: L("Loading…")) }
            }
            .padding(.top, 8).padding(.bottom, 24)
        }
        .photosPicker(isPresented: $pickerOpen, selection: $picked, matching: .images)
        .onChange(of: picked) { _, item in
            guard let item else { return }
            picked = nil
            Task { await AccountProfileActions.upload(try? await item.loadTransferable(type: Data.self), account: account) }
        }
        .overlayCover(item: Binding(get: { menuOpen ? AccountProfileMenuToken() : nil }, set: { menuOpen = $0 != nil })) { _, dismiss in
            SheetHost(dismiss: dismiss) {
                AccountProfileMenu(name: name, hasPhoto: account.user?.avatar != nil,
                                   onPhoto: { pickerOpen = true },
                                   onRemovePhoto: { Task { await AccountProfileActions.removePhoto(account: account) } },
                                   onRename: { nameDialog = AccountProfileActions.renameDialog(account: account) },
                                   onSettings: { nav.push(.settings) })
            }
        }
        .contextMenuSheet($trackMenu)
        .nameDialog($nameDialog)
        .task { await load() }
    }

    // MARK: actions row

    private var actions: some View {
        HStack(spacing: 8) {
            AccountPill(L("Edit")) { pickerOpen = true }
            Button { menuOpen = true } label: {
                IconView(.dots, size: 24).foregroundStyle(theme.fgDim).frame(width: 32, height: 32)
            }
            .buttonStyle(.pressFade)
            .accessibilityLabel(L("More options"))
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Spacing.gutter).padding(.bottom, 8)
    }

    // MARK: sections

    private func head(_ title: String, first: Bool, sub: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).textStyle(.sectionDetail).foregroundStyle(theme.fg).lineLimit(2)
                .padding(.top, first ? 16 : 24).padding(.bottom, sub ? 4 : 12)
                .accessibilityAddTraits(.isHeader)
            if sub {
                Text(L("Only visible to you")).font(.system(size: 13)).foregroundStyle(theme.fgSub).padding(.bottom, 8)
            }
        }
        .padding(.horizontal, Spacing.gutter)
    }

    private func artistsSection(first: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            head(L("Top artists this month"), first: first, sub: true)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 12) {
                    ForEach(artists) { a in
                        MediaCard(.init(a), title: a.name, subtitle: L("Artist"), round: true, artSize: 120) {
                            nav.push(.artist(id: a.id))
                        }
                        .frame(width: 120)
                    }
                }
                .padding(.horizontal, Spacing.gutter)
            }
        }
    }

    private func tracksSection(first: Bool) -> some View {
        let shown = showAllTracks ? tracks : Array(tracks.prefix(5))
        return VStack(alignment: .leading, spacing: 0) {
            head(L("Top tracks this month"), first: first, sub: true)
            ForEach(Array(shown.enumerated()), id: \.element.id) { i, t in
                TrackRow(track: t, showArt: true, isCurrent: player.isCurrent(t),
                         isPlaying: player.isCurrent(t) && player.isPlaying,
                         onTap: { player.play(tracks: tracks, startAt: i, name: L("Top tracks this month")) },
                         onMore: { trackMenu = TrackMenuBuilder(app: app) { nameDialog = $0 }.sheet(t) },
                         onTouchDown: { player.prewarm(t) })
            }
            if tracks.count > 5 {
                AccountPill(showAllTracks ? L("See less") : L("See all")) { showAllTracks.toggle() }
                    .padding(.top, 8).padding(.horizontal, Spacing.gutter)
            }
        }
    }

    private func playlistsSection(first: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            head(L("Public Playlists"), first: first, sub: false)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 12) {
                    ForEach(playlists) { p in
                        MediaCard(.init(p), title: p.name, subtitle: L("By {name}", ["name": name]), artSize: 120) {
                            nav.push(.playlist(id: p.id))
                        }
                        .frame(width: 120)
                    }
                }
                .padding(.horizontal, Spacing.gutter)
            }
        }
    }

    // MARK: data

    private func load() async {
        if !playlistStore.loaded { Task { await playlistStore.refresh() } }
        do {
            let stats = try await account.api.call(Routes.historyStats, query: .init(range: ._4w, tzOffset: AccountProfileLogic.tzOffset()))
            tracks = stats.topTracks.prefix(10).map(\.track)
            artists = stats.topArtists.prefix(16).map(\.artist)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loading = false
    }
}

private struct AccountProfileMenuToken: Identifiable { var id: Int { 0 } }

/// The 7.4.1 hero: flat #4a4a4a fading into `--bg-base`, dark tokens on light themes.
private struct AccountProfileHero: View {
    var name: String
    var art: String?
    var playlistCount: Int
    var onAvatar: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.detailTopInset) private var topInset

    var body: some View {
        // What this view draws itself is on the hero too; the modifier below only reaches children.
        let ink = theme.heroIsland
        return VStack(spacing: 12) {
            Button(action: onAvatar) {
                AccountAvatar(art: art, name: name, size: 128, background: ink.sheet,
                              initialSize: 56, initialWeight: .heavy, initialColor: ink.fg)
                    .shadow(color: .black.opacity(0.5), radius: 12, y: 8)
            }
            .buttonStyle(.pressFade)
            .accessibilityLabel(L("Choose photo"))
            .padding(.bottom, 12)
            VStack(spacing: 4) {
                Text(name).font(.system(size: 24, weight: .heavy)).tracking(-0.3)
                    .foregroundStyle(ink.fg).lineLimit(2).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text(AccountProfileLogic.playlistCount(playlistCount)).font(.system(size: 13)).foregroundStyle(ink.fgSub)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Shell.topBar + topInset).padding(.horizontal, Spacing.gutter).padding(.bottom, 24)
        .background {
            ZStack {
                Theme.Fixed.profileHero.color
                LinearGradient(colors: [ink.page(0), ink.bgBase], startPoint: .top, endPoint: .bottom)
            }
            .ignoresSafeArea(edges: .top)
        }
        .heroIsland()
        .reportsHeroHeight()
    }
}

/// The ⋯ sheet: initial disc header, Change photo, Remove photo (when there is one), Change
/// name, Settings.
private struct AccountProfileMenu: View {
    var name: String
    var hasPhoto: Bool
    var onPhoto: () -> Void
    var onRemovePhoto: () -> Void
    var onRename: () -> Void
    var onSettings: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.closeSheet) private var closeSheet

    var body: some View {
        BottomSheetFrame {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().fill(Theme.Fixed.drawerAvatarFallback)
                        Text(AccountProfileLogic.initial(name)).font(.system(size: 22, weight: .bold)).foregroundStyle(.white)
                    }
                    .frame(width: 56, height: 56)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name).textStyle(.barTitle).foregroundStyle(theme.fg).lineLimit(1)
                        Text(L("Profile")).font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.top, 14).padding(.horizontal, 12).padding(.bottom, 12)
                .overlay(alignment: .bottom) { Rectangle().fill(theme.fg(0.1)).frame(height: 1) }
                .padding(.bottom, 6)
                .accessibilityElement(children: .combine)
                MenuList(header: nil, items: [
                    MenuItem(L("Change photo"), icon: .photo, action: onPhoto),
                    hasPhoto ? MenuItem(L("Remove photo"), icon: .trash, action: onRemovePhoto) : nil,
                    MenuItem(L("Change name"), icon: .edit, action: onRename),
                    MenuItem(L("Settings"), icon: .gear, action: onSettings),
                ].compactMap { $0 }) { item in closeSheet { item.action?() } }
            }
        }
    }
}

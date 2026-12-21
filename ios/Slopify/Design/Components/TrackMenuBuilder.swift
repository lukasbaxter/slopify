import SwiftUI

/// Wires `TrackMenu` to the app: the queue, likes, hidden songs, playlists, navigation, share.
///
///     @Environment(AppModel.self) private var app
///     @State private var menu: MenuSheet?
///     @State private var dialog: NameDialog?
///     ...
///     onMore: { menu = TrackMenuBuilder(app: app) { dialog = $0 }.sheet(t) }
///     ...
///     .contextMenuSheet($menu).nameDialog($dialog)
@MainActor
struct TrackMenuBuilder {
    let app: AppModel
    /// Presents the "New playlist" name prompt.
    var askName: (NameDialog) -> Void

    /// - `remove`: "Remove from this playlist" (a user playlist's own page).
    /// - `downloaded`: kept for offline, so "Add to queue" stays in the offline menu (the offline
    ///   store is asked too, so lists need not pass it).
    /// - `header` / `style` / `trailing`: the now playing ⋯ sheet.
    func sheet(_ t: Track, remove: ((Track) -> Void)? = nil, downloaded: Bool = false, style: TrackMenu.Style = .row,
               header: MenuHeader? = nil, trailing: [MenuItem] = []) -> MenuSheet {
        let playlists = app.playlists
        if !playlists.loaded { Task { await playlists.refresh() } }
        let state = TrackMenu.State(track: t, liked: app.likes.isLiked(t.id), excluded: app.hidden.isHidden(t.id),
                                    downloaded: downloaded || app.offline.has(t.id), offline: app.connectivity.offline,
                                    playlists: playlists.list, style: style, trailing: trailing)
        return MenuSheet(header: header ?? TrackMenu.header(t), items: TrackMenu.items(state, actions(remove: remove)))
    }

    func actions(remove: ((Track) -> Void)? = nil) -> TrackMenu.Actions {
        let app = app
        return TrackMenu.Actions(
            addToQueue: { t in app.player.addToQueue([t]) },
            newPlaylist: { t in askName(newPlaylistDialog(seed: t)) },
            addTo: { p, t in add([t], to: p) },
            remove: remove,
            like: { t, _ in like(t) },
            exclude: { t, on in exclude(t, on) },
            radio: { t in app.nav.open(.radio(seed: RadioSeed(kind: .track, id: t.id), name: t.title)) },
            openArtist: { id in app.nav.open(.artist(id: id)) },
            openAlbum: { id in app.nav.open(.album(id: id)) },
            share: { t in share(.track(id: t.id, albumId: t.album.id), title: t.title, by: TrackMenu.shareBy(t)) }
        )
    }

    // MARK: Actions

    /// "New playlist": prefilled with the seed's album, creates it with the seed in it.
    func newPlaylistDialog(seed: Track?) -> NameDialog {
        let playlists = app.playlists
        return NameDialog(title: L("New playlist"), initial: TrackMenu.newPlaylistName(seed), confirm: L("Create")) { name in
            let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { return }
            Task {
                do {
                    _ = try await playlists.create(name: name, tracks: seed.map { [$0] } ?? [])
                    ToastCenter.shared.show(seed != nil ? L("Added to {name}", ["name": name]) : L("Created {name}", ["name": name]))
                } catch {
                    ToastCenter.shared.show(L("Could not create playlist: {error}", ["error": error.localizedDescription]))
                }
            }
        }
    }

    /// Every "Add to playlist": asks about songs that are already there, then one toast.
    func add(_ tracks: [Track], to p: PlaylistSummary) {
        let playlists = app.playlists
        Task {
            do {
                let r = try await playlists.add(tracks, to: p)
                ToastCenter.shared.show(PlaylistAdd.toast(added: r.added, skipped: r.skipped, name: p.name))
            } catch {
                ToastCenter.shared.show(L("Could not add: {error}", ["error": error.localizedDescription]))
            }
        }
    }

    /// The heart flips at once; the toast follows the server; a flip that did not hold says "Not saved".
    func like(_ t: Track) {
        let likes = app.likes
        let was = likes.isLiked(t.id)
        Task {
            do {
                try await likes.set(t.id, liked: !was)
                ToastCenter.shared.show(was ? L("Removed from Liked Songs") : L("Added to Liked Songs"))
            } catch {
                ToastCenter.shared.show(L("Not saved: {error}", ["error": String(error.localizedDescription.prefix(60))]))
            }
        }
    }

    /// "Exclude from your taste profile": the server's hidden songs.
    func exclude(_ t: Track, _ excluded: Bool) {
        let hidden = app.hidden
        Task {
            do {
                try await hidden.set(t.id, hidden: excluded)
                ToastCenter.shared.show(excluded ? L("Excluded from your taste profile") : L("Included in your taste profile"))
            } catch {
                ToastCenter.shared.show(L("Not saved: {error}", ["error": String(error.localizedDescription.prefix(60))]))
            }
        }
    }

    /// The system share sheet with the page's address on the server's main address.
    func share(_ target: TrackMenu.ShareTarget, title: String, by: String?) {
        Self.share(target, title: title, by: by, account: app.account)
    }

    static func share(_ target: TrackMenu.ShareTarget, title: String, by: String?, account: Account) {
        guard let main = account.saved?.main, let url = TrackMenu.shareURL(main: main, target) else {
            ToastCenter.shared.show(L("Could not copy the link")); return
        }
        ShareSheet.present(url: url, title: TrackMenu.shareTitle(title, by: by))
    }
}

import SwiftUI

/// What the album and artist pages share: the open sheet / dialog, the page error banner, and
/// the rows both page menus have. Track rows use the shared `TrackMenuBuilder`.
@MainActor @Observable
final class DetailActions {
    var menu: MenuSheet?
    var nameDialog: NameDialog?
    var confirm: ConfirmDialog?
    /// The page's error banner (`.banner.error`), tap to dismiss.
    var error: String?

    private func menus(_ app: AppModel) -> TrackMenuBuilder {
        TrackMenuBuilder(app: app) { [weak self] d in self?.nameDialog = d }
    }

    func openTrackMenu(_ t: Track, app: AppModel) {
        menu = menus(app).sheet(t)
    }

    /// "Add to playlist" of a page menu: New playlist (seeded with the first song), then every
    /// playlist; all the page's songs go in one request.
    func playlistSub(tracks: [Track], app: AppModel) -> [MenuItem] {
        let menus = menus(app)
        var sub: [MenuItem] = [MenuItem(L("New playlist"), icon: .plus) { [weak self] in
            self?.nameDialog = menus.newPlaylistDialog(seed: tracks.first)
        }]
        sub += app.playlists.list.map { p in MenuItem(p.name) { menus.add(tracks, to: p) } }
        return sub
    }

    static func message(_ e: Error) -> String { (e as? LocalizedError)?.errorDescription ?? e.localizedDescription }
}

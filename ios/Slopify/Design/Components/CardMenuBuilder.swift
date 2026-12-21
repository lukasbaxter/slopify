import SwiftUI

/// Long-press menus for album, artist and playlist cards and tiles (owner 11-12: a long press opens
/// the menu on everything that has actions, like a track row). The items are Your Library's.
///
///     @State private var menu: MenuSheet?
///     MediaCard(...) { open() } onLongPress: { menu = CardMenuBuilder(app: app).album(a.id, ...) }
///     .contextMenuSheet($menu)
@MainActor
struct CardMenuBuilder {
    let app: AppModel

    func album(_ id: String, name: String, artist: String?, artistId: String?, art: String? = nil) -> MenuSheet {
        let app = app
        var items = playItems(.album(id: id)) { try await app.account.api.call(Routes.album, params: .init(id: id)).tracks }
        if let artistId, !artistId.isEmpty { items.append(MenuItem(L("Go to artist")) { app.nav.open(.artist(id: artistId)) }) }
        items.append(MenuItem(L("Share")) { TrackMenuBuilder.share(.album(id: id), title: name, by: artist, account: app.account) })
        return MenuSheet(header: MenuHeader(art: .cover(.art(art)), title: name, subtitle: artist), items: MenuItem.tidy(items))
    }

    func artist(_ id: String, name: String, art: String? = nil) -> MenuSheet {
        let app = app
        var items = playItems(.artist(id: id)) { try await app.account.api.call(Routes.artistTracks, params: .init(id: id), query: .init(limit: 200)).items }
        items.append(MenuItem(L("Share")) { TrackMenuBuilder.share(.artist(id: id), title: name, by: nil, account: app.account) })
        return MenuSheet(header: MenuHeader(art: .cover(.art(art), round: true), title: name), items: MenuItem.tidy(items))
    }

    func playlist(_ id: String, name: String, art: String? = nil) -> MenuSheet {
        let app = app
        let items = playItems(.playlist(id: id)) { try await app.account.api.call(Routes.playlist, params: .init(id: id)).tracks }
        return MenuSheet(header: MenuHeader(art: art == nil ? .none : .cover(.art(art)), title: name), items: MenuItem.tidy(items))
    }

    func likedSongs() -> MenuSheet {
        let app = app
        let items = playItems(.liked) { try await app.account.api.call(Routes.likedTracks, query: .init(limit: 500)).items.map(\.track) }
        return MenuSheet(header: MenuHeader(art: .liked, title: L("Liked Songs")), items: MenuItem.tidy(items))
    }

    /// "Play" is the session's own play of the thing; "Add to queue" needs its songs first.
    /// The separator sets them off from what a menu adds below; a menu that adds nothing
    /// drops it (`tidy`), so no sheet ends on a line.
    private func playItems(_ source: PlayBody.Source, _ songs: @escaping () async throws -> [Track]) -> [MenuItem] {
        let player = app.player
        return [
            MenuItem(L("Add to queue")) {
                Task {
                    guard let t = try? await songs(), !t.isEmpty else { return }
                    player.addToQueue(t)
                }
            },
            MenuItem(L("Play")) { player.play(source) },
            .separator,
        ]
    }
}

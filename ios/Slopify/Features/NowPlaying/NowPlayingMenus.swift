import SwiftUI

/// The ⋯ track sheet of now playing and the queue row sheet. The ⋯ sheet is the shared
/// `TrackMenu` in its now playing style plus the sleep timer. Actions run after the sheet has
/// closed.
@MainActor
struct NowPlayingMenus {
    let menus: TrackMenuBuilder
    /// The server's clock, ms (the sleep timer is kept there, the same on every device).
    var now: Double = Timestamp.now

    private var player: Player { menus.app.player }
    private var nav: Navigator { menus.app.nav }

    static func header(_ t: Track) -> MenuHeader {
        MenuHeader(art: .cover(.init(t)), title: t.title, subtitle: t.artistLine)
    }

    func nowPlaying(_ t: Track) -> MenuSheet {
        menus.sheet(t, style: .nowPlaying, header: Self.header(t), trailing: [sleepItem()])
    }

    /// Long-press on a queue row. `remove` is nil on the Now-playing row.
    func queueRow(_ t: Track, remove: (() -> Void)?) -> MenuSheet {
        let app = menus.app
        let liked = app.likes.isLiked(t.id)
        if !app.playlists.loaded { Task { await app.playlists.refresh() } }
        var items: [MenuItem] = []
        if let remove { items.append(MenuItem(L("Remove from queue"), action: remove)) }
        items.append(MenuItem(liked ? L("Remove from Liked Songs") : L("Add to Liked Songs")) { menus.like(t) })
        if !app.playlists.list.isEmpty {
            items.append(MenuItem(L("Add to playlist"), sub: app.playlists.list.map { p in
                MenuItem(p.name) { menus.add([t], to: p) }
            }))
        }
        items.append(.separator)
        let artist = t.artists.first { !$0.id.isEmpty }?.id ?? t.albumArtist.id
        if !artist.isEmpty { items.append(MenuItem(L("Go to artist"), offline: true) { nav.open(.artist(id: artist)) }) }
        if !t.album.id.isEmpty { items.append(MenuItem(L("Go to album"), offline: true) { nav.open(.album(id: t.album.id)) }) }
        return MenuSheet(header: Self.header(t), items: app.connectivity.offline ? MenuItem.offlineSubset(items) : MenuItem.tidy(items))
    }

    /// The timer as the label shows it.
    nonisolated static func sleepState(_ z: Session.Sleep?) -> (at: Double?, endOfTrack: Bool)? {
        switch z {
        case .at(let t)?: (at: t, endOfTrack: false)
        case .afterCurrent?: (at: nil, endOfTrack: true)
        case .unknown?: (at: nil, endOfTrack: false)
        case nil: nil
        }
    }

    private func sleepItem() -> MenuItem {
        let player = player, now = now
        let z = Self.sleepState(player.sleep)
        let label = NowPlayingMath.sleepLabel(at: z?.at, endOfTrack: z?.endOfTrack == true, now: now)
        var sub: [MenuItem] = [5, 10, 15, 30, 45].map { m in
            MenuItem(L("{n} minutes", ["n": m])) { player.setSleepTimer(.at(now + Double(m) * 60_000)) }
        }
        sub.append(MenuItem(L("1 hour")) { player.setSleepTimer(.at(now + 3_600_000)) })
        sub.append(MenuItem(L("End of track")) { player.setSleepTimer(.afterCurrent) })
        if z != nil {
            sub.append(.separator)
            sub.append(MenuItem(L("Turn off timer")) { player.setSleepTimer(nil) })
        }
        return MenuItem(label, icon: .moon, sub: sub)
    }
}

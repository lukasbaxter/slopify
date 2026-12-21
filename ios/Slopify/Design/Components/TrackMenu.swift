import Foundation

/// The one track menu (UI.md 5.4.5), built from state + actions so it is testable. Every list
/// uses it; `TrackMenuBuilder` wires the actions to the app.
/// "Download ▸" file export is left out (DECISIONS 5). "Sync Lyrics" went with the lyric sync
/// tool, which the server has no route for.
enum TrackMenu {
    enum Style {
        /// A track row.
        case row
        /// The now playing ⋯ sheet: no taste-profile row, its own share glyph.
        case nowPlaying
    }

    struct State {
        var track: Track
        var liked: Bool
        /// Hidden from the taste profile (the server's hidden tracks).
        var excluded: Bool
        var downloaded = false
        var offline = false
        /// The user's playlists for "Add to playlist".
        var playlists: [PlaylistSummary] = []
        var style: Style = .row
        /// Context rows after Share (now playing: the sleep timer).
        var trailing: [MenuItem] = []
    }

    struct Actions {
        var addToQueue: (Track) -> Void = { _ in }
        var newPlaylist: (Track) -> Void = { _ in }
        var addTo: (PlaylistSummary, Track) -> Void = { _, _ in }
        /// "Remove from this playlist": only a user playlist's own page passes it.
        var remove: ((Track) -> Void)? = nil
        var like: (Track, Bool) -> Void = { _, _ in }
        var exclude: (Track, Bool) -> Void = { _, _ in }
        var radio: (Track) -> Void = { _ in }
        var openArtist: (String) -> Void = { _ in }
        var openAlbum: (String) -> Void = { _ in }
        var share: (Track) -> Void = { _ in }
    }

    static func header(_ t: Track) -> MenuHeader {
        MenuHeader(art: .cover(.init(t)), title: t.title, subtitle: TrackRow.artistLine(t))
    }

    static func items(_ s: State, _ a: Actions) -> [MenuItem] {
        let t = s.track
        let sub = playlistSub(s.playlists, new: { a.newPlaylist(t) }, add: { p in a.addTo(p, t) })
        var artists = t.artists.filter { !$0.id.isEmpty }
        if artists.isEmpty, !t.albumArtist.id.isEmpty { artists = [t.albumArtist] }

        var items: [MenuItem] = [
            MenuItem(L("Add to queue"), icon: .queue, offline: s.downloaded) { a.addToQueue(t) },
            MenuItem(L("Add to playlist"), icon: .plus, sub: sub),
        ]
        if let remove = a.remove {
            items.append(MenuItem(L("Remove from this playlist"), icon: .trash) { remove(t) })
        }
        items.append(MenuItem(s.liked ? L("Remove from Liked Songs") : L("Add to Liked Songs"), icon: s.liked ? .heartFilled : .heart) { a.like(t, !s.liked) })
        if s.style == .row {
            items.append(MenuItem(s.excluded ? L("Include in your taste profile") : L("Exclude from your taste profile"), icon: .ban) { a.exclude(t, !s.excluded) })
        }
        items.append(.separator)
        items.append(MenuItem(L("Go to song radio"), icon: .radio) { a.radio(t) })
        if artists.count == 1 {
            let id = artists[0].id
            items.append(MenuItem(L("Go to artist"), icon: .artist, offline: true) { a.openArtist(id) })
        } else if artists.count > 1 {
            items.append(MenuItem(L("Go to artist"), icon: .artist, offline: true,
                                  sub: artists.map { x in MenuItem(x.name, offline: true) { a.openArtist(x.id) } }))
        }
        if !t.album.id.isEmpty {
            items.append(MenuItem(L("Go to album"), icon: .album, offline: true) { a.openAlbum(t.album.id) })
        }
        // Now playing has its own share glyph.
        items.append(MenuItem(L("Share"), icon: s.style == .nowPlaying ? .share16 : .share) { a.share(t) })
        items += s.trailing
        return s.offline ? MenuItem.offlineSubset(items) : MenuItem.tidy(items)
    }

    /// "Add to playlist ▸": New playlist, a separator when there are playlists, one row each.
    static func playlistSub(_ playlists: [PlaylistSummary], new: @escaping () -> Void, add: @escaping (PlaylistSummary) -> Void) -> [MenuItem] {
        var sub: [MenuItem] = [MenuItem(L("New playlist"), icon: .plus, action: new)]
        if !playlists.isEmpty { sub.append(.separator) }
        sub += playlists.map { p in MenuItem(p.name) { add(p) } }
        return sub
    }

    /// The New playlist prompt's start text: the album, else "My Playlist".
    static func newPlaylistName(_ seed: Track?) -> String {
        guard let album = seed?.album.title, !album.isEmpty else { return L("My Playlist") }
        return album
    }

    // MARK: Share

    /// What a link opens. Playlists are not shareable this way: they would need permissions.
    enum ShareTarget: Hashable {
        /// A song opens its album with the song marked.
        case track(id: String, albumId: String)
        case album(id: String)
        case artist(id: String)
    }

    /// The page's address in the web app, on the server's main address: it opens there for
    /// anyone with an account on this server.
    static func shareURL(main: String, _ target: ShareTarget) -> URL? {
        var base = main
        while base.hasSuffix("/") { base.removeLast() }
        guard var c = URLComponents(string: base) else { return nil }
        switch target {
        case .track(let id, let albumId):
            c.percentEncodedPath += "/album/" + ContractEncoding.escape(albumId)
            c.percentEncodedQuery = "track=" + ContractEncoding.escape(id)
        case .album(let id): c.percentEncodedPath += "/album/" + ContractEncoding.escape(id)
        case .artist(let id): c.percentEncodedPath += "/artist/" + ContractEncoding.escape(id)
        }
        return c.url
    }

    static func shareTitle(_ title: String, by: String?) -> String {
        guard let by, !by.isEmpty else { return title }
        return "\(title) — \(by)"
    }

    /// `by` of a track share: the artist names (no album-artist fallback).
    static func shareBy(_ t: Track) -> String { t.artists.map(\.name).filter { !$0.isEmpty }.joined(separator: ", ") }

    // NEXT: (actions step) "Exclude from your taste profile" is the server's hidden tracks now
    // (`Routes.hiddenTrackIds`, `hideTrack`, `unhideTrack`), no longer `prefs.dislikes`: a small
    // store like `Likes` feeds `State.excluded` and `Actions.exclude`.
}

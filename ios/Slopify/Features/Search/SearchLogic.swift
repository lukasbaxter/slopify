import Foundation

/// Pure rules of the search page. No UI, no I/O.
enum SearchKind: String, Codable, Hashable, Sendable {
    case artist = "Artist", album = "Album", song = "Song", playlist = "Playlist"

    var label: String { L(rawValue) }
}

/// The chips. Raw values are the i18n keys.
enum SearchType: String, CaseIterable, Hashable, Sendable {
    case all = "All", songs = "Songs", artists = "Artists", albums = "Albums", playlists = "Playlists"

    func shows(_ kind: SearchKind) -> Bool {
        switch self {
        case .all: true
        case .songs: kind == .song
        case .artists: kind == .artist
        case .albums: kind == .album
        case .playlists: kind == .playlist
        }
    }
}

/// One row of the phone result list.
enum SearchItem: Hashable, Sendable {
    case song(Track)
    case artist(ArtistSummary)
    case album(AlbumSummary)
    case playlist(PlaylistSummary)

    var kind: SearchKind {
        switch self {
        case .song: .song
        case .artist: .artist
        case .album: .album
        case .playlist: .playlist
        }
    }

    var id: String {
        switch self {
        case .song(let t): t.id
        case .artist(let a): a.id
        case .album(let a): a.id
        case .playlist(let p): p.id
        }
    }

    var name: String {
        switch self {
        case .song(let t): t.title
        case .artist(let a): a.name
        case .album(let a): a.title
        case .playlist(let p): p.name
        }
    }

    /// Picture id.
    var art: String? {
        switch self {
        case .song(let t): t.art
        case .artist(let a): a.art
        case .album(let a): a.art
        case .playlist(let p): p.art
        }
    }

    /// `kind:id`, the de-duplication key of `phoneRows` and the recents.
    var key: String { "\(kind.rawValue):\(id)" }

    /// "Kind • detail", empty parts dropped. Localised, including the "Song" prefix (DECISIONS).
    var subtitle: String {
        switch self {
        case .artist: return L("Artist")
        case .playlist: return L("Playlist")
        case .album(let a):
            return [L("Album"), a.year.map(String.init) ?? "", a.artist.name].filter { !$0.isEmpty }.joined(separator: " • ")
        case .song(let t):
            return Self.songSubtitle(t)
        }
    }

    static func songSubtitle(_ t: Track) -> String {
        [L("Song"), t.artistLine].filter { !$0.isEmpty }.joined(separator: " • ")
    }
}

/// A finished search: the server's lists (each in its own score order), the listener's
/// playlists the words name, and the top result.
struct SearchPage: Sendable {
    var query: String
    var tracks: [Track]
    var albums: [AlbumSummary]
    var artists: [ArtistSummary]
    var playlists: [PlaylistSummary]
    var top: SearchItem?

    /// `playlists`: all of the listener's; the ones whose name holds the query are kept.
    init(query: String, results: SearchResponse, playlists: [PlaylistSummary]) {
        self.query = query
        tracks = results.tracks; albums = results.albums; artists = results.artists
        let q = query.lowercased()
        self.playlists = playlists.filter { $0.name.lowercased().contains(q) }
        top = SearchLogic.topResult(query: query, results: results)
    }
}

enum SearchLogic {
    /// NFKC + lowercase.
    static func norm(_ s: String) -> String { s.precomposedStringWithCompatibilityMapping.lowercased() }

    /// An artist that starts with the query, else such an album, else such a song, else the
    /// first artist / album / song. The server orders each list; which kind leads is decided here.
    static func topResult(query: String, results r: SearchResponse) -> SearchItem? {
        let q = norm(query.trimmingCharacters(in: .whitespacesAndNewlines))
        if let a = r.artists.first, norm(a.name).hasPrefix(q) { return .artist(a) }
        if let a = r.albums.first, norm(a.title).hasPrefix(q) { return .album(a) }
        if let t = r.tracks.first, norm(t.title).hasPrefix(q) { return .song(t) }
        if let a = r.artists.first { return .artist(a) }
        if let a = r.albums.first { return .album(a) }
        if let t = r.tracks.first { return .song(t) }
        return nil
    }

    /// The flat phone list: top result, 4 songs, 2 artists, 2 albums, 1 playlist, then the rest
    /// of each list; duplicates by `kind:id` skipped. No headings, no top result card.
    static func phoneRows(_ p: SearchPage, type: SearchType) -> [SearchItem] {
        var rows: [SearchItem] = [], seen = Set<String>()
        func push(_ it: SearchItem) { if seen.insert(it.key).inserted { rows.append(it) } }
        let songs = type.shows(.song) ? p.tracks.map(SearchItem.song) : []
        let artists = type.shows(.artist) ? p.artists.map(SearchItem.artist) : []
        let albums = type.shows(.album) ? p.albums.map(SearchItem.album) : []
        let playlists = type.shows(.playlist) ? p.playlists.map(SearchItem.playlist) : []
        if let top = p.top, type.shows(top.kind) { push(top) }
        songs.prefix(4).forEach(push); artists.prefix(2).forEach(push)
        albums.prefix(2).forEach(push); playlists.prefix(1).forEach(push)
        (songs + artists + albums + playlists).forEach(push)
        return rows
    }

    /// A genre tile's colour: by its place in the list, sixteen colours in turn.
    static func tileColor(_ index: Int) -> RGB { Theme.Fixed.browseTiles[index % Theme.Fixed.browseTiles.count] }

    /// 1 + plays per credited artist, highest first; ties keep first-seen order.
    static func topArtistIds(_ top: [GetHomeResponse.TopTrack]) -> [String] {
        var score: [String: Int] = [:], order: [String] = []
        for t in top {
            for a in t.track.artists where !a.id.isEmpty {
                if score[a.id] == nil { order.append(a.id) }
                score[a.id, default: 0] += 1 + t.plays
            }
        }
        return order.enumerated().sorted { a, b in
            let x = score[a.element]!, y = score[b.element]!
            return x != y ? x > y : a.offset < b.offset
        }.map(\.element)
    }

    /// Minutes behind UTC, as the mix routes want it: a mix lasts the listener's own day.
    static var tzOffset: Int { -TimeZone.current.secondsFromGMT() / 60 }
}

// MARK: - Recent searches

/// A recent search is the thing that was opened from a result list (artist / album / song /
/// playlist), never the typed text.
struct SearchRecent: Codable, Hashable, Sendable {
    /// What was typed when it was picked.
    var q: String
    var kind: SearchKind
    var id: String
    /// Picture id.
    var art: String?
    /// A song opens its album.
    var albumId: String?
    var name: String
    /// The "Kind • detail" line.
    var sub: String

    var key: String { "\(kind.rawValue):\(id)" }
    /// The stored line, else the kind label.
    var subtitle: String { sub.isEmpty ? kind.label : sub }

    init(q: String, kind: SearchKind, id: String, art: String?, albumId: String? = nil, name: String, sub: String) {
        self.q = q; self.kind = kind; self.id = id; self.art = art; self.albumId = albumId; self.name = name; self.sub = sub
    }

    /// What is kept of a result once it was opened.
    init(query: String, item: SearchItem) {
        let albumId: String? = if case .song(let t) = item { t.album.id } else { nil }
        self.init(q: query.trimmingCharacters(in: .whitespacesAndNewlines), kind: item.kind, id: item.id, art: item.art,
                  albumId: albumId, name: item.name, sub: item.subtitle)
    }

    /// Newest first, one entry per thing, at most 10.
    static func adding(_ e: SearchRecent, to list: [SearchRecent]) -> [SearchRecent] {
        Array(([e] + list.filter { $0.key != e.key }).prefix(10))
    }

    static func removing(_ e: SearchRecent, from list: [SearchRecent]) -> [SearchRecent] { list.filter { $0.key != e.key } }
}

/// The recent searches of this device, as the web keeps them per browser: the server stores
/// none. Kept per server and account, so two accounts never see each other's.
@MainActor @Observable
final class SearchRecents {
    private(set) var list: [SearchRecent] = []
    @ObservationIgnored private var key: String?
    @ObservationIgnored private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    static func storageKey(server: String, userId: String) -> String { "slopify.recentSearches.\(server).\(userId)" }

    /// Signed out: the account's searches go from this device.
    static func forget(server: String, userId: String, defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: storageKey(server: server, userId: userId))
    }

    func use(key: String?) {
        guard key != self.key else { return }
        self.key = key
        list = key.flatMap { defaults.data(forKey: $0) }.map(Self.decode) ?? []
    }

    func add(_ e: SearchRecent) { keep(SearchRecent.adding(e, to: list)) }
    func remove(_ e: SearchRecent) { keep(SearchRecent.removing(e, from: list)) }
    func clear() { keep([]) }

    private func keep(_ new: [SearchRecent]) {
        list = new
        guard let key else { return }
        if new.isEmpty { defaults.removeObject(forKey: key) }
        else if let d = try? JSONEncoder().encode(new) { defaults.set(d, forKey: key) }
    }

    /// Entries that no longer read (an older build's) are dropped one by one, not the whole list.
    nonisolated static func decode(_ data: Data) -> [SearchRecent] {
        struct Lossy: Decodable {
            var value: SearchRecent?
            init(from d: Decoder) throws { value = try? SearchRecent(from: d) }
        }
        return ((try? JSONDecoder().decode([Lossy].self, from: data)) ?? []).compactMap(\.value).filter { !$0.id.isEmpty }
    }
}

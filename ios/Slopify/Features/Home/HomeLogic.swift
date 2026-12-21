import Foundation

/// How Home words and orders what the server sent (UI.md 6.1, 6.3.6). Pure.
enum HomeLogic {
    enum Filter: String, CaseIterable, Sendable { case all, music, artists }

    enum Section: Hashable, Sendable { case shortcuts, madeForYou, topMixes, jumpBackIn, topArtists, topSongs }

    /// One of the tiles at the top of Home.
    enum Shortcut: Hashable, Identifiable, Sendable {
        case liked
        case album(AlbumSummary)
        case playlist(PlaylistSummary)
        case artist(ArtistSummary)

        var id: String {
            switch self {
            case .liked: "__liked__"
            case .album(let a): "al:" + a.id
            case .playlist(let p): "pl:" + p.id
            case .artist(let a): "ar:" + a.id
            }
        }

        var title: String {
            switch self {
            case .liked: L("Liked Songs")
            case .album(let a): tileTitle(a.title)
            case .playlist(let p): tileTitle(p.name)
            case .artist(let a): tileTitle(a.name)
            }
        }

        var route: AppRoute {
            switch self {
            case .liked: .likedSongs
            case .album(let a): .album(id: a.id)
            case .playlist(let p): .playlist(id: p.id)
            case .artist(let a): .artist(id: a.id)
            }
        }

        init?(_ s: HomeShortcut) {
            switch s {
            case .album(let a): self = .album(a)
            case .playlist(let p): self = .playlist(p)
            case .artist(let a): self = .artist(a)
            case .unknown: return nil
            }
        }
    }

    // MARK: Shortcuts

    private static let tileInner = try! NSRegularExpression(
        pattern: #"\s*[(\[](?:feat|ft|with|featuring|radio edit|remaster|remastered|deluxe|version|edit|mix|live|bonus)[^)\]]*[)\]]"#,
        options: [.caseInsensitive])
    private static let tileTail = try! NSRegularExpression(
        pattern: #"\s+[-–]\s+(?:\d{4}\s+)?(?:remaster|remastered|radio edit|single version|deluxe|live|edit|version|mix).*$"#,
        options: [.caseInsensitive])

    /// Shortcut labels drop "(feat. …)", "- Remaster" style suffixes. Only the label changes, never the item.
    static func tileTitle(_ name: String) -> String {
        var s = name
        s = tileInner.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "")
        if let m = tileTail.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)), let r = Range(m.range, in: s) {
            s.removeSubrange(r)
        }
        let out = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return out.isEmpty ? name : out
    }

    /// Liked Songs first, then the latest album, playlist and artist the listener picked and
    /// played from (the server's list), then (a new account) playlists and library albums not
    /// yet there; 8 at most. A playlist shows as the account's own list has it (a newer name or cover).
    static func shortcuts(recents: [HomeShortcut], playlists: [PlaylistSummary], albums: [AlbumSummary]) -> [Shortcut] {
        var out: [Shortcut] = [.liked]
        func add(_ s: Shortcut) {
            guard out.count < 8, !out.contains(where: { $0.id == s.id }) else { return }
            out.append(s)
        }
        for r in recents {
            guard let s = Shortcut(r) else { continue }
            if case .playlist(let p) = s, let mine = playlists.first(where: { $0.id == p.id }) { add(.playlist(mine)) } else { add(s) }
        }
        for p in playlists { add(.playlist(p)) }
        for a in albums { add(.album(a)) }
        return out
    }

    // MARK: Artists

    /// Every artist on every top track scores `1 + plays`; most first, ties in first-seen order.
    // The server sends the songs, not the artists: the web ranks them the same way.
    static func rankTopArtists(_ top: [GetHomeResponse.TopTrack]) -> [ArtistRef] {
        var order: [String] = []
        var score: [String: (ref: ArtistRef, n: Int)] = [:]
        for t in top {
            for a in t.track.artists where !a.id.isEmpty {
                if score[a.id] == nil { order.append(a.id) }
                score[a.id] = (a, (score[a.id]?.n ?? 0) + 1 + t.plays)
            }
        }
        return order.enumerated().compactMap { i, id in score[id].map { (i, $0.ref, $0.n) } }
            .sorted { $0.2 != $1.2 ? $0.2 > $1.2 : $0.0 < $1.0 }
            .map(\.1)
    }

    /// Jump back in: whoever was played last, newest first, 16. `plays` is the play log, newest first.
    static func lastPlayedArtists(_ plays: [Track]) -> [ArtistRef] {
        var seen = Set<String>()
        var out: [ArtistRef] = []
        for t in plays {
            for a in t.artists where !a.id.isEmpty && seen.insert(a.id).inserted { out.append(a) }
        }
        return Array(out.prefix(16))
    }

    // MARK: Sections

    struct Counts: Sendable {
        var mixes = 0, topMixes = 0, years = 0, recentArtists = 0, topArtists = 0
    }

    /// Which sections show, in order (UI.md 6.1.3): shortcuts, Made For You, Your top mixes,
    /// Jump back in, Your top artists, Your Top Songs. No Recently played (the shortcuts are
    /// what was played last). A shelf without anything in it is not there.
    static func sections(filter: Filter, counts c: Counts) -> [Section] {
        let music = filter != .artists, artists = filter != .music
        var out: [Section] = []
        if music { out.append(.shortcuts) }
        if music && c.mixes > 0 { out.append(.madeForYou) }
        if music && c.topMixes > 0 { out.append(.topMixes) }
        if artists && c.recentArtists > 0 { out.append(.jumpBackIn) }
        if artists && c.topArtists > 0 { out.append(.topArtists) }
        if music && c.years > 0 { out.append(.topSongs) }
        return out
    }

    // MARK: Mixes

    /// The header of a page the server put together, and its Home tile: a Daily Mix, a top
    /// mix, Your Top Songs of a year, a station.
    struct Made: Equatable, Sendable {
        var title: String
        /// Who is in it, or what it is.
        var sub: String?
        var art: String?
        var color: RGB
    }

    /// "A, B, C and more": who is in a mix or a station; nil without names.
    static func mixSub(_ artists: [String]) -> String? {
        let names = artists.filter { !$0.isEmpty }
        return names.isEmpty ? nil : L("{name} and more", ["name": names.joined(separator: ", ")])
    }

    /// The artist a Daily Mix is built around (`daily:<artist id>`); nil for other mixes.
    static func dailySeed(_ mixId: String) -> String? {
        mixId.hasPrefix("daily:") ? String(mixId.dropFirst("daily:".count)) : nil
    }

    /// A mix as its tile and its page show it. `place`: where a Daily Mix stands on Home (it is
    /// numbered and coloured by that), -1 when not known. `artistPicture`: the photo of the
    /// artist a Daily Mix is built around, for a mix that came without a picture.
    // The server's picture of a mix is a photo (the artist's, else a song's cover), never a
    // drawn tile with the name in it: the name band always goes over it.
    static func made(_ mix: Mix, place: Int, artistPicture: String? = nil) -> Made {
        let numbered = mix.kind == .daily && place >= 0
        let who = mixSub(mix.artists)
        let what = mix.description.isEmpty ? nil : mix.description
        return Made(title: numbered ? L("Daily Mix {n}", ["n": place + 1]) : mix.title,
                    sub: mix.kind == .daily || mix.kind == .genre ? who ?? what : what ?? who,
                    art: mix.art ?? artistPicture,
                    color: numbered ? Theme.Fixed.mixPalette[paletteIndex(place)] : seedColor(mix.id))
    }

    static func topSongs(year: Int, place: Int, art: String?, currentYear: Int) -> Made {
        Made(title: L("Top Songs {year}", ["year": year]), sub: topSongsSub(year, currentYear: currentYear), art: art,
             color: Theme.Fixed.topPalette[paletteIndex(place)])
    }

    /// A station's header: "{name} Radio", the first three artists playing in it.
    static func radio(seed: RadioSeed, name: String?, tracks: [Track], art: String?) -> Made {
        var who: [String] = []
        for t in tracks { if let n = t.artists.first?.name, !who.contains(n) { who.append(n) } }
        return Made(title: radioTitle(name), sub: mixSub(Array(who.prefix(3))), art: art, color: seedColor(seed.id))
    }

    static func radioTitle(_ seedName: String?) -> String {
        guard let n = seedName, !n.isEmpty else { return "" }
        return L("{name} Radio", ["name": n])
    }

    /// What a station is around: the artist's photo, the playlist's picture, the album's or
    /// the song's cover; else the first song's.
    static func radioArt(seed: RadioSeed, tracks: [Track], artistPicture: String?, playlistPicture: String?) -> String? {
        let first = tracks.first?.art
        switch seed.kind {
        case .artist: return artistPicture ?? first
        case .playlist: return playlistPicture ?? first
        case .album: return tracks.first { $0.album.id == seed.id }?.art ?? first
        default: return tracks.first { $0.id == seed.id }?.art ?? first
        }
    }

    /// Both palettes have 8 colours.
    static func paletteIndex(_ i: Int) -> Int { ((i % 8) + 8) % 8 }

    /// A colour that stays with an id (a station, a mix that has no place on Home): the sum of
    /// its UTF-16 units picks from the mix palette, as on the web.
    static func seedColor(_ id: String) -> RGB {
        Theme.Fixed.mixPalette[id.utf16.reduce(0) { $0 + Int($1) } % Theme.Fixed.mixPalette.count]
    }

    static func topSongsSub(_ year: Int, currentYear: Int) -> String {
        year == currentYear ? L("Your most played songs of {year} so far", ["year": year])
                            : L("The songs you played most in {year}", ["year": year])
    }

    /// "3h 7min", "9min 39sec".
    static func totalShort(ms: Int) -> String {
        let s = Int((Double(ms) / 1000).rounded(.toNearestOrAwayFromZero))
        let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
        return h > 0 ? L("{h}h {m}min", ["h": h, "m": m]) : L("{m}min {sec}sec", ["m": m, "sec": sec])
    }

    /// Mix hero stats: "{sub} • {duration}", the duration only once there is one.
    static func mixStats(sub: String?, totalMs: Int) -> String {
        [sub, totalMs > 0 ? totalShort(ms: totalMs) : nil].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " • ")
    }

    /// Minutes behind UTC, as the server wants it: a mix lasts the listener's own day.
    static func tzOffset(_ zone: TimeZone = .current, at date: Date = Date()) -> Int { -zone.secondsFromGMT(for: date) / 60 }
}

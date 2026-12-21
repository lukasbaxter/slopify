import Foundation

/// Pure rules behind the album and artist pages, kept apart so they are tested.
enum DetailLogic {
    // MARK: Release type

    /// The i18n key: "Album", "EP", "Single" or "Compilation". A release has no declared type,
    /// so it is told from its artist, name, length and number of songs.
    static func releaseType(name: String, albumArtist: String, count: Int?, durationMs: Int?) -> String {
        let n = count ?? 0
        let mins = Double(durationMs ?? 0) / 60_000
        let short = mins == 0 || mins < 30
        if albumArtist.range(of: "various artists", options: .caseInsensitive) != nil { return "Compilation" }
        if matches(name, #"\b(EP)\b\s*$|\s[-–]\s*EP\s*$"#) { return "EP" }
        if matches(name, #"\s[-–]\s*Single\s*$|\(single\)$"#) { return "Single" }
        if n > 0 && n <= 3 && short { return "Single" }
        if n > 0 && n <= 6 && short { return "EP" }
        return "Album"
    }

    static func releaseType(_ a: AlbumSummary, tracks: [Track] = []) -> String {
        let total = tracks.reduce(0) { $0 + $1.durationMs }
        return releaseType(name: a.title, albumArtist: a.artist.name,
                           count: a.trackCount > 0 ? a.trackCount : (tracks.isEmpty ? nil : tracks.count),
                           durationMs: a.durationMs > 0 ? a.durationMs : total)
    }

    private static func matches(_ s: String, _ pattern: String) -> Bool {
        s.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Album hero stats: "Album • 2013" (the year left out when unknown).
    static func albumStats(_ a: Album) -> String {
        [L(releaseType(a.summary, tracks: a.tracks)), a.year.map { String($0) }].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " • ")
    }

    // MARK: Artist page

    /// Popular order: what this account plays most leads, most played first; the rest follow
    /// as the server lists them.
    static func popularOrder(_ tracks: [Track], plays: [String: Int]) -> [Track] {
        guard !plays.isEmpty else { return tracks }
        return tracks.enumerated().sorted { a, b in
            let pa = plays[a.element.id] ?? 0, pb = plays[b.element.id] ?? 0
            return pa != pb ? pa > pb : a.offset < b.offset
        }.map(\.element)
    }

    /// Popular row subtitle: play count when known, else the album name.
    static func playsSubtitle(_ t: Track, plays: Int?, locale: Locale = .current) -> String? {
        if let p = plays, p > 0 {
            if p == 1 { return L("1 play") }
            return L("{n} plays", ["n": p.formatted(.number.locale(locale))])
        }
        return t.album.title.isEmpty ? nil : t.album.title
    }

    // MARK: Discography

    /// One of the artist's own releases as the page lists it.
    struct Entry: Identifiable, Hashable {
        var album: AlbumSummary
        /// i18n key of the release type.
        var type: String

        var id: String { album.id }
        var title: String { album.title }
        var year: Int { album.year ?? 0 }
        var subtitle: String { album.year.map { "\($0) • \(L(type))" } ?? L(type) }
    }

    static func entries(_ albums: [AlbumSummary]) -> [Entry] {
        albums.map { Entry(album: $0, type: releaseType($0)) }
    }

    /// Newest first by year; the server's order otherwise.
    static func newestFirst(_ e: [Entry]) -> [Entry] {
        e.enumerated().sorted { a, b in
            a.element.year != b.element.year ? a.element.year > b.element.year : a.offset < b.offset
        }.map(\.element)
    }

    enum TypeFilter: String, CaseIterable, Sendable { case all, album, single, ep, compilation
        var key: String {
            switch self {
            case .all: "All"
            case .album: "Albums"
            case .single: "Singles"
            case .ep: "EPs"
            case .compilation: "Compilations"
            }
        }
        var type: String? {
            switch self {
            case .all: nil
            case .album: "Album"
            case .single: "Single"
            case .ep: "EP"
            case .compilation: "Compilation"
            }
        }
    }

    /// "All" plus the types that exist, in a fixed order.
    static func typeFilters(_ e: [Entry]) -> [TypeFilter] {
        let types = Set(e.map(\.type))
        return TypeFilter.allCases.filter { $0 == .all || types.contains($0.type!) }
    }

    static func filtered(_ e: [Entry], type: TypeFilter) -> [Entry] {
        newestFirst(e.filter { type.type == nil || $0.type == type.type })
    }
}

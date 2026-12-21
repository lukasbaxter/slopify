import Foundation

/// One thing in Your Library: a playlist, a saved album, a followed artist, or a folder with
/// what it holds (folders hold folders, `LibraryArrangement.folderDepth` levels down).
struct LibraryEntry: Identifiable, Hashable, Codable, Sendable {
    enum Kind: String, Hashable, Codable, Sendable { case playlist, album, artist, folder }

    var id: String
    var kind: Kind
    var name: String
    var playlist: PlaylistSummary?
    var album: AlbumSummary?
    var artist: ArtistSummary?
    /// A folder's picture (only when one was uploaded).
    var folderArt: String?
    /// What a folder holds, in order.
    var items: [LibraryEntry] = []

    static func of(_ p: PlaylistSummary) -> LibraryEntry { LibraryEntry(id: p.id, kind: .playlist, name: p.name, playlist: p) }
    static func of(_ a: AlbumSummary) -> LibraryEntry { LibraryEntry(id: a.id, kind: .album, name: a.title, album: a) }
    static func of(_ a: ArtistSummary) -> LibraryEntry { LibraryEntry(id: a.id, kind: .artist, name: a.name, artist: a) }
    static func folder(_ f: LibraryFolder, items: [LibraryEntry] = []) -> LibraryEntry {
        LibraryEntry(id: f.id, kind: .folder, name: f.name, folderArt: f.art, items: items)
    }

    /// The server's document as entries. A kind this version does not know is left out.
    static func list(_ items: [YourLibrary.Item]) -> [LibraryEntry] {
        items.compactMap { item in
            switch item {
            case .playlist(let p): of(p)
            case .album(let a): of(a.album)
            case .artist(let a): of(a.artist)
            case .folder(let f): folder(f.folder, items: list(f.items))
            case .unknown: nil
            }
        }
    }
}

/// The chip filter.
enum LibraryFilter: String, CaseIterable, Hashable, Sendable {
    case playlist, album, artist
    var kind: LibraryEntry.Kind {
        switch self { case .playlist: .playlist; case .album: .album; case .artist: .artist }
    }
}

/// Your Library as a tree, and everything that reads or changes it. Pure: each change takes a
/// tree and gives a new one back, so the rules are tested without a screen or a server.
struct LibraryArrangement {
    /// How deep folders go on the server: a folder at the top is level 1.
    static let folderDepth = 5

    /// One line of the list: an entry, the folder it is in and how deep (0 at the top).
    struct Row: Identifiable, Hashable {
        var entry: LibraryEntry
        var parent: String?
        var depth = 0
        var id: String { entry.id }
    }

    /// The top level in display order: pinned things first, each group in the server's order.
    var top: [LibraryEntry]

    init(items: [LibraryEntry], pinned: [String]) {
        let pin = Set(pinned)
        top = items.filter { pin.contains($0.id) } + items.filter { !pin.contains($0.id) }
    }

    // MARK: - Reading the tree

    static func find(_ items: [LibraryEntry], _ id: String) -> LibraryEntry? {
        for e in items {
            if e.id == id { return e }
            if let inside = find(e.items, id) { return inside }
        }
        return nil
    }

    func entry(_ id: String) -> LibraryEntry? { Self.find(top, id) }

    /// Everything that is not a folder, folders opened up.
    static func flatten(_ items: [LibraryEntry]) -> [LibraryEntry] {
        items.flatMap { $0.kind == .folder ? flatten($0.items) : [$0] }
    }

    /// The lines to show, top to bottom: an open folder is followed by what it holds.
    static func rows(_ items: [LibraryEntry], isOpen: (String) -> Bool, parent: String? = nil, depth: Int = 0) -> [Row] {
        items.flatMap { e -> [Row] in
            let row = Row(entry: e, parent: parent, depth: depth)
            guard e.kind == .folder, isOpen(e.id) else { return [row] }
            return [row] + rows(e.items, isOpen: isOpen, parent: e.id, depth: depth + 1)
        }
    }

    /// Flat mode: a filter, a query or offline. No folders, no dragging: what shows is not the
    /// whole library.
    static func isFlat(filter: LibraryFilter?, query: String, offline: Bool) -> Bool {
        filter != nil || !normalizedQuery(query).isEmpty || offline
    }

    static func normalizedQuery(_ q: String) -> String { q.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    static func matches(_ name: String, query: String) -> Bool {
        let q = normalizedQuery(query)
        return q.isEmpty || name.lowercased().contains(q)
    }

    /// The rows to show, without Liked Songs. `shut`: the folder being dragged, which shows
    /// shut while it moves (it moves as one row).
    func shown(filter: LibraryFilter?, query: String, offline: Bool, downloaded: Set<String>, openFolders: Set<String>, shut: String? = nil) -> [Row] {
        if Self.isFlat(filter: filter, query: query, offline: offline) {
            return Self.flatten(top)
                .filter { e in
                    (filter == nil || e.kind == filter!.kind) && Self.matches(e.name, query: query) && (!offline || downloaded.contains(e.id))
                }
                .map { Row(entry: $0) }
        }
        return Self.rows(top) { openFolders.contains($0) && $0 != shut }
    }

    /// Liked Songs row: no filter or Playlists, matches its localized name, downloaded when offline.
    static func showLiked(filter: LibraryFilter?, query: String, likedName: String, offline: Bool, likedDownloaded: Bool) -> Bool {
        (filter == nil || filter == .playlist) && matches(likedName, query: query) && (!offline || likedDownloaded)
    }

    // MARK: - Changing the tree

    static func without(_ items: [LibraryEntry], _ id: String) -> [LibraryEntry] {
        items.filter { $0.id != id }.map { e in
            guard e.kind == .folder else { return e }
            var f = e; f.items = without(e.items, id); return f
        }
    }

    /// The tree with one folder replaced by what `change` makes of it (the folder changed, or
    /// the things to put in its place).
    static func inFolder(_ items: [LibraryEntry], _ id: String, _ change: (LibraryEntry) -> [LibraryEntry]) -> [LibraryEntry] {
        items.flatMap { e -> [LibraryEntry] in
            guard e.kind == .folder else { return [e] }
            if e.id == id { return change(e) }
            var f = e; f.items = inFolder(e.items, id, change); return [f]
        }
    }

    /// New folder at the very top, shown before the server has made it (`new-…` until then).
    static func creatingFolder(_ items: [LibraryEntry], tempId: String, name: String) -> [LibraryEntry] {
        [LibraryEntry(id: tempId, kind: .folder, name: name)] + items
    }

    static func renamingFolder(_ items: [LibraryEntry], id: String, name: String) -> [LibraryEntry] {
        inFolder(items, id) { f in var f = f; f.name = name; return [f] }
    }

    /// What it held goes back where the folder was; none of it is deleted.
    static func deletingFolder(_ items: [LibraryEntry], id: String) -> [LibraryEntry] {
        inFolder(items, id) { $0.items }
    }

    /// The arrangement alone, as the server takes it.
    static func placed(_ items: [LibraryEntry]) -> [ArrangeYourLibraryBody.Item] {
        items.map { e in
            switch e.kind {
            case .playlist: .playlist(id: e.id)
            case .album: .album(id: e.id)
            case .artist: .artist(id: e.id)
            case .folder: .folder(.init(id: e.id, items: placed(e.items)))
            }
        }
    }

    /// How many levels of folders an entry is by itself: none, or a folder and the deepest in it.
    static func levels(_ e: LibraryEntry) -> Int {
        e.kind == .folder ? 1 + (e.items.map(levels).max() ?? 0) : 0
    }

    /// Whether an entry may go into the folder shown on `into`: folders only go so deep.
    static func fits(_ entry: LibraryEntry?, into: Row?) -> Bool {
        guard let entry, let into, into.entry.kind == .folder else { return false }
        return into.depth + 1 + levels(entry) <= folderDepth
    }

    /// The tree after a drag. `shown` are the lines as they were shown, `rows` their ids in
    /// order at the lift (Liked Songs is not one), `to` the slot among them the dragged one
    /// ends in, `into` the folder it was let go on.
    func dropping(id: String, to: Int, into: String?, rows: [String], shown: [Row], isOpen: (String) -> Bool) -> [LibraryEntry] {
        guard let dragged = Self.find(top, id) else { return top }
        var meta: [String: Row] = [:]
        for r in shown { meta[r.id] = r }
        let rest = Self.without(top, id)
        // Into a folder, unless that folder is not there to take it (then nothing moves).
        func put(_ folder: String, _ place: ([LibraryEntry]) -> [LibraryEntry]) -> [LibraryEntry] {
            guard Self.find(rest, folder) != nil else { return top }
            return Self.inFolder(rest, folder) { f in var f = f; f.items = place(f.items); return [f] }
        }
        // Onto a folder: first in it.
        if let into { return put(into) { [dragged] + $0 } }
        let others = rows.filter { $0 != id }
        let prev = others.indices.contains(to - 1) ? meta[others[to - 1]] : nil
        let next = others.indices.contains(to) ? meta[others[to]] : nil
        // Between two of a folder's things (or before its first): in the folder.
        if let next, let parent = next.parent, Self.fits(dragged, into: meta[parent]) {
            return put(parent) { list in
                var list = list
                list.insert(dragged, at: list.firstIndex { $0.id == next.id } ?? list.count)
                return list
            }
        }
        // Right under an open, empty folder: in it.
        if let prev, prev.entry.kind == .folder, isOpen(prev.id), prev.entry.items.isEmpty, Self.fits(dragged, into: prev) {
            return put(prev.id) { _ in [dragged] }
        }
        // At the top level, after the thing above it (or the outermost folder that holds it).
        var anchor = prev
        while let parent = anchor?.parent { anchor = meta[parent] }
        let at = anchor.flatMap { a in rest.firstIndex { $0.id == a.id } }.map { $0 + 1 } ?? 0
        var out = rest
        out.insert(dragged, at: at)
        return out
    }

    // MARK: - Pins

    static func togglingPin(_ pinned: [String], id: String) -> [String] {
        pinned.contains(id) ? pinned.filter { $0 != id } : pinned + [id]
    }
}

/// Which empty block the list shows, nil for none.
enum LibraryEmptyState: Equatable {
    case nothingDownloaded
    case createFirst
    case noMatch(String)
    case noArtists
    case noAlbums

    static func pick(offline: Bool, showLiked: Bool, shownCount: Int, query: String, filter: LibraryFilter?,
                     loading: Bool, settled: Bool, likedCountKnown: Bool) -> LibraryEmptyState? {
        let q = LibraryArrangement.normalizedQuery(query)
        if offline && !showLiked && shownCount == 0 && q.isEmpty { return .nothingDownloaded }
        if !offline && shownCount == 0 && !loading && settled && likedCountKnown && q.isEmpty && (filter == nil || filter == .playlist) { return .createFirst }
        if !q.isEmpty && !showLiked && shownCount == 0 { return .noMatch(query.trimmingCharacters(in: .whitespacesAndNewlines)) }
        if q.isEmpty && !offline && filter == .artist && shownCount == 0 && !loading { return .noArtists }
        if q.isEmpty && !offline && filter == .album && shownCount == 0 && !loading { return .noAlbums }
        return nil
    }
}

/// Open folders, per device (`slopify.libOpenFolders`, a JSON array of ids).
enum LibraryOpenFolders {
    static let key = "slopify.libOpenFolders"
    static func load(_ d: UserDefaults = .standard) -> Set<String> {
        guard let s = d.string(forKey: key), let a = try? JSONDecoder().decode([String].self, from: Data(s.utf8)) else { return [] }
        return Set(a)
    }
    static func save(_ ids: Set<String>, _ d: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(ids.sorted()), let s = String(data: data, encoding: .utf8) { d.set(s, forKey: key) }
    }
}

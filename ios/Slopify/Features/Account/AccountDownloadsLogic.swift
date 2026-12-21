import Foundation

/// The words and grouping of the Downloads page: what is kept on this phone for offline.
enum AccountDownloadsLogic {
    enum State: Equatable {
        /// Downloading now.
        case busy(done: Int, total: Int, failed: Int)
        /// Not all here, and another collection is downloading first.
        case waiting
        /// Not all here and nothing is running: some failed, or it was cut short.
        case partial
        case done
    }

    struct Row: Identifiable, Equatable {
        var id: String
        var name: String
        var kind: OfflineKind
        var have: Int
        var total: Int
        var bytes: Int64
        /// The qualities its downloaded songs were saved at (`original`, `aac-320`...), best first.
        var qualities: [String]
        /// The picture to show: the first song's that has one.
        var art: String?
        var state: State
    }

    /// The saved collections, the newest first, with how far each one is.
    static func rows(_ index: OfflineIndex, active: OfflineProgress?, working: Bool) -> [Row] {
        index.collections.sorted { $0.added > $1.added }.map { c in
            let songs = c.trackIds.compactMap { index.tracks[$0] }
            let here = songs.filter { $0.file != nil }
            let state: State
            if let active, active.id == c.id { state = .busy(done: active.done, total: active.total, failed: active.failed) }
            else if here.count >= c.trackIds.count { state = .done }
            else { state = working ? .waiting : .partial }
            return Row(id: c.id, name: c.name, kind: c.kind, have: here.count, total: c.trackIds.count,
                       bytes: here.reduce(0) { $0 + $1.bytes },
                       qualities: order(Set(here.map(\.q))),
                       art: songs.lazy.compactMap(\.track.art).first, state: state)
        }
    }

    /// Qualities best first; ones this app does not know go last, by name.
    static func order(_ qualities: Set<String>) -> [String] {
        let rank = [OfflineRules.originalQuality, "aac-320", "aac-160", "aac-96"]
        return qualities.sorted { a, b in
            let x = rank.firstIndex(of: a) ?? rank.count, y = rank.firstIndex(of: b) ?? rank.count
            return x != y ? x < y : a < b
        }
    }

    /// A saved quality in the words of the Settings sheet.
    static func qualityLabel(_ q: String) -> String {
        switch q {
        case OfflineRules.originalQuality: L("Lossless (original file)")
        case "aac-320": L("Very high (320 kbps)")
        case "aac-160": L("Normal (160 kbps)")
        case "aac-96": L("Low (96 kbps)")
        default: q
        }
    }

    static func kindLabel(_ kind: OfflineKind) -> String {
        switch kind {
        case .album: L("Album")
        case .playlist: L("Playlist")
        case .liked: L("Playlist")
        }
    }

    static func size(_ bytes: Int64) -> String {
        let f = ByteCountFormatter()
        f.countStyle = .file
        f.allowedUnits = [.useKB, .useMB, .useGB]
        f.zeroPadsFractionDigits = false
        return f.string(fromByteCount: bytes)
    }

    static func songs(_ n: Int) -> String { n == 1 ? L("1 song") : L("{n} songs", ["n": n]) }

    /// `Album • 12 songs • 85 MB`.
    static func meta(_ r: Row) -> String {
        var parts = [kindLabel(r.kind), songs(r.total)]
        if r.bytes > 0 { parts.append(size(r.bytes)) }
        return parts.joined(separator: " • ")
    }

    /// The line under a row, and whether it is a warning (red).
    static func status(_ r: Row) -> (text: String, warn: Bool) {
        let quality = r.qualities.map(qualityLabel).joined(separator: ", ")
        switch r.state {
        case .busy(let done, let total, let failed):
            let of = total == 1 ? L("{done} of 1 song", ["done": done]) : L("{done} of {total} songs", ["done": done, "total": total])
            return (failed > 0 ? of + " • " + L("{n} failed", ["n": failed]) : of, false)
        case .waiting:
            return (L("Waiting in line"), false)
        case .partial:
            return (L("Downloaded {have} of {total}", ["have": r.have, "total": r.total]), true)
        case .done:
            return (quality, false)
        }
    }

    /// Progress bar fill (0...1), or nil when the row has no bar.
    static func progress(_ r: Row) -> Double? {
        switch r.state {
        case .busy(let done, let total, _): return total > 0 ? max(0.03, min(1, Double(done) / Double(total))) : 0.03
        case .waiting, .partial: return r.total > 0 ? Double(r.have) / Double(r.total) : 0
        case .done: return nil
        }
    }

    /// The summary under the title: `34 songs • 412 MB on this iPhone`, then what is free.
    static func summary(songs n: Int, bytes: Int64, free: Int64?, device: String) -> String {
        var out = songs(n) + " • " + L("{size} on this {device}", ["size": size(bytes), "device": device])
        if let free { out += " • " + L("{size} free", ["size": size(free)]) }
        return out
    }

    /// The section a row is listed under.
    static func downloading(_ r: Row) -> Bool { r.state != .done }
}

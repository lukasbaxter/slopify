import Foundation

/// A queue entry with its place in the whole queue, which is what a move or an undo names.
struct QueuePlaced: Identifiable, Equatable {
    let entry: QueueEntry
    let pos: Int
    var id: String { entry.id }
}

/// What is coming up, split as the queue page shows it: what was queued by hand ("Next in
/// queue"), then the rest of what was picked ("Next from: ...").
struct QueueSections: Equatable {
    var queued: [QueuePlaced] = []
    var fromContext: [QueuePlaced] = []
    var isEmpty: Bool { queued.isEmpty && fromContext.isEmpty }
}

/// The pure rules of the queue page.
enum QueueRules {
    /// Rows asked for at a time.
    static let page = 100

    /// Put there by the listener ("Play next", "Add to queue"), not by what was picked to play.
    static func isByHand(_ origin: QueueEntry.Origin) -> Bool { origin == .next || origin == .queue }

    /// The rows after the current song. The session carries only the next few entries, so the
    /// list read from the server is used; until it arrives, or when something else was put on
    /// since it was read, those few stand in. When the song moved on before the list was read
    /// again, what is left of it still stands.
    static func upcoming(loaded: [QueueEntry]?, upNext: [QueueEntry], currentId: String?) -> [QueueEntry] {
        var list = upNext
        if let loaded {
            let replaced = upNext.first.map { first in !loaded.contains { $0.id == first.id } } ?? false
            if !replaced { list = loaded }
        }
        if let currentId, let at = list.firstIndex(where: { $0.id == currentId }) { list = Array(list.dropFirst(at + 1)) }
        return list
    }

    /// `index`: the current song's place in the whole queue.
    static func sections(_ upcoming: [QueueEntry], index: Int) -> QueueSections {
        var s = QueueSections()
        for (i, e) in upcoming.enumerated() {
            let p = QueuePlaced(entry: e, pos: index + 1 + i)
            if isByHand(e.origin) { s.queued.append(p) } else { s.fromContext.append(p) }
        }
        return s
    }

    /// What the session shows of the queue: when any of it changes, the list is read again.
    static func shape(index: Int, length: Int, shuffle: Session.Shuffle, currentId: String?, upNext: [QueueEntry]) -> String {
        "\(index)/\(length)/\(shuffle.rawValue)/\(currentId ?? "")/" + upNext.map { $0.id + $0.origin.rawValue }.joined(separator: ",")
    }

    /// A row moved from one place in the upcoming rows to another.
    static func moved(_ list: [QueueEntry], id: String, to target: Int) -> [QueueEntry] {
        guard let from = list.firstIndex(where: { $0.id == id }) else { return list }
        var out = list
        let e = out.remove(at: from)
        out.insert(e, at: min(max(0, target), out.count))
        return out
    }

    /// More rows are worth asking for: the list read so far ends before the queue does.
    static func hasMore(loadedFrom: Int, count: Int, total: Int) -> Bool { loadedFrom + count < total }
}

/// The queue page's rows. The server owns the queue; this reads it a page at a time, reads it
/// again when the session changes, and shows an edit (move, remove, undo) at once while the
/// intent is on its way.
@MainActor @Observable
final class QueueModel {
    /// The upcoming rows as read from the server, starting at `loadedFrom`. Nil: not read yet.
    private(set) var loaded: [QueueEntry]?
    /// The last removed row, for undo.
    private(set) var removed: Removed?

    struct Removed: Equatable { let entry: QueueEntry; let pos: Int }

    @ObservationIgnored private var loadedFrom = 0
    @ObservationIgnored private var total = 0
    @ObservationIgnored private var generation = 0
    /// Edits on their way: the list is not read again under them (the server may not have
    /// taken them yet, and the row would jump back).
    @ObservationIgnored private var edits = 0
    @ObservationIgnored private var loadingMore = false
    @ObservationIgnored private var forget: Task<Void, Never>?

    func rows(_ player: Player) -> [QueueEntry] {
        QueueRules.upcoming(loaded: loaded, upNext: player.upNext, currentId: player.currentEntry?.id)
    }

    /// Reads the rows after the current song again; as many as are shown, so the list does
    /// not shrink under the finger.
    func reload(_ player: Player) async {
        guard edits == 0 else { return }
        generation += 1
        let g = generation
        let from = player.queueIndex + 1
        let want = min(500, max(QueueRules.page, loaded?.count ?? 0))
        guard let r = try? await player.queue(offset: from, limit: want), g == generation, edits == 0 else { return }
        loaded = r.items
        loadedFrom = from
        total = r.total
    }

    /// The end of the rows came on screen.
    func loadMore(_ player: Player) async {
        guard let have = loaded, !loadingMore, edits == 0, QueueRules.hasMore(loadedFrom: loadedFrom, count: have.count, total: total) else { return }
        loadingMore = true
        defer { loadingMore = false }
        let g = generation
        guard let r = try? await player.queue(offset: loadedFrom + have.count, limit: QueueRules.page), g == generation, edits == 0 else { return }
        let known = Set(have.map(\.id))
        loaded = have + r.items.filter { !known.contains($0.id) }
        total = r.total
    }

    func move(_ p: QueuePlaced, to pos: Int, player: Player) {
        let base = player.queueIndex + 1
        edit(player, rows: QueueRules.moved(rows(player), id: p.id, to: pos - base)) { player.moveInQueue(p.id, to: .int(pos)) }
    }

    /// Takes a row out and keeps it for a few seconds, for undo.
    func remove(_ p: QueuePlaced, player: Player) {
        edit(player, rows: rows(player).filter { $0.id != p.id }) { player.removeFromQueue([p.id]) }
        removed = Removed(entry: p.entry, pos: p.pos)
        forget?.cancel()
        forget = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled else { return }
            self?.removed = nil
        }
    }

    /// Puts the last removed row back where it was.
    func undoRemove(_ player: Player) {
        guard let r = removed else { return }
        forget?.cancel()
        removed = nil
        var rows = rows(player)
        // The server hands it back as a queued song, whatever it was: shown as one at once.
        var entry = r.entry
        entry.origin = .queue
        rows.insert(entry, at: min(max(0, r.pos - (player.queueIndex + 1)), rows.count))
        edit(player, rows: rows) { player.restoreToQueue(entryId: r.entry.id, trackId: r.entry.track.id, index: r.pos) }
    }

    func dismissUndo() { forget?.cancel(); removed = nil }

    /// "Clear queue" takes out what was queued by hand; the rest of what was picked plays on.
    func clearQueued(_ player: Player) {
        let rows = rows(player)
        let ids = rows.filter { QueueRules.isByHand($0.origin) }.map(\.id)
        guard !ids.isEmpty else { return }
        edit(player, rows: rows.filter { !QueueRules.isByHand($0.origin) }) { player.removeFromQueue(ids) }
    }

    /// Shows `rows` at once, sends the intent, and reads the list again once it is answered.
    private func edit(_ player: Player, rows: [QueueEntry], _ intent: () -> Task<Void, Never>) {
        loaded = rows
        loadedFrom = player.queueIndex + 1
        edits += 1
        generation += 1
        let sent = intent()
        Task { [weak self] in
            await sent.value
            guard let self else { return }
            self.edits -= 1
            await self.reload(player)
        }
    }
}

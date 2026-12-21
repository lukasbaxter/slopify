import Foundation

/// The small queue the phone keeps for itself while the server cannot be reached and it plays
/// downloaded songs (`OfflineSession`). Online the server owns the queue and none of this
/// runs. A pure value type, so its few rules are tested without audio; they follow the
/// server's (server/src/session/queue.ts) where a listener could tell the difference.
struct PlayQueue: Equatable, Sendable {
    private(set) var entries: [QueueEntry] = []
    private(set) var index = -1
    var repeatMode: Session.Repeat = .off
    private(set) var shuffled = false
    /// Entry ids in their real order while shuffled, to put them back.
    private(set) var unshuffled: [String]?

    var current: QueueEntry? { entries.indices.contains(index) ? entries[index] : nil }
    var isEmpty: Bool { entries.isEmpty }

    /// Starts something new. Shuffled, the chosen song stays first and the rest is scrambled.
    mutating func start<G: RandomNumberGenerator>(_ list: [QueueEntry], at start: Int, shuffle: Bool, using rng: inout G) {
        let i = list.indices.contains(start) ? start : 0
        shuffled = shuffle && list.count > 1
        if shuffled {
            var rest = list
            let chosen = rest.remove(at: i)
            entries = [chosen] + rest.shuffled(using: &rng)
            unshuffled = list.map(\.id)
            index = 0
        } else {
            entries = list
            unshuffled = nil
            index = list.isEmpty ? -1 : i
        }
    }

    /// The songs after the current one, in the order they will play. Under repeat-all it runs
    /// on from the top, so the output can preload across the end.
    func upNext(_ limit: Int) -> [QueueEntry] {
        guard current != nil, limit > 0 else { return [] }
        var out = Array(entries.dropFirst(index + 1).prefix(limit))
        if repeatMode == .all, !entries.isEmpty {
            var i = 0
            while out.count < limit, out.count < entries.count { out.append(entries[i % entries.count]); i += 1 }
        }
        return out
    }

    /// On to the next song. False at the end with nothing to go on to (repeat-all starts over).
    @discardableResult
    mutating func advance() -> Bool {
        guard current != nil else { return false }
        if index + 1 < entries.count { index += 1; return true }
        guard repeatMode == .all else { return false }
        index = 0
        return true
    }

    /// The song before, staying on the first.
    mutating func back() { if index > 0 { index -= 1 } }

    /// Makes an entry the current one. What was before it stays as history.
    @discardableResult
    mutating func jump(to entryId: String) -> Bool {
        guard let i = entries.firstIndex(where: { $0.id == entryId }) else { return false }
        index = i
        return true
    }

    /// "Play next": after the current song and earlier "Play next" songs. Otherwise the end.
    mutating func add(_ new: [QueueEntry], next: Bool) {
        guard !new.isEmpty else { return }
        if next, current != nil {
            var at = index + 1
            while at < entries.count, entries[at].origin == .next { at += 1 }
            entries.insert(contentsOf: new, at: at)
        } else {
            entries.append(contentsOf: new)
        }
        unshuffled?.append(contentsOf: new.map(\.id))
        if index < 0 { index = 0 }
    }

    /// Takes entries out. True when the current one went: the one after it is current now,
    /// or nothing is when it was the last.
    @discardableResult
    mutating func remove(_ ids: Set<String>) -> Bool {
        let currentId = current?.id
        let goneBefore = entries.prefix(max(0, index)).filter { ids.contains($0.id) }.count
        entries.removeAll { ids.contains($0.id) }
        unshuffled?.removeAll { ids.contains($0) }
        let removedCurrent = currentId.map(ids.contains) ?? false
        index -= goneBefore
        if index >= entries.count { index = removedCurrent ? -1 : entries.count - 1 }
        if removedCurrent, index < 0 { entries = []; unshuffled = nil }
        return removedCurrent
    }

    /// Moves an entry to a position in the queue. The current song stays the current song.
    mutating func move(_ entryId: String, to: Int) {
        guard let from = entries.firstIndex(where: { $0.id == entryId }) else { return }
        let currentId = current?.id
        let e = entries.remove(at: from)
        entries.insert(e, at: min(max(0, to), entries.count))
        if let currentId, let i = entries.firstIndex(where: { $0.id == currentId }) { index = i }
    }

    /// Shuffles what is coming up, or puts everything back in order. "Play next" songs stay next.
    mutating func setShuffle<G: RandomNumberGenerator>(_ on: Bool, using rng: inout G) {
        guard on != shuffled, let cur = current else { shuffled = on && !entries.isEmpty; return }
        if on {
            unshuffled = entries.map(\.id)
            let head = Array(entries.prefix(index + 1))
            let rest = entries.dropFirst(index + 1)
            let next = rest.prefix { $0.origin == .next }
            entries = head + next + rest.dropFirst(next.count).shuffled(using: &rng)
        } else if let order = unshuffled {
            let place = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
            entries.sort { (place[$0.id] ?? .max) < (place[$1.id] ?? .max) }
            index = entries.firstIndex { $0.id == cur.id } ?? index
            unshuffled = nil
        }
        shuffled = on
    }

    /// Removes everything that is coming up.
    mutating func clearUpcoming() {
        guard current != nil else { return }
        let gone = Set(entries.dropFirst(index + 1).map(\.id))
        entries.removeLast(entries.count - index - 1)
        unshuffled?.removeAll { gone.contains($0) }
    }
}

/// Seedable RNG so shuffle tests are deterministic.
struct SplitMix64: RandomNumberGenerator {
    var state: UInt64
    init(seed: UInt64 = UInt64.random(in: .min ... .max)) { state = seed }
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

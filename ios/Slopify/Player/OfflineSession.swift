import Foundation

/// Stands in for the server's play session while the server cannot be reached: a queue of
/// downloaded songs on this phone, steered by the same intents and shown as the same
/// `Session` shape, with this phone as the output. The `Player` uses it ONLY while offline,
/// and hands what is playing back to the server when the connection returns.
///
/// It also counts what was listened to, so the plays can be sent later
/// (`OfflineStore.recordPlay` / `flushPlays`).
@MainActor
final class OfflineSession {
    /// Songs sent along after the current one, as the server does.
    static let upNextCount = 20
    /// A song counts as played once this much of it was heard (the server's rule).
    static let playedAfterMs: Double = 8000
    /// Between reports, at most this much counts as listening.
    static let maxGapMs: Double = 15_000
    /// "Previous" goes to the song before only this close to the start.
    static let restartAfterMs = 3000

    private(set) var queue = PlayQueue()
    private(set) var context: PlayContext?
    private(set) var sleep: Session.Sleep?
    private var playing = false
    private var positionMs = 0
    private var at: Double = 0
    private var rev = 0
    private var controlSeq = 0
    private var nextId = 0
    private var listen: Listen?
    private var rng: SplitMix64

    private let device: DeviceInfo
    private let now: () -> Double
    /// A song was heard for long enough: its track id, and when it started (ms since 1970).
    private let recordPlay: (String, Double) -> Void

    private struct Listen { var entryId: String; var trackId: String; var startedAt: Double; var playedMs: Double; var lastSeen: Double; var playing: Bool; var logged: Bool }

    init(device: DeviceInfo, now: @escaping () -> Double = { SocketClock.localNow() },
         rng: SplitMix64 = SplitMix64(), recordPlay: @escaping (String, Double) -> Void) {
        self.device = device
        self.now = now
        self.rng = rng
        self.recordPlay = recordPlay
    }

    // MARK: - Reading

    /// The queue as a session. Times are this phone's own clock (there is no server to differ from).
    var session: Session {
        let t = now()
        return Session(
            rev: rev, playing: playing && queue.current != nil, positionMs: positionMs, at: at, serverTime: t,
            controlSeq: controlSeq, repeat: queue.repeatMode, shuffle: queue.shuffled ? .on : .off, context: context, sleep: sleep,
            device: OutputDevice(id: device.id, name: device.name, kind: device.kind, canPlay: true, online: true),
            current: queue.current, upNext: queue.upNext(Self.upNextCount), length: queue.entries.count, index: queue.index)
    }

    /// Every song in play order with where the current one is, for handing back to the server.
    var handBack: (trackIds: [String], index: Int)? {
        guard queue.current != nil else { return nil }
        return (queue.entries.map(\.track.id), queue.index)
    }

    // MARK: - Intents (the same set the server takes; each answers with the session after it)

    func play(_ tracks: [Track], startAt index: Int, context: PlayContext?, shuffle: Bool) -> Session {
        queue.start(entries(tracks, origin: .context), at: index, shuffle: shuffle, using: &rng)
        self.context = context
        if case .afterCurrent = sleep { sleep = nil }
        playing = true
        positionMs = 0
        return steered()
    }

    func pause(at positionMs: Int) -> Session {
        guard playing else { return session }
        self.positionMs = positionMs
        playing = false
        return steered()
    }

    func resume(at positionMs: Int) -> Session {
        guard queue.current != nil, !playing else { return session }
        self.positionMs = positionMs
        playing = true
        return steered()
    }

    func next() -> Session {
        // Past the last song: it stops there.
        // Skipping plays the song it lands on, also from a pause.
        playing = queue.advance()
        positionMs = 0
        return steered()
    }

    func previous(at positionMs: Int) -> Session {
        if positionMs <= Self.restartAfterMs { queue.back() }
        self.positionMs = 0
        if queue.current != nil { playing = true }
        return steered()
    }

    func seek(to positionMs: Int) -> Session {
        guard let cur = queue.current else { return session }
        self.positionMs = min(max(0, positionMs), cur.track.durationMs)
        return steered()
    }

    func setRepeat(_ mode: Session.Repeat) -> Session {
        queue.repeatMode = mode
        return changed()
    }

    /// Smart shuffle needs the server's recommendations: offline it is plain shuffle.
    func setShuffle(_ mode: Session.Shuffle) -> Session {
        queue.setShuffle(mode != .off, using: &rng)
        return changed()
    }

    func setSleep(_ sleep: Session.Sleep?) -> Session {
        self.sleep = sleep
        return changed()
    }

    func add(_ tracks: [Track], next: Bool) -> (session: Session, entryIds: [String]) {
        let wasEmpty = queue.current == nil
        let new = entries(tracks, origin: next ? .next : .queue)
        queue.add(new, next: next)
        // On an empty queue nothing starts playing.
        if wasEmpty { positionMs = 0; playing = false; context = nil }
        return (wasEmpty ? steered() : changed(), new.map(\.id))
    }

    func remove(_ entryIds: [String]) -> Session {
        guard queue.remove(Set(entryIds)) else { return changed() }
        positionMs = 0
        if queue.current == nil { playing = false }
        return steered()
    }

    func move(_ entryId: String, to: MoveInQueueBody.To) -> Session {
        switch to {
        case .int(let i): queue.move(entryId, to: i)
        case .next: queue.move(entryId, to: queue.index + (queue.entries.firstIndex { $0.id == entryId }.map { $0 > queue.index ? 1 : 0 } ?? 1))
        }
        return changed()
    }

    func playEntry(_ entryId: String) -> Session {
        guard queue.jump(to: entryId) else { return session }
        positionMs = 0
        playing = true
        return steered()
    }

    func clear() -> Session {
        queue.clearUpcoming()
        return changed()
    }

    // MARK: - What the output says

    /// From the output: what it is on and where. As on the server, the device making the sound
    /// is right. Returns the session when it changed in a way the screen shows.
    @discardableResult
    func report(_ r: SessionClientMessage.State) -> Session? {
        if let seq = r.controlSeq, seq < controlSeq { return nil }
        let t = now()
        var material = false
        guard let entryId = r.entryId else {
            listened(nil, at: t)
            material = playing
            playing = false
            at = t
            return material ? changed() : nil
        }
        guard queue.entries.contains(where: { $0.id == entryId }) else { return nil }
        if queue.current?.id != entryId {
            queue.jump(to: entryId)
            material = true
            if case .afterCurrent = sleep, playing {
                // The sleep timer: the song it waited for is over.
                sleep = nil; playing = false; positionMs = 0
                listened(nil, at: t)
                return steered()
            }
        }
        if playing != r.playing || abs(positionMs - r.positionMs) > 1500 && !r.playing { material = true }
        positionMs = r.positionMs
        playing = r.playing
        at = t
        if let cur = queue.current { listened((cur, r.playing), at: t) }
        if case .at(let due) = sleep, due <= t {
            sleep = nil
            if playing { playing = false; return steered() }
            material = true
        }
        return material ? changed() : nil
    }

    /// The offline queue is being left (handed back, signed out): what was heard so far counts.
    func close() { listened(nil, at: now()) }

    private func listened(_ next: (entry: QueueEntry, playing: Bool)?, at t: Double) {
        if var l = listen {
            if l.playing { l.playedMs += min(Self.maxGapMs, max(0, t - l.lastSeen)) }
            l.lastSeen = t
            if !l.logged, l.playedMs >= Self.playedAfterMs {
                l.logged = true
                recordPlay(l.trackId, l.startedAt)
            }
            listen = l
        }
        guard let next else { listen = nil; return }
        if listen?.entryId != next.entry.id {
            listen = Listen(entryId: next.entry.id, trackId: next.entry.track.id, startedAt: t, playedMs: 0, lastSeen: t, playing: next.playing, logged: false)
        } else {
            listen?.playing = next.playing
        }
    }

    // MARK: - Helpers

    private func entries(_ tracks: [Track], origin: QueueEntry.Origin) -> [QueueEntry] {
        tracks.map { t in
            nextId += 1
            return QueueEntry(id: "offline-\(nextId)", origin: origin, track: t)
        }
    }

    private func changed() -> Session {
        rev += 1
        return session
    }

    /// A change to the playback that the output has to follow.
    private func steered() -> Session {
        controlSeq += 1
        at = now()
        return changed()
    }
}

import Foundation

/// Makes the sound, when the session says this phone is the one playing. The session says
/// what and where; this plays it, reports back what is really happening, and moves on by
/// itself at the end of a song (the session hands out the songs coming up for exactly that),
/// so the music carries on while the server is out of reach.
///
/// Two rules keep it and the server in step (server/src/session/sessions.ts has the other half):
///  - For what is playing and where, this device is right: it reports, the session follows.
///  - When anyone moves the playback (Next on another device, or here), the session's
///    `controlSeq` goes up and this obeys the session. Otherwise it leaves its own sound alone.
///
/// When another device is the output, nothing is loaded here and nothing is reported.
@MainActor
final class LocalOutput {
    // MARK: What the player reads

    /// The queue entry this phone has loaded. Nil: nothing here makes sound.
    private(set) var loaded: QueueEntry?
    /// Asked to play (true while buffering too).
    private(set) var wantPlaying = false
    /// Asked to play but no sound yet.
    private(set) var buffering = false
    /// The engine gave up on the loaded song.
    private(set) var failure: String?
    private(set) var delivered: Delivered?
    /// The stream's own length in seconds, once known.
    private(set) var streamDuration: Double?

    /// Something above changed.
    var onChange: () -> Void = {}
    /// Tell the session what this device is doing.
    var report: (SessionClientMessage.State) -> Void = { _ in }
    /// The songs coming up, a few seconds after the current one sounds: have the server prepare them.
    var warm: ([QueueEntry]) -> Void = { _ in }
    /// The server's clock, ms (the sleep timer is on it).
    var serverNow: () -> Double = { SocketClock.localNow() }

    // MARK: Wiring

    private var engine: AudioEngine
    private let makeEngine: () -> AudioEngine
    private let audioSession: AudioSessionControlling?
    private let source: StreamSourcing
    private let prefs: Prefs
    /// How long the current song sounds before the next one is fetched, ms: the next song
    /// must not compete with the current one for the connection. Tests set 0.
    var headStartMs: Double = 4000
    /// Between reports while playing.
    var reportEvery: Duration = .seconds(5)

    // MARK: State

    /// What the engine knows the loaded entry as. It differs from `loaded.id` only after a
    /// hand-back, when the same sound belongs to a new entry.
    private var engineId: String?
    /// The current entry and the ones after it, as the session last gave them.
    private var plan: [QueueEntry] = []
    private var repeatMode: Session.Repeat = .off
    private var sleep: Session.Sleep?
    private var context: PlayContext?
    /// The last session said this phone is the output.
    private(set) var here = false
    /// The session's controlSeq this has obeyed. Nil until the first session of this run.
    private var actedOn: Int?
    /// An intent of this phone's own is on its way: the next session is its answer.
    private var expecting = false
    private var holds = 0
    private var unreported = false
    private var loadGen = 0
    private var pendingMs: Double = 0
    private var heard = false
    private var heardAt: Double = 0
    private var interrupted = false
    private var prepareTask: Task<Void, Never>?
    private var warmTask: Task<Void, Never>?
    private var reportTask: Task<Void, Never>?
    private var sleepTask: Task<Void, Never>?

    init(makeEngine: @escaping () -> AudioEngine, audioSession: AudioSessionControlling?, source: StreamSourcing, prefs: Prefs) {
        self.makeEngine = makeEngine
        self.audioSession = audioSession
        self.source = source
        self.prefs = prefs
        engine = makeEngine()
        engine.events = self
        audioSession?.onInterruptionBegan = { [weak self] in self?.interruptionBegan() }
        audioSession?.onInterruptionEnded = { [weak self] resume in self?.interruptionEnded(resume) }
        // Headphones taken out: music pauses.
        audioSession?.onRouteLost = { [weak self] in if self?.wantPlaying == true { self?.pause() } }
        audioSession?.onMediaServicesReset = { [weak self] in self?.mediaServicesReset() }
    }

    /// Where the sound is, ms. Nil when nothing is loaded here.
    var positionMs: Double? {
        guard loaded != nil else { return nil }
        return engineId != nil && engine.currentId == engineId ? engine.currentTime * 1000 : pendingMs
    }

    /// Seconds from what the engine plays to what is heard (Bluetooth), while playing here.
    var outputLag: Double {
        guard loaded != nil, wantPlaying, let v = audioSession?.outputLatency, v.isFinite else { return 0 }
        return min(2, max(0, v))
    }

    // MARK: - Following the session

    /// Brings the sound into line with the session. `position`: where the session says its
    /// current song is now, ms.
    func follow(_ s: Session?, isOutput: Bool, position: Double) {
        guard let s, isOutput, let cur = s.current else {
            // The sound is elsewhere now, or the queue is empty.
            here = isOutput && s != nil
            if loaded != nil { stop() }
            actedOn = s?.controlSeq
            expecting = false
            plan = []
            return
        }
        here = true
        plan = [cur] + s.upNext
        repeatMode = s.repeat
        context = s.context
        let coldStart = actedOn == nil && !expecting
        let commanded = actedOn.map { $0 != s.controlSeq } ?? expecting
        actedOn = s.controlSeq
        expecting = false
        if sleep != s.sleep { sleep = s.sleep; scheduleSleep() }

        if loaded?.id != cur.id {
            if coldStart {
                // The app was just opened and the session still names this phone as playing
                // (it was closed mid-song): opening the app must not start music. Say so.
                if s.playing { report(.init(entryId: cur.id, positionMs: Int(position.rounded()), playing: false, controlSeq: s.controlSeq)) }
            } else if commanded || loaded == nil {
                if s.playing { load(cur, at: position, play: true) }
                // Paused on another song: nothing is fetched until it is played.
                else if loaded != nil { stop(deactivate: false) }
            }
            // Otherwise: this phone moved on by itself and the session has not caught up yet.
        } else if commanded {
            if let mine = positionMs, abs(mine - position) > 1500 { seekEngine(position) }
            if s.playing, !wantPlaying { play() } else if !s.playing, wantPlaying { pauseEngine() }
        }
        prepareNext()
    }

    /// The same sound now belongs to the server's session (the offline queue was handed back):
    /// keep playing, under the entry the server made for it.
    func rebind(to s: Session) {
        guard let cur = s.current, let l = loaded, l.track.id == cur.track.id else { return }
        loaded = cur
        plan = [cur] + s.upNext
        repeatMode = s.repeat
        context = s.context
        actedOn = s.controlSeq
        here = true
    }

    /// An intent of this phone's own is going out. Until `endIntent`, nothing is reported: a
    /// report that reaches the server before the intent would be taken for a move of its own
    /// (after Next: one song too far).
    func beginIntent() {
        holds += 1
        expecting = true
    }

    func endIntent() {
        holds = max(0, holds - 1)
        if holds == 0, unreported { tell() }
    }

    // MARK: - This phone's own controls (they act at once; the intent follows)

    func pause() {
        guard loaded != nil else { return }
        pauseEngine()
        tell()
    }

    /// Plays `entry` from `position` ms: carries on when it is loaded, else loads it.
    func resume(_ entry: QueueEntry, at position: Double) {
        if loaded?.id == entry.id, engineId != nil, failure == nil { play() } else { load(entry, at: position, play: true) }
        tell()
    }

    func seek(to position: Double) {
        guard loaded != nil else { return }
        seekEngine(position)
        tell()
    }

    /// Starts another entry from the top (Next, or a tap in the queue).
    func skip(to entry: QueueEntry) {
        load(entry, at: 0, play: true)
        tell()
    }

    /// The entries after the loaded one, as far as this phone knows them.
    var upcoming: [QueueEntry] {
        guard let cur = loaded, let i = plan.firstIndex(where: { $0.id == cur.id }) else { return [] }
        return Array(plan[(i + 1)...])
    }

    /// Signed out, or the sound moved away.
    func stop(deactivate: Bool = true) {
        loadGen += 1
        prepareTask?.cancel(); warmTask?.cancel(); reportTask?.cancel(); reportTask = nil
        engine.unload()
        loaded = nil; engineId = nil; delivered = nil; streamDuration = nil
        wantPlaying = false; buffering = false; failure = nil; interrupted = false
        if deactivate { audioSession?.deactivate() }
        onChange()
    }

    /// Signed out: the next account starts from nothing.
    func reset() {
        stop()
        sleepTask?.cancel(); sleepTask = nil
        plan = []; sleep = nil; context = nil; repeatMode = .off
        here = false; actedOn = nil; expecting = false; holds = 0; unreported = false
    }

    // MARK: - Engine

    private func load(_ entry: QueueEntry, at position: Double, play: Bool) {
        loadGen += 1
        let gen = loadGen
        prepareTask?.cancel(); warmTask?.cancel()
        loaded = entry
        engineId = nil; delivered = nil; streamDuration = nil
        wantPlaying = play; buffering = play; failure = nil
        heard = false
        pendingMs = max(0, position)
        if play { audioSession?.activate() }
        if let item = source.item(for: entry, context: context) {
            start(item, play: play)
        } else {
            // A stream needs a ticket in its address; none is at hand yet.
            Task { [weak self] in
                guard let self else { return }
                let ok = await self.source.prepare()
                guard gen == self.loadGen else { return }
                if ok, let item = self.source.item(for: entry, context: self.context) { self.start(item, play: self.wantPlaying) }
                else { self.failed(L("Offline: only downloaded songs play")) }
            }
        }
        keepReporting()
        onChange()
    }

    private func start(_ item: AudioItem, play: Bool) {
        engine.setVolume(1)
        engine.load(item, at: pendingMs / 1000, play: play)
        engineId = item.id
        delivered = Delivered(item)
        prepareNext()
        onChange()
    }

    private func play() {
        audioSession?.activate()
        wantPlaying = true
        buffering = !heard
        if engineId != nil { engine.play() }
        keepReporting()
        onChange()
    }

    private func pauseEngine() {
        if let p = positionMs { pendingMs = p }
        wantPlaying = false
        buffering = false
        if engineId != nil { engine.pause() }
        onChange()
    }

    private func seekEngine(_ position: Double) {
        pendingMs = max(0, position)
        if engineId != nil {
            engine.seek(to: pendingMs / 1000)
            buffering = wantPlaying
        }
        onChange()
    }

    private func failed(_ message: String) {
        failure = message
        wantPlaying = false; buffering = false
        tell()
        onChange()
    }

    /// Gives the engine what follows the current song, once this one has a head start.
    private func prepareNext() {
        prepareTask?.cancel(); prepareTask = nil
        guard let cur = loaded, let id = engineId else { return }
        let afterCurrent: Bool = { if case .afterCurrent = sleep { true } else { false } }()
        // Repeat one: the same song again, seamless.
        guard !afterCurrent, let next = repeatMode == .one ? cur : upcoming.first else {
            engine.setNext(nil, transition: .none)
            return
        }
        let transition: AudioTransition = repeatMode == .one ? .gapless
            : StreamPolicy.transition(current: cur.track, next: next.track, context: context, crossfade: prefs.crossfade,
                                      gapless: prefs.gapless, repeatOne: false, sleepAfterCurrent: false)
        let apply = { [weak self] in
            guard let self, self.engineId == id, let item = self.source.item(for: next, context: self.context) else { return }
            self.engine.setNext(item, transition: transition)
        }
        if heard, SocketClock.localNow() - heardAt >= headStartMs { apply(); return }
        prepareTask = Task { [weak self] in
            while let self, !Task.isCancelled, !self.heard || SocketClock.localNow() - self.heardAt < self.headStartMs {
                try? await Task.sleep(for: .milliseconds(250))
            }
            guard !Task.isCancelled else { return }
            apply()
        }
    }

    // MARK: - Reports

    /// Says where this is right now (before the sound is moved away, after a reconnect).
    func reportNow() { tell() }

    private func tell() {
        guard here, let loaded else { return }
        if holds > 0 { unreported = true; return }
        unreported = false
        report(.init(entryId: loaded.id, positionMs: Int((positionMs ?? 0).rounded()), playing: wantPlaying, controlSeq: actedOn))
    }

    /// While playing, the session hears where this is every few seconds.
    private func keepReporting() {
        guard reportTask == nil else { return }
        reportTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let every = self?.reportEvery else { return }
                try? await Task.sleep(for: every)
                guard !Task.isCancelled, let self else { return }
                if self.wantPlaying { self.tell() }
            }
        }
    }

    /// The sleep timer set to a time: this phone stops by itself when it is due.
    private func scheduleSleep() {
        sleepTask?.cancel(); sleepTask = nil
        guard case .at(let due) = sleep else { return }
        let wait = max(0, due - serverNow())
        sleepTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(wait)))
            guard !Task.isCancelled, let self, self.wantPlaying else { return }
            self.pause()
        }
    }

    // MARK: - Audio session

    private func interruptionBegan() {
        guard wantPlaying else { return }
        interrupted = true
        pause()
    }

    /// A call ended, Siri is done: carry on only when the system says it is appropriate.
    private func interruptionEnded(_ shouldResume: Bool) {
        let resume = interrupted && shouldResume
        interrupted = false
        guard resume, loaded != nil else { return }
        play()
        tell()
    }

    /// The system's audio services restarted: every player object is dead. Build the engine
    /// again and carry on where it was.
    private func mediaServicesReset() {
        let was = loaded, at = positionMs ?? 0, playing = wantPlaying
        engine = makeEngine()
        engine.events = self
        engineId = nil
        if let was { load(was, at: at, play: playing) }
    }
}

// MARK: - Engine events

extension LocalOutput: AudioEngineEvents {
    func audioHeard(_ id: String) {
        guard id == engineId else { return }
        let first = !heard
        if first { heardAt = SocketClock.localNow() }
        heard = true
        buffering = false
        tell()
        onChange()
        guard first else { return }
        prepareNext()
        let entry = loaded?.id
        warmTask?.cancel()
        warmTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled, let self, self.loaded?.id == entry, self.wantPlaying else { return }
            let next = Array(self.upcoming.prefix(3))
            if !next.isEmpty { self.warm(next) }
        }
    }

    func audioWaiting(_ id: String) {
        guard id == engineId, wantPlaying, !buffering else { return }
        buffering = true
        onChange()
    }

    /// The song ended and nothing took over by itself: on to the next one, and say so.
    func audioEnded(_ id: String) {
        guard id == engineId, let cur = loaded else { return }
        if repeatMode == .one { load(cur, at: 0, play: true); tell(); return }
        guard let next = upcoming.first else {
            // The queue ran out.
            stop()
            if holds == 0 { report(.init(entryId: nil, positionMs: 0, playing: false, controlSeq: actedOn)) }
            return
        }
        // Sleep timer "after this song": the next one is shown, not played.
        if case .afterCurrent = sleep {
            stop(deactivate: false)
            if holds == 0 { report(.init(entryId: next.id, positionMs: 0, playing: false, controlSeq: actedOn)) }
            return
        }
        load(next, at: 0, play: true)
        tell()
    }

    /// The preloaded next song took over by itself (gapless, crossfade).
    func audioAdvanced(to id: String) {
        guard let cur = loaded else { return }
        let entry = repeatMode == .one && id == engineId ? cur : upcoming.first { $0.id == id }
        guard let entry else {
            // The queue changed under a preloaded song: play what the queue says now.
            if let next = upcoming.first { load(next, at: 0, play: true); tell() } else { stop() }
            return
        }
        loaded = entry
        engineId = id
        delivered = source.item(for: entry, context: context).map(Delivered.init) ?? delivered
        streamDuration = nil
        pendingMs = 0
        heard = true
        heardAt = SocketClock.localNow()
        buffering = false
        tell()
        prepareNext()
        onChange()
    }

    func audioFailed(_ id: String, message: String) {
        guard id == engineId else { return }
        failed(message)
    }

    func audioDuration(_ id: String, seconds: Double) {
        guard id == engineId, abs(seconds - (streamDuration ?? 0)) > 0.5 else { return }
        streamDuration = seconds
        onChange()
    }

    func audioStarved(_ id: String) { source.noteStarve() }

    /// Built again from the address in use now, so a retry follows a move between home and
    /// main (a song started at home keeps going on the main address once home is gone).
    func audioItemForRetry(_ item: AudioItem) -> AudioItem {
        let entry = item.id == engineId ? loaded : plan.first { $0.id == item.id }
        guard let entry, var fresh = source.item(for: entry, context: context) else { return item }
        fresh.id = item.id
        if item.id == engineId { delivered = Delivered(fresh) }
        return fresh
    }
}

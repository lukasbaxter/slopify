import Foundation

/// What the screens talk to for playback. The server owns the play session (what is playing,
/// the queue, shuffle, repeat, which device makes the sound); this shows the latest copy and
/// sends what the listener wants as INTENTS. It never edits a queue of its own.
///
///     player.play(.album(id: album.id), tracks: album.tracks, startAt: 3)
///     player.togglePlay()
///     player.addToQueue([track])
///
/// Buttons answer at once: an intent first changes what is shown (and, when this phone is the
/// output, its own sound), then goes to the server, whose answer replaces the guess.
///
/// When this phone is the session's output, `LocalOutput` plays; when another device is, this
/// only mirrors and the same controls steer that device. With no server in reach, a small
/// local queue of downloaded songs stands in (`OfflineSession`) until the connection returns.
@MainActor @Observable
final class Player: Queueing {
    // MARK: - What the screens read

    /// The queue entry that is current, and its song.
    private(set) var currentEntry: QueueEntry?
    var current: Track? { currentEntry?.track }
    /// The songs after the current one, in the order they will play (the server sends about twenty).
    private(set) var upNext: [QueueEntry] = []
    private(set) var isPlaying = false
    /// Asked to play, no sound yet (buffering).
    private(set) var isLoading = false
    /// Seconds; moves about twice a second while playing. For a smooth bar read `positionNow()`
    /// from a `TimelineView`.
    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    private(set) var repeatMode: Session.Repeat = .off
    private(set) var shuffle: Session.Shuffle = .off
    /// What was picked to play ("Playing from ...").
    private(set) var context: PlayContext?
    private(set) var sleep: Session.Sleep?
    /// The device making the sound. Nil: nothing has played yet.
    private(set) var output: OutputDevice?
    /// The account's devices that are connected now, this phone included.
    var devices: [ConnectedDevice] { link.devices }
    /// Entries in the whole queue, and the current one's place in it (-1: none).
    private(set) var queueLength = 0
    private(set) var queueIndex = -1
    /// Playing the phone's own queue of downloaded songs, because the server is out of reach.
    private(set) var isOffline = false
    private(set) var error: String?
    /// How this phone gets the current song. Nil when it is not the one playing it.
    private(set) var deliveredProfile: Delivered?
    /// Goes up with every position update (about every 0.5 s while playing).
    private(set) var progressTick = 0

    /// This phone as the session knows it.
    let device: DeviceInfo
    /// The session names this phone as the output.
    var isOutputHere: Bool { output?.id == device.id }
    /// Another device is making the sound and is connected: this phone is its remote control.
    var isRemote: Bool { output.map { $0.id != device.id && $0.online } ?? false }

    /// Whether this song is the current one (a row draws itself as playing).
    func isCurrent(_ track: Track) -> Bool { current?.id == track.id }
    func isCurrent(trackId: String) -> Bool { current?.id == trackId }
    /// Whether what plays was picked from this album, playlist, artist... (a page's play button shows pause).
    func isPlaying(from kind: PlayContext.Kind, id: String? = nil) -> Bool {
        isPlaying && isContext(kind, id: id)
    }
    func isContext(_ kind: PlayContext.Kind, id: String? = nil) -> Bool {
        context?.kind == kind && context?.id == id
    }

    /// The playhead right now in seconds, for seek bars and lyrics: this phone's own sound when
    /// it plays, else the session's position moved forward on the server's clock.
    func positionNow() -> Double {
        guard let s = shownSession, let cur = s.current else { return 0 }
        let ms = driving ? (localOutput.positionMs ?? 0) : link.position(of: s)
        let length = duration > 0 ? duration : cur.track.duration
        return max(0, length > 0 ? min(ms / 1000, length) : ms / 1000)
    }

    /// Seconds between what this phone plays and what is heard (Bluetooth); 0 when it is not playing.
    func outputLag() -> Double { driving ? localOutput.outputLag : 0 }

    /// The error strip was tapped.
    func clearError() { if error != nil { error = nil } }

    // MARK: - Wiring

    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let link: SessionClient
    @ObservationIgnored private let localOutput: LocalOutput
    @ObservationIgnored private let offline: OfflineHooks
    /// The lock screen and Control Centre.
    @ObservationIgnored var lockScreen: NowPlayingPublishing? { didSet { updateLockScreen() } }
    /// Hearts, for the lock screen's like button.
    @ObservationIgnored var likes: Likes?
    /// Something the listener should read (a toast): "Offline: only downloaded songs play".
    @ObservationIgnored var onNotice: (String) -> Void = { _ in }

    /// What the player needs of the downloads.
    struct OfflineHooks {
        /// The app counts as offline (Connectivity).
        var isOffline: () -> Bool = { false }
        /// The song is on this phone.
        var has: (String) -> Bool = { _ in false }
        /// A song played from the offline queue, to hand in later.
        var recordPlay: (_ trackId: String, _ at: Double) -> Void = { _, _ in }
    }

    // MARK: - State

    /// The server's session, as last accepted.
    @ObservationIgnored private var server: Session?
    /// The phone's own queue while the server is out of reach. Nil online.
    @ObservationIgnored private var local: OfflineSession?
    /// The session as it will be once the intents on their way are answered.
    @ObservationIgnored private var optimistic: Session?
    @ObservationIgnored private var inFlight = 0
    /// What the published values were last made from.
    @ObservationIgnored private var shownSession: Session?
    /// This phone's own sound is the current song: its state is the truth, not the session's.
    @ObservationIgnored private var driving = false
    @ObservationIgnored private var ticker: Timer?
    @ObservationIgnored private var pendingReport: SessionClientMessage.State?
    @ObservationIgnored private var reporting: Task<Void, Never>?
    @ObservationIgnored private var handingBack = false
    @ObservationIgnored private var warmedAt: [String: Double] = [:]

    init(api: APIClient, link: SessionClient, output: LocalOutput, offline: OfflineHooks = OfflineHooks()) {
        self.api = api
        self.link = link
        self.localOutput = output
        self.offline = offline
        device = link.device
        link.onSession = { [weak self] s, fresh in self?.accept(s, fresh: fresh) }
        link.onConnected = { [weak self] in self?.connected() }
        link.playsHere = { [weak output] in output?.wantPlaying == true }
        output.onChange = { [weak self] in self?.refresh() }
        output.report = { [weak self] state in self?.report(state) }
        output.serverNow = { [weak link] in link?.serverNow() ?? SocketClock.localNow() }
        output.warm = { [weak self] entries in self?.warm(entries.map(\.track.id)) }
    }

    /// Signed out: nothing of the last account stays.
    func reset() {
        local?.close(); local = nil
        server = nil; optimistic = nil; inFlight = 0
        pendingReport = nil; reporting?.cancel(); reporting = nil
        warmedAt = [:]
        error = nil
        localOutput.reset()
        refresh()
    }

    // MARK: - Starting playback

    /// Plays something new: an album, a playlist, an artist, liked songs, the whole library,
    /// a station, or a list of songs. `tracks` is the list as the page shows it, when it has
    /// one: it lets the mini player answer before the server does, and it is what plays
    /// offline (its downloaded songs). `index`: where in `tracks` to start.
    @discardableResult
    func play(_ source: PlayBody.Source, tracks: [Track]? = nil, startAt index: Int? = nil, shuffle: Bool? = nil) -> Task<Void, Never> {
        let context = Self.context(of: source)
        if offline.isOffline() {
            playOffline(tracks, startAt: index, context: context, shuffle: shuffle)
            return Task {}
        }
        leaveOffline()
        let start = index.flatMap { i in tracks.flatMap { $0.indices.contains(i) ? $0[i] : nil } }
        // While this phone is a remote control, what is picked plays where the sound already is.
        let body = PlayBody(source: source, startTrackId: start?.id, startIndex: start == nil ? nil : index, shuffle: shuffle,
                            deviceId: isRemote ? output?.id : nil)
        let willShuffle = shuffle ?? (self.shuffle != .off)
        return send(steers: true, here: !isRemote, guess: { s in
            guard let tracks, !tracks.isEmpty else { return }
            // Shuffled without a chosen song, the server picks: nothing to show yet.
            guard let first = start ?? (willShuffle ? nil : tracks.first) else { return }
            let at = tracks.firstIndex { $0.id == first.id } ?? 0
            s.current = QueueEntry(id: Self.pendingId, origin: .context, track: first)
            s.upNext = willShuffle ? [] : tracks.dropFirst(at + 1).prefix(20).enumerated().map {
                QueueEntry(id: "\(Self.pendingId)-\($0.offset)", origin: .context, track: $0.element)
            }
            s.context = context
            s.playing = true
            s.positionMs = 0
            if !self.isRemote { s.device = OutputDevice(id: self.device.id, name: self.device.name, kind: self.device.kind, canPlay: true, online: true) }
        }, { try await $0.call(Routes.play, body: body) }, unreachable: { [weak self] in
            // The server could not be reached after all: what is downloaded plays.
            self?.playOffline(tracks, startAt: index, context: context, shuffle: shuffle)
        })
    }

    /// Plays a list of songs that is not one of the server's own lists (search results, a mix).
    @discardableResult
    func play(tracks: [Track], startAt index: Int = 0, name: String? = nil, shuffle: Bool? = nil) -> Task<Void, Never> {
        guard !tracks.isEmpty else { return Task {} }
        return play(.tracks(.init(ids: tracks.map(\.id), name: name)), tracks: tracks, startAt: index, shuffle: shuffle)
    }

    // MARK: - Transport

    @discardableResult
    func togglePlay() -> Task<Void, Never> { isPlaying ? pause() : resume() }

    @discardableResult
    func pause() -> Task<Void, Never> {
        guard shownSession?.current != nil else { return Task {} }
        let at = positionMsNow()
        if let local { return took(local.pause(at: at)) }
        let mine = isOutputHere
        return send(steers: true, done: mine, act: mine ? { $0.pause() } : nil,
                    guess: { s in s.playing = false; s.positionMs = at }, { try await $0.call(Routes.pause) })
    }

    /// Carries on playing. With no device playing, this phone takes over.
    @discardableResult
    func resume() -> Task<Void, Never> {
        guard let entry = shownSession?.current else { return Task {} }
        let at = positionMsNow()
        if let local { return took(local.resume(at: at)) }
        let mine = isOutputHere
        return send(steers: true, here: !isRemote, done: mine, act: mine ? { $0.resume(entry, at: Double(at)) } : nil,
                    guess: { s in s.playing = true; s.positionMs = at }, { try await $0.call(Routes.resume) })
    }

    @discardableResult
    func next() -> Task<Void, Never> {
        if let local { return took(local.next()) }
        let following = shownSession?.upNext.first
        // A guessed entry has no id the server knows: nothing to play until it has answered.
        let mine = isOutputHere && following.map { !$0.id.hasPrefix(Self.pendingId) } == true
        return send(steers: true, done: mine, act: mine ? { out in following.map { out.skip(to: $0) } } : nil, guess: { s in
            guard let following else { return }
            s.current = following
            s.upNext.removeFirst()
            s.index += 1
            s.positionMs = 0
            // Skipping plays the song it lands on, also from a pause.
            s.playing = true
        }, { try await $0.call(Routes.next) })
    }

    /// Back to the start of the song, or to the song before when already near its start.
    @discardableResult
    func previous() -> Task<Void, Never> {
        let at = positionMsNow()
        if let local { return took(local.previous(at: at)) }
        let restarts = at > OfflineSession.restartAfterMs
        let mine = restarts && isOutputHere
        return send(steers: true, done: mine, act: mine ? { $0.seek(to: 0) } : nil, guess: { s in if restarts { s.positionMs = 0 }; s.playing = true }, { try await $0.call(Routes.previous) })
    }

    @discardableResult
    func seek(to seconds: Double) -> Task<Void, Never> {
        guard let cur = shownSession?.current else { return Task {} }
        let ms = min(max(0, Int((seconds * 1000).rounded())), max(cur.track.durationMs, 0))
        if let local { return took(local.seek(to: ms)) }
        let mine = isOutputHere
        return send(steers: true, done: mine, act: mine ? { $0.seek(to: Double(ms)) } : nil, guess: { s in s.positionMs = ms }, { try await $0.call(Routes.seek, body: .init(positionMs: ms)) })
    }

    @discardableResult
    func setRepeat(_ mode: Session.Repeat) -> Task<Void, Never> {
        if let local { return took(local.setRepeat(mode)) }
        return send(guess: { $0.repeat = mode }, { try await $0.call(Routes.setRepeat, body: .init(repeat: mode)) })
    }

    @discardableResult
    func setShuffle(_ mode: Session.Shuffle) -> Task<Void, Never> {
        if let local { return took(local.setShuffle(mode)) }
        return send(guess: { $0.shuffle = mode }, { try await $0.call(Routes.setShuffle, body: .init(shuffle: mode)) })
    }

    /// Sets or clears the sleep timer.
    @discardableResult
    func setSleepTimer(_ sleep: Session.Sleep?) -> Task<Void, Never> {
        if let local { return took(local.setSleep(sleep)) }
        return send(guess: { $0.sleep = sleep }, { try await $0.call(Routes.setSleep, body: .init(sleep: sleep)) })
    }

    // MARK: - Queue

    /// "Add to queue": the end. (Also what a track row's swipe does.)
    func addToQueue(_ tracks: [Track]) { addToQueue(tracks, next: false) }

    /// "Play next": after the current song and earlier "Play next" songs.
    func playNext(_ tracks: [Track]) { addToQueue(tracks, next: true) }

    /// Adds songs and answers with the places made, for undo (`removeFromQueue`). On an empty
    /// queue nothing starts playing.
    @discardableResult
    func addToQueue(_ tracks: [Track], next: Bool) -> Task<[String], Never> {
        guard !tracks.isEmpty else { return Task { [] } }
        if offline.isOffline(), local == nil, tracks.contains(where: { offline.has($0.id) }) { enterOffline() }
        if let local {
            let mine = tracks.filter { offline.has($0.id) }
            guard !mine.isEmpty else { onNotice(L("Offline: only downloaded songs play")); return Task { [] } }
            let r = local.add(mine, next: next)
            took(r.session)
            return Task { r.entryIds }
        }
        let body = AddToQueueBody(trackIds: tracks.map(\.id), where: next ? .next : .end)
        return Task { [weak self] in
            guard let self else { return [] }
            do {
                let r = try await self.api.call(Routes.queueAdd, body: body)
                self.accept(r.session)
                return r.entryIds
            } catch {
                self.failed(error)
                return []
            }
        }
    }

    @discardableResult
    func removeFromQueue(_ entryIds: [String]) -> Task<Void, Never> {
        guard !entryIds.isEmpty else { return Task {} }
        if let local { return took(local.remove(entryIds)) }
        let gone = Set(entryIds)
        // Removing the current song moves the playback: the server decides what is next.
        let steers = currentEntry.map { gone.contains($0.id) } ?? false
        return send(steers: steers, guess: { s in
            let before = s.upNext.count
            s.upNext.removeAll { gone.contains($0.id) }
            s.length -= before - s.upNext.count
        }, { try await $0.call(Routes.queueRemove, body: .init(entryIds: entryIds)) })
    }

    /// Puts a removed entry back where it was (undo). `index`: its place in the whole queue.
    @discardableResult
    func restoreToQueue(entryId: String, trackId: String, index: Int) -> Task<Void, Never> {
        guard local == nil else { return Task {} }
        return send({ try await $0.call(Routes.queueRestore, body: .init(entryId: entryId, trackId: trackId, index: index)) })
    }

    /// Removes everything that is coming up.
    @discardableResult
    func clearQueue() -> Task<Void, Never> {
        if let local { return took(local.clear()) }
        return send(guess: { s in s.length -= s.upNext.count; s.upNext = [] }, { try await $0.call(Routes.queueClear) })
    }

    /// Moves an entry to a place in the whole queue (`queueIndex + 1` is right after the
    /// current song), or to where "Play next" puts things.
    @discardableResult
    func moveInQueue(_ entryId: String, to: MoveInQueueBody.To) -> Task<Void, Never> {
        if let local { return took(local.move(entryId, to: to)) }
        return send(guess: { s in
            guard let from = s.upNext.firstIndex(where: { $0.id == entryId }) else { return }
            let target: Int
            switch to {
            case .int(let i): target = i - (s.index + 1)
            case .next: target = s.upNext.prefix { $0.origin == .next && $0.id != entryId }.count
            }
            let e = s.upNext.remove(at: from)
            s.upNext.insert(e, at: min(max(0, target), s.upNext.count))
        }, { try await $0.call(Routes.queueMove, params: .init(entryId: entryId), body: .init(to: to)) })
    }

    /// "Play now" on a queue entry. What was before it stays as history.
    @discardableResult
    func playQueueEntry(_ entryId: String) -> Task<Void, Never> {
        if let local { return took(local.playEntry(entryId)) }
        let i = shownSession?.upNext.firstIndex { $0.id == entryId }
        let entry = isOutputHere ? i.flatMap { shownSession?.upNext[$0] } : nil
        return send(steers: true, here: !isRemote, done: entry != nil, act: entry.map { e in { $0.skip(to: e) } }, guess: { s in
            guard let i else { return }
            s.current = s.upNext[i]
            s.upNext.removeFirst(i + 1)
            s.index += i + 1
            s.positionMs = 0
            s.playing = true
        }, { try await $0.call(Routes.queuePlay, params: .init(entryId: entryId)) })
    }

    /// The whole queue, history included, a page at a time (the queue screen).
    func queue(offset: Int = 0, limit: Int = 200) async throws -> GetSessionQueueResponse {
        if let local {
            let all = local.queue.entries
            return .init(items: Array(all.dropFirst(offset).prefix(limit)), total: all.count, index: local.queue.index)
        }
        return try await api.call(Routes.sessionQueue, query: .init(offset: offset, limit: limit))
    }

    // MARK: - Devices

    /// Moves the sound to another device, or to this phone (`device.id`). It carries on from
    /// the same place. `play`: nil keeps playing if it was.
    @discardableResult
    func transferPlayback(to deviceId: String, play: Bool? = nil) -> Task<Void, Never> {
        guard local == nil else { return Task {} }
        // The server moves the sound from where it believes the song is: tell it exactly first.
        if isOutputHere, deviceId != device.id { localOutput.reportNow() }
        let target = devices.first { $0.id == deviceId }
        return send(steers: true, here: deviceId == device.id, guess: { s in
            if let target { s.device = OutputDevice(id: target.id, name: target.name, kind: target.kind, canPlay: target.canPlay, online: true) }
            if let play { s.playing = play && s.current != nil }
        }, { try await $0.call(Routes.transfer, body: .init(deviceId: deviceId, play: play)) })
    }

    // MARK: - Getting ready

    /// Touch-down on a row: have the server prepare the song, so a tap that follows starts
    /// fast. Once a minute per song; nothing for a downloaded one.
    func prewarm(_ track: Track) {
        guard local == nil, !isRemote, !offline.has(track.id) else { return }
        let t = SocketClock.localNow()
        if let at = warmedAt[track.id], t - at < 60_000 { return }
        if warmedAt.count > 200 { warmedAt = warmedAt.filter { t - $0.value < 60_000 } }
        warmedAt[track.id] = t
        warm([track.id])
    }

    private func warm(_ ids: [String]) {
        let ids = ids.filter { !offline.has($0) }
        guard local == nil, !ids.isEmpty else { return }
        let api = api
        Task { _ = try? await api.call(Routes.warm, body: .init(ids: ids)) }
    }

    // MARK: - The session

    /// Takes a session if it is not older than the one in hand. `fresh`: the first one on a
    /// new connection, taken whatever its number (the server may have started over).
    func accept(_ s: Session, fresh: Bool = false) {
        if !fresh, let have = server, s.rev < have.rev { return }
        server = s
        link.noteServerTime(s.serverTime)
        // While the offline queue plays, the server's session waits (see `connected`).
        if local == nil { localOutput.follow(s, isOutput: s.device?.id == device.id, position: link.position(of: s)) }
        refresh()
    }

    /// Reads the session with a request: at sign-in, before the live connection is up.
    func load() async {
        guard let s = try? await api.call(Routes.session) else { return }
        accept(s)
    }

    /// The live connection is up (again).
    private func connected() {
        if local != nil { handBack() } else { localOutput.reportNow() }
    }

    /// Sends an intent. `guess` changes what is shown until the server answers. `steers`: the
    /// intent moves the playback, so the output holds its reports until it is answered.
    /// `here`: this phone may be asked to play, so the server has to see it first. `done`:
    /// this phone's own sound has already done what is asked; should the server not hear of
    /// it now, the output's next report tells it. `act`: that doing; it runs once the output
    /// holds its reports, so none of them can reach the server before the intent (after Next
    /// that would be one song too far).
    @discardableResult
    private func send(steers: Bool = false, here: Bool = false, done: Bool = false, act: ((LocalOutput) -> Void)? = nil,
                      guess: ((inout Session) -> Void)? = nil,
                      _ call: @escaping (APIClient) async throws -> Session, unreachable: (() -> Void)? = nil) -> Task<Void, Never> {
        if let guess {
            var s = shownSession ?? Self.empty
            let before = s
            guess(&s)
            if s != before {
                s.at = link.serverNow()
                optimistic = s
            }
        }
        inFlight += 1
        if steers { localOutput.beginIntent() }
        act?(localOutput)
        error = nil
        refresh()
        return Task { [weak self, api, link] in
            if here, link.connection != .connected { await link.waitUntilConnected() }
            let result = await Result<Session, Error>.async { try await call(api) }
            guard let self else { return }
            self.inFlight -= 1
            if self.inFlight == 0 { self.optimistic = nil }
            switch result {
            case .success(let s):
                self.accept(s)
            case .failure(let e):
                if case APIError.offline = e, let unreachable { unreachable() } else if !done { self.failed(e) }
                self.refresh()
            }
            if steers { self.localOutput.endIntent() }
        }
    }

    private func failed(_ e: Error) {
        if case APIError.offline = e { onNotice(L("You’re offline")) } else { error = e.localizedDescription }
    }

    /// From the output: over the live connection, or as a request when that is not open.
    private func report(_ state: SessionClientMessage.State) {
        if let local {
            if let s = local.report(state) { localOutput.follow(s, isOutput: true, position: Double(s.positionMs)) }
            refresh()
            return
        }
        if link.report(state) { return }
        pendingReport = state
        guard reporting == nil else { return }
        reporting = Task { [weak self] in
            while let self, let state = self.pendingReport {
                self.pendingReport = nil
                let body = ReportPlaybackBody(device: self.device, entryId: state.entryId, positionMs: state.positionMs,
                                              playing: state.playing, controlSeq: state.controlSeq)
                guard let s = try? await self.api.call(Routes.reportPlayback, body: body) else { break }
                self.accept(s)
            }
            self?.reporting = nil
        }
    }

    // MARK: - Offline

    /// Plays the downloaded songs of `tracks` from the phone's own queue.
    private func playOffline(_ tracks: [Track]?, startAt index: Int?, context: PlayContext?, shuffle: Bool?) {
        guard let tracks, !tracks.isEmpty else { onNotice(L("Offline: only downloaded songs play")); return }
        let picked: (tracks: [Track], index: Int)?
        if let index { picked = OfflineRules.playable(tracks, at: index, offline: true, has: offline.has) }
        else { picked = OfflineRules.playablePage(tracks, offline: true, has: offline.has).map { ($0, 0) } }
        guard let picked else { onNotice(L("Offline: only downloaded songs play")); return }
        enterOffline()
        guard let local else { return }
        took(local.play(picked.tracks, startAt: picked.index, context: context, shuffle: shuffle ?? (self.shuffle != .off)))
    }

    private func enterOffline() {
        guard local == nil else { return }
        optimistic = nil
        // What this phone was playing for the server stops; the offline queue starts clean.
        localOutput.reset()
        let recordPlay = offline.recordPlay
        local = OfflineSession(device: device, recordPlay: recordPlay)
    }

    /// The offline queue is dropped and the server's session shown again.
    private func leaveOffline() {
        guard let off = local else { return }
        off.close()
        local = nil
        localOutput.reset()
        if let server { localOutput.follow(server, isOutput: server.device?.id == device.id, position: link.position(of: server)) }
        refresh()
    }

    /// An intent answered by the offline queue: the output follows, the screen shows it.
    @discardableResult
    private func took(_ s: Session) -> Task<Void, Never> {
        localOutput.beginIntent()
        localOutput.follow(s, isOutput: true, position: Double(s.positionMs))
        localOutput.endIntent()
        refresh()
        return Task {}
    }

    /// The server is back while the offline queue is in use. Playing: the queue is handed to
    /// the server as a list of songs and the sound carries on without a break. Not playing:
    /// the offline queue has done its job and the server's session is shown again.
    private func handBack() {
        guard let off = local, !handingBack else { return }
        guard localOutput.wantPlaying, let loaded = localOutput.loaded, let all = off.handBack else { leaveOffline(); return }
        handingBack = true
        let repeatMode = off.queue.repeatMode
        let body = PlayBody(source: .tracks(.init(ids: all.trackIds, name: off.context?.name)), startTrackId: loaded.track.id,
                            startIndex: all.index, shuffle: false, deviceId: device.id)
        localOutput.beginIntent()
        Task { [weak self, api] in
            let result = await Result<Session, Error>.async { try await api.call(Routes.play, body: body) }
            guard let self else { return }
            self.handingBack = false
            guard case .success(let s) = result, self.local === off else { self.localOutput.endIntent(); return }
            off.close()
            self.local = nil
            // Same sound, now under the server's entry; the report that follows gives the
            // server the real position (it starts the song from 0 otherwise).
            self.localOutput.rebind(to: s)
            self.accept(s, fresh: true)
            self.localOutput.endIntent()
            self.localOutput.reportNow()
            if repeatMode != .off { self.setRepeat(repeatMode) }
        }
    }

    // MARK: - Showing

    /// Makes the published values from the session (or the guess, or the offline queue) and
    /// this phone's own sound.
    private func refresh() {
        var s = optimistic ?? local?.session ?? server
        driving = false
        if var cur = s, let loaded = localOutput.loaded, local != nil || localOutput.here {
            // This phone may be a song ahead of the session: it moved on by itself.
            if loaded.id != cur.current?.id, let i = cur.upNext.firstIndex(where: { $0.id == loaded.id }) {
                cur.current = loaded
                cur.upNext.removeFirst(i + 1)
                cur.index += i + 1
            }
            driving = loaded.id == cur.current?.id
            s = cur
        }
        shownSession = s
        let here = s?.device?.id == device.id
        set(\.currentEntry, s?.current)
        set(\.upNext, s?.upNext ?? [])
        set(\.isPlaying, driving ? localOutput.wantPlaying : (s?.current != nil && s?.playing == true))
        // Not driving yet but about to: the song is being fetched.
        set(\.isLoading, driving ? localOutput.buffering : (here && s?.current != nil && s?.playing == true))
        set(\.duration, (driving ? localOutput.streamDuration : nil) ?? s?.current?.track.duration ?? 0)
        set(\.repeatMode, s?.repeat ?? .off)
        set(\.shuffle, s?.shuffle ?? .off)
        set(\.context, s?.context)
        set(\.sleep, s?.sleep)
        set(\.output, s?.device)
        set(\.queueLength, s?.length ?? 0)
        set(\.queueIndex, s?.index ?? -1)
        set(\.isOffline, local != nil)
        set(\.deliveredProfile, driving ? localOutput.delivered : nil)
        if let f = localOutput.failure, error != f { error = f }
        set(\.position, positionNow())
        progressTick &+= 1
        // Sound started while the connection was closed for the background (play on the lock screen).
        if driving, localOutput.wantPlaying { link.wake() }
        updateTicker()
        updateLockScreen()
    }

    /// Observation notifies on every set; equal values are skipped so nothing re-renders for them.
    private func set<V: Equatable>(_ kp: ReferenceWritableKeyPath<Player, V>, _ v: V) {
        if self[keyPath: kp] != v { self[keyPath: kp] = v }
    }

    private func positionMsNow() -> Int { Int((positionNow() * 1000).rounded()) }

    private func updateTicker() {
        if isPlaying {
            guard ticker == nil else { return }
            let t = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
            RunLoop.main.add(t, forMode: .common)
            ticker = t
        } else {
            ticker?.invalidate(); ticker = nil
        }
    }

    private func tick() {
        let p = positionNow()
        if abs(p - position) > 0.01 { position = p }
        progressTick &+= 1
    }

    // MARK: - Lock screen and Control Centre

    /// Shown while this phone is the output (or would be: nothing else is playing). While it
    /// only remote-controls another device the lock screen is left to whatever plays there.
    func updateLockScreen() {
        guard let lockScreen else { return }
        guard !isRemote, let t = current else { lockScreen.update(nil); return }
        lockScreen.update(LockScreenInfo(
            id: t.id, title: t.title, artist: t.artistLine, album: t.album.title,
            duration: duration > 0 ? duration : t.duration, elapsed: positionNow(),
            rate: isPlaying && !isLoading ? 1 : 0, index: max(0, queueIndex), count: max(queueLength, 1),
            liked: likes?.isLiked(t.id) ?? false, art: api.artURL(t.art, size: 640)))
    }

    /// What the lock screen's buttons, headphone remotes and Control Centre do.
    func remoteCommandHandlers() -> NowPlayingCenter.Handlers {
        func act(_ f: @escaping (Player) -> Void) -> () -> Bool {
            { [weak self] in
                guard let self, self.current != nil else { return false }
                f(self)
                return true
            }
        }
        return .init(
            play: act { $0.resume() }, pause: act { $0.pause() }, toggle: act { $0.togglePlay() },
            next: act { $0.next() }, previous: act { $0.previous() },
            seek: { [weak self] s in
                guard let self, self.current != nil else { return false }
                self.seek(to: s)
                return true
            },
            like: { [weak self] want in
                guard let self, let id = self.current?.id, let likes = self.likes else { return false }
                Task { [weak self] in
                    try? await likes.set(id, liked: want)
                    self?.updateLockScreen()
                }
                return true
            })
    }

    // MARK: - Helpers

    /// The id of an entry that is only a guess (the server has not named it yet).
    static let pendingId = "pending"

    private static let empty = Session(rev: -1, playing: false, positionMs: 0, at: 0, serverTime: 0, controlSeq: -1, repeat: .off,
                                       shuffle: .off, context: nil, sleep: nil, device: nil, current: nil, upNext: [], length: 0, index: -1)

    /// What "Playing from" will say for a source, before the server answers with the name.
    static func context(of source: PlayBody.Source) -> PlayContext {
        switch source {
        case .album(let id): PlayContext(kind: .album, id: id, name: nil)
        case .playlist(let id): PlayContext(kind: .playlist, id: id, name: nil)
        case .artist(let id): PlayContext(kind: .artist, id: id, name: nil)
        case .liked: PlayContext(kind: .liked, id: nil, name: nil)
        case .library: PlayContext(kind: .library, id: nil, name: nil)
        case .radio(let r): PlayContext(kind: .radio, id: "\(r.seed.kind.rawValue):\(r.seed.id)", name: nil)
        case .tracks(let t): PlayContext(kind: .tracks, id: nil, name: t.name)
        }
    }
}

private extension Result where Failure == Error {
    /// `Result { try ... }` for an async call.
    static func `async`(_ body: () async throws -> Success) async -> Result {
        do { return .success(try await body()) } catch { return .failure(error) }
    }
}

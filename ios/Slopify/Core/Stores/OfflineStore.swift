import Foundation
import UIKit

/// Songs kept on this device for listening with no connection. Whole files under Application
/// Support, per server:
///
///     Offline/<server>/files/<trackId>.<ext>        shared by every account on that server
///     Offline/<server>/users/<userId>/index.json    one account's collections + offline plays
///
/// A song in two collections is stored once; removing a collection deletes only what no
/// collection of any account still holds. Signing out keeps everything (the library is per
/// account and stays); the next sign-in of that account sees it again.
///
/// Downloads run one collection after another. A collection's songs are all handed to the
/// transport when its turn comes, so the system goes on fetching them (2 at a time) with the
/// app in the background; the store takes each one in as it lands, 3 tries each.
@MainActor @Observable
final class OfflineStore {
    private(set) var index = OfflineIndex()
    /// The collection downloading now.
    private(set) var active: OfflineProgress?
    /// Downloaded track ids (kept apart so rows read a Set, not the index).
    private(set) var downloaded: Set<String> = []

    /// A collection finished (the completion toast).
    @ObservationIgnored var onFinished: ((OfflineProgress) -> Void)?
    /// Retry back-off base in seconds: 1.5, 3, 4.5.
    @ObservationIgnored var retryDelay: Double = 1.5
    @ObservationIgnored var parallel = 2
    /// Bytes free on the device, nil when unknown.
    @ObservationIgnored var freeSpace: () -> Int64? = {
        let url = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return (try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
    }
    /// The app is offline (`Connectivity.offline`). The composition root sets both of these.
    @ObservationIgnored var isOffline: () -> Bool = { false }
    /// A download could not reach the server (Connectivity confirms and flips the app offline).
    @ObservationIgnored var noteUnreachable: () -> Void = {}

    @ObservationIgnored let root: URL
    @ObservationIgnored private let makeTransport: () -> OfflineTransport
    @ObservationIgnored private var _transport: OfflineTransport?
    private var transport: OfflineTransport {
        if let t = _transport { return t }
        let t = makeTransport(); _transport = t; return t
    }
    @ObservationIgnored private(set) var api: APIClient?
    @ObservationIgnored private var prefs: () -> [String: JSONValue] = { [:] }
    @ObservationIgnored private var tablet = false
    @ObservationIgnored private(set) var scope: (server: String, user: String)?

    @ObservationIgnored private var jobs: [String] = []
    @ObservationIgnored private var pump: Task<Void, Never>?
    @ObservationIgnored private var pumpToken: UUID?
    @ObservationIgnored private var flushing = false
    @ObservationIgnored private var comparing = false
    @ObservationIgnored private let writes = DispatchQueue(label: "slopify.offline.index")
    /// File names the other accounts on this server hold. They cannot change while this
    /// account is signed in, so they are read once per sign-in, off the main thread; nil until
    /// then, and deletions wait in `pendingDeletes`.
    @ObservationIgnored private var heldByOthers: Set<String>?
    @ObservationIgnored private var pendingDeletes: Set<String> = []
    @ObservationIgnored private var othersLoad: Task<Void, Never>?

    nonisolated static var defaultRoot: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Offline", isDirectory: true)
    }

    /// The app passes its one `OfflineBackgroundTransport`; tests a stubbed one.
    init(root: URL = OfflineStore.defaultRoot, transport: @escaping () -> OfflineTransport) {
        self.root = root
        self.makeTransport = transport
    }

    // MARK: Account

    /// Signed in: this account's library on this server. The same account again is a no-op.
    func attach(api: APIClient, server: String, userId: String, prefs: @escaping () -> [String: JSONValue], tablet: Bool? = nil) {
        self.api = api; self.prefs = prefs; self.tablet = tablet ?? (UIDevice.current.userInterfaceIdiom == .pad)
        let key = (Self.safe(server), Self.safe(userId))
        if let s = scope, s.server == key.0, s.user == key.1 { return }
        stopJobs()
        scope = key
        index = load()
        refreshDownloaded()
        loadOthers()
    }

    /// Signed out: downloads stop, nothing of this account stays in memory; files stay.
    func detach() {
        stopJobs()
        writes.sync {}   // the same account may sign in again at once and read the index
        scope = nil; api = nil
        index = OfflineIndex()
        othersLoad?.cancel(); othersLoad = nil
        heldByOthers = nil; pendingDeletes = []
        refreshDownloaded()
    }

    // MARK: Queries

    /// Something is queued or downloading.
    var working: Bool { pump != nil || !jobs.isEmpty }

    func has(_ trackId: String) -> Bool { downloaded.contains(trackId) }
    func summary(_ id: String) -> OfflineSummary? { index.summary(id) }
    func busy(_ id: String) -> OfflineProgress? { active?.id == id ? active : nil }
    func search(_ q: String) -> [Track] { index.search(q) }
    func downloadedTracks(of id: String) -> [Track] { index.downloadedTracks(of: id) }
    /// Collections holding at least one downloaded song (Your Library offline).
    var heldCollections: Set<String> { Set(index.collections.filter { (index.summary($0.id)?.have ?? 0) > 0 }.map(\.id)) }

    func glyph(_ id: String, pageTotal: Int) -> DownloadGlyph.State {
        OfflineRules.glyph(held: summary(id), busy: busy(id), pageTotal: pageTotal)
    }

    /// The downloaded file for the player (online or not, a downloaded song never streams).
    func localFile(_ trackId: String) -> URL? {
        guard let name = index.tracks[trackId]?.file, let dir = filesDir else { return nil }
        let u = dir.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: u.path) ? u : nil
    }

    func playable(_ tracks: [Track], at index: Int) -> (tracks: [Track], index: Int)? {
        OfflineRules.playable(tracks, at: index, offline: isOffline(), has: has)
    }

    /// A page's play button: offline, its downloaded songs; nil when there is nothing to play.
    func playablePage(_ tracks: [Track]) -> [Track]? {
        OfflineRules.playablePage(tracks, offline: isOffline(), has: has)
    }

    /// A row is greyed out: offline and not downloaded.
    func unavailable(_ trackId: String) -> Bool { isOffline() && !has(trackId) }

    func estimateBytes(_ tracks: [Track]) -> Double {
        OfflineRules.estimateBytes(tracks, lossless: OfflineRules.savesLossless(prefs: prefs(), tablet: tablet))
    }

    // MARK: Save / remove

    enum Saved: Equatable { case later, now }

    enum Failure: LocalizedError, Equatable {
        case noRoom(need: Double, free: Double)
        case signedOut
        var errorDescription: String? {
            switch self {
            case let .noRoom(need, free):
                L("Not enough room: needs about {need} GB, {free} GB free", ["need": String(format: "%.1f", need / 1e9), "free": String(format: "%.1f", free / 1e9)])
            case .signedOut: L("Not signed in")
            }
        }
    }

    /// Remember the collection, then download what is missing (offline: only remembered;
    /// `resume` downloads it once the server answers).
    @discardableResult
    func save(id: String, name: String, kind: OfflineKind, tracks: [Track]) throws -> Saved {
        guard scope != nil else { throw Failure.signedOut }
        let need = estimateBytes(tracks)
        if let free = freeSpace(), Double(free) < need { throw Failure.noRoom(need: need, free: Double(free)) }
        var seen = Set<String>()
        let songs = tracks.filter { !$0.id.isEmpty && seen.insert($0.id).inserted }.map { planned($0, kind: kind, version: nil) }
        // No version: the next comparison with the server looks at it again.
        let col = OfflineCollection(id: id, name: name, kind: kind, trackIds: [], added: .now)
        took(col, songs: songs)
        if isOffline() { return .later }
        enqueue(id)
        return .now
    }

    private func planned(_ t: Track, kind: OfflineKind, version: String?) -> OfflineTrack {
        let plan = OfflineRules.plan(t, kind: kind, prefs: prefs(), tablet: tablet)
        return OfflineTrack(track: t, q: plan.q, norm: plan.norm, version: version)
    }

    private func took(_ col: OfflineCollection, songs: [OfflineTrack]) {
        let r = index.upsert(col, songs: songs)
        cancelDropped()
        deleteUnheld(r.replaced)
        persist()
        refreshDownloaded()
    }

    /// The collection goes, and the songs nothing else holds.
    func remove(_ id: String) {
        jobs.removeAll { $0 == id }
        let files = index.remove(id)
        cancelDropped()
        persist()
        deleteUnheld(files)
        refreshDownloaded()
    }

    /// Once the server answers (app start, back online): finish downloads cut short. Files that
    /// a background download placed while the app was gone are taken over first. Then the
    /// albums and playlists are compared with the server's listing, and what changed there
    /// downloads again.
    func resume() {
        guard scope != nil, !isOffline() else { return }
        adoptPlaced()
        for c in index.collections where c.trackIds.contains(where: { index.tracks[$0]?.file == nil }) { enqueue(c.id) }
        Task { await compareWithServer() }
    }

    /// Back online: resume and send the plays made offline.
    func wentOnline() {
        resume()
        Task { await flushPlays() }
    }

    /// Asks the server what each saved album and playlist holds now (`GET /offline/{kind}/{id}`).
    /// A song whose version changed downloads again; a song no longer listed is deleted from
    /// the device; a new one is added. A collection the server no longer has is left as it is.
    /// Liked Songs has no such listing: its page saves it again.
    func compareWithServer() async {
        guard !comparing, let api, let scope else { return }
        comparing = true
        defer { comparing = false }
        for c in index.collections {
            guard let kind = c.kind.serverKind else { continue }
            guard let listing = try? await api.call(Routes.offlineCollection, params: .init(kind: kind, id: c.id)) else { continue }
            // Signed out or removed while asking.
            guard self.scope?.server == scope.server, self.scope?.user == scope.user, let now = index.collection(c.id) else { return }
            if now.version == listing.version && now.name == listing.name { continue }
            var col = now
            col.name = listing.name
            col.version = listing.version
            took(col, songs: listing.items.map { item in
                // A song already here keeps the quality it was saved at: only a change on the
                // server downloads it again, not a change of the quality setting since.
                guard let was = index.tracks[item.track.id] else { return planned(item.track, kind: c.kind, version: item.version) }
                return OfflineTrack(track: item.track, q: was.q, norm: was.norm, version: item.version)
            })
            if index.collection(c.id)?.trackIds.contains(where: { index.tracks[$0]?.file == nil }) == true { enqueue(c.id) }
        }
    }

    // MARK: Offline plays

    func recordPlay(_ trackId: String, at: Double, listenedMs: Int? = nil) {
        guard scope != nil else { return }
        index.plays.append(OfflinePlay(id: trackId, at: at, listenedMs: listenedMs))
        persist()
    }

    /// Hands the plays in, oldest first, a hundred at a time. Each is answered by itself:
    /// recorded, already known, or refused for good (the song is gone); all three are done
    /// with. A batch that does not get through stays for next time.
    func flushPlays() async {
        guard !flushing, let api, !index.plays.isEmpty else { return }
        flushing = true
        defer { flushing = false }
        while true {
            let batch = Array(index.plays.sorted { $0.at < $1.at }.prefix(100))
            guard !batch.isEmpty else { return }
            let reports = batch.map { PlayReport(trackId: $0.id, id: $0.key, listenedMs: $0.listenedMs, at: $0.at, client: "offline") }
            guard (try? await api.call(Routes.recordPlays, body: .init(plays: reports))) != nil else { return }
            let sent = Set(batch.map(\.key))
            index.plays.removeAll { sent.contains($0.key) }
            persist()
        }
    }

    // MARK: Downloading

    private func enqueue(_ id: String) {
        guard active?.id != id, !jobs.contains(id) else { return }
        jobs.append(id)
        if pump == nil {
            let token = UUID()
            pumpToken = token
            pump = Task { [weak self] in
                while let self, !Task.isCancelled, self.pumpToken == token, !self.jobs.isEmpty {
                    let next = self.jobs.removeFirst()
                    await self.run(next)
                }
                if self?.pumpToken == token { self?.pump = nil }
            }
        }
    }

    /// One collection's run, shared by its parallel workers.
    @MainActor private final class Run {
        var todo: [String]
        var p: OfflineProgress
        var paused = false
        init(todo: [String], p: OfflineProgress) { self.todo = todo; self.p = p }
    }

    private func run(_ id: String) async {
        guard let col = index.collection(id) else { return }
        let todo = col.trackIds.filter { index.tracks[$0]?.file == nil }
        let total = col.trackIds.count
        let r = Run(todo: todo, p: OfflineProgress(id: id, name: col.name, done: total - todo.count, total: total, failed: 0))
        active = r.p
        // All of them go to the transport now, so they keep coming with the app in the background.
        var ahead: [OfflineRequest] = []
        for tid in todo {
            guard let request = try? await request(for: tid) else { break }
            ahead.append(request)
        }
        if !Task.isCancelled, index.collection(id) != nil { await transport.enqueue(ahead) }
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<max(1, parallel) {
                group.addTask { @MainActor [weak self] in
                    while let self, !Task.isCancelled, !r.paused, !r.todo.isEmpty {
                        let tid = r.todo.removeFirst()
                        guard self.index.collection(id) != nil else { return }   // removed meanwhile
                        if self.index.tracks[tid]?.file != nil { r.p.done += 1; self.publish(r.p); continue }
                        switch await self.download(tid) {
                        case .ok: r.p.done += 1
                        case .failed: r.p.failed += 1
                        case .paused: r.paused = true; return
                        }
                        self.publish(r.p)
                    }
                }
            }
        }
        if active?.id == id { active = nil }
        // Cut off by the network or sign-out: no toast, resume picks it up.
        guard !r.paused, !Task.isCancelled, index.collection(id) != nil else { return }
        onFinished?(r.p)
    }

    private func publish(_ p: OfflineProgress) { if active?.id == p.id { active = p } }

    private enum Outcome { case ok, failed, paused }

    /// Where a song comes from and where it goes. The address carries a ticket, never the token.
    private func request(for tid: String) async throws -> OfflineRequest? {
        guard let t = index.tracks[tid], let api, let dir = filesDir else { return nil }
        let url: URL
        if t.q == OfflineRules.originalQuality {
            url = try await api.downloadURL(trackId: tid)
        } else {
            url = try await api.wholeFileURL(trackId: tid, variant: StreamProfile(rawValue: t.q), norm: t.norm.map(Normalize.init(rawValue:)))
        }
        return OfflineRequest(url: url, base: dir.appendingPathComponent(Self.safe(tid)))
    }

    private func download(_ tid: String) async -> Outcome {
        for attempt in 0..<3 {
            if Task.isCancelled { return .paused }
            do {
                guard let request = try await request(for: tid) else { return .failed }
                let got = try await transport.fetch(request.url, to: request.base)
                guard index.tracks[tid] != nil else {
                    // Its collection went while it downloaded.
                    deleteUnheld([got.file.lastPathComponent]); return .failed
                }
                index.tracks[tid]?.file = got.file.lastPathComponent
                index.tracks[tid]?.bytes = got.bytes
                persist()
                refreshDownloaded()
                return .ok
            } catch {
                if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled { return .paused }
                if Self.unreachable(error) { noteUnreachable(); return .paused }
                if attempt < 2 { try? await Task.sleep(for: .seconds(retryDelay * Double(attempt + 1))) }
            }
        }
        return .failed
    }

    private static func unreachable(_ e: Error) -> Bool {
        if case APIError.offline = e { return true }   // the ticket could not be fetched
        guard let u = e as? URLError else { return false }
        return [.notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost].contains(u.code)
    }

    private func stopJobs() {
        jobs = []
        pump?.cancel(); pump = nil; pumpToken = nil
        _transport?.cancelAll()
        active = nil
    }

    /// Stops the downloads of songs the index no longer wants (their collection was removed
    /// or no longer lists them), so the system does not go on fetching them.
    private func cancelDropped() {
        guard let dir = filesDir, let transport = _transport else { return }
        let wanted = Set(index.tracks.keys.map { dir.appendingPathComponent(Self.safe($0)).path })
        transport.cancel(except: wanted, under: dir)
    }

    /// Songs whose file a background download put in place while the app was not running.
    private func adoptPlaced() {
        guard let dir = filesDir else { return }
        var changed = false
        for (id, t) in index.tracks where t.file == nil {
            guard let f = OfflineFileNaming.existing(base: dir.appendingPathComponent(Self.safe(id))).first else { continue }
            index.tracks[id]?.file = f.lastPathComponent
            index.tracks[id]?.bytes = (try? FileManager.default.attributesOfItem(atPath: f.path)[.size] as? NSNumber)?.int64Value ?? 0
            changed = true
        }
        if changed { persist(); refreshDownloaded() }
    }

    // MARK: Files

    private var serverDir: URL? { scope.map { root.appendingPathComponent($0.server, isDirectory: true) } }
    private var filesDir: URL? { serverDir?.appendingPathComponent("files", isDirectory: true) }
    private var indexURL: URL? {
        guard let scope, let serverDir else { return nil }
        return serverDir.appendingPathComponent("users", isDirectory: true).appendingPathComponent(scope.user, isDirectory: true).appendingPathComponent("index.json")
    }

    private func load() -> OfflineIndex {
        guard let u = indexURL, let data = try? Data(contentsOf: u) else { return OfflineIndex() }
        return (try? JSONDecoder().decode(OfflineIndex.self, from: data)) ?? OfflineIndex()
    }

    /// Written in order on a serial queue, atomically.
    private func persist() {
        guard let u = indexURL, let data = try? JSONEncoder().encode(index) else { return }
        writes.async {
            try? FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: u, options: .atomic)
            var v = URLResourceValues(); v.isExcludedFromBackup = true
            var dir = u.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            try? dir.setResourceValues(v)
        }
    }

    /// Waits for pending index writes and file deletions (tests).
    func flushWrites() async {
        await othersLoad?.value
        writes.sync {}
    }

    /// Reads what the other accounts on this server hold, off the main thread, then deletes
    /// what was waiting for that answer, and the files no account's index knows (left by an
    /// index this version cannot read, or by a download whose collection went meanwhile).
    private func loadOthers() {
        guard let scope, let users = serverDir?.appendingPathComponent("users", isDirectory: true), let files = filesDir else { return }
        heldByOthers = nil
        othersLoad?.cancel()
        let me = scope.user
        othersLoad = Task { [weak self] in
            let (held, onDisk) = await Task.detached(priority: .utility) {
                (Self.filesHeld(in: users, except: me), (try? FileManager.default.contentsOfDirectory(atPath: files.path)) ?? [])
            }.value
            guard let self, !Task.isCancelled, self.scope?.server == scope.server, self.scope?.user == scope.user else { return }
            self.heldByOthers = held
            // A song still to download may already have its file (placed in the background).
            let coming = Set(self.index.tracks.keys.map(Self.safe))
            let orphans = onDisk.filter { !coming.contains(($0 as NSString).deletingPathExtension) }
            let waiting = self.pendingDeletes
            self.pendingDeletes = []
            self.deleteUnheld(Array(waiting) + orphans)
        }
    }

    nonisolated private static func filesHeld(in users: URL, except me: String) -> Set<String> {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: users.path)) ?? []
        var held = Set<String>()
        for n in names where n != me {
            let u = users.appendingPathComponent(n).appendingPathComponent("index.json")
            guard let d = try? Data(contentsOf: u), let other = try? JSONDecoder().decode(OfflineIndex.self, from: d) else { continue }
            held.formUnion(other.files)
        }
        return held
    }

    /// Deletes these files unless a collection of this or any other account still holds them.
    private func deleteUnheld(_ names: [String]) {
        guard !names.isEmpty, let dir = filesDir else { return }
        guard let heldByOthers else { pendingDeletes.formUnion(names); return }
        let held = index.files.union(heldByOthers)
        for n in Set(names) where !held.contains(n) { try? FileManager.default.removeItem(at: dir.appendingPathComponent(n)) }
    }

    private func refreshDownloaded() {
        let now = index.downloadedIds
        if now != downloaded { downloaded = now }
    }

    /// A folder name from free text (server address, ids).
    static func safe(_ s: String) -> String {
        let ok = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        let out = String(s.unicodeScalars.map { ok.contains($0) ? Character($0) : "_" })
        return out.isEmpty ? "_" : out
    }

    /// The server part of the folder: the main address without scheme (home and main of one
    /// server share it).
    static func serverKey(_ main: String) -> String {
        guard let u = URL(string: main), let host = u.host else { return main }
        let port = u.port.map { ":\($0)" } ?? ""
        let path = u.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return host.lowercased() + port + (path.isEmpty ? "" : "/" + path)
    }
}

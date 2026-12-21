import Foundation

/// A finished song download: where the file landed and its size.
struct OfflineFetched: Sendable, Equatable {
    var file: URL
    var bytes: Int64
}

/// One song to fetch: from `url` to `base` + the extension the server names.
struct OfflineRequest: Sendable, Equatable {
    var url: URL
    var base: URL
}

enum OfflineFetchError: Error, Equatable {
    case http(Int)
    case noFile
}

/// Fetches one file to `base` + the extension the server names (`.flac`, `.m4a`...). The
/// store does not care how; the app uses a background URLSession, tests a stubbed one.
protocol OfflineTransport: AnyObject {
    /// Starts these ahead of anyone waiting for them, where the transport can go on without
    /// the app (the background session). `fetch` then waits for the one already under way.
    @MainActor func enqueue(_ requests: [OfflineRequest]) async
    @MainActor func fetch(_ url: URL, to base: URL) async throws -> OfflineFetched
    /// Stops every download under `dir` whose destination is not in `bases` (paths).
    @MainActor func cancel(except bases: Set<String>, under dir: URL)
    @MainActor func cancelAll()
}

enum OfflineFileNaming {
    /// `<base>.<ext>`, the extension from the response's file name (Content-Disposition), else
    /// its MIME type; AAC whole files are `.m4a`. AVPlayer picks the decoder by extension.
    static func finalURL(base: URL, response: URLResponse?) -> URL {
        // Only a named file says its type; otherwise URLResponse makes a name up from the path.
        let named = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") != nil
        var ext = named ? (response?.suggestedFilename as NSString?)?.pathExtension.lowercased() ?? "" : ""
        if ext.isEmpty || ext.count > 5 {
            switch response?.mimeType?.lowercased() ?? "" {
            case "audio/flac", "audio/x-flac": ext = "flac"
            case "audio/mpeg", "audio/mp3": ext = "mp3"
            case "audio/wav", "audio/x-wav", "audio/wave": ext = "wav"
            case "audio/aiff", "audio/x-aiff": ext = "aiff"
            case "audio/aac", "audio/aacp": ext = "aac"
            default: ext = "m4a"
            }
        }
        return base.appendingPathExtension(ext)
    }

    /// Moves a finished temp file into place (replacing an older copy under any extension).
    static func place(_ tmp: URL, base: URL, response: URLResponse?) throws -> OfflineFetched {
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            try? FileManager.default.removeItem(at: tmp)
            throw OfflineFetchError.http(http.statusCode)
        }
        let dest = finalURL(base: base, response: response)
        let fm = FileManager.default
        try fm.createDirectory(at: base.deletingLastPathComponent(), withIntermediateDirectories: true)
        removeAll(base: base)
        try fm.moveItem(at: tmp, to: dest)
        let size = (try? fm.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value ?? 0
        return OfflineFetched(file: dest, bytes: size)
    }

    /// Every file named `<base>.*`.
    static func existing(base: URL) -> [URL] {
        let dir = base.deletingLastPathComponent(), stem = base.lastPathComponent
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.filter { ($0 as NSString).deletingPathExtension == stem }.map { dir.appendingPathComponent($0) }
    }

    static func removeAll(base: URL) {
        for u in existing(base: base) { try? FileManager.default.removeItem(at: u) }
    }
}

/// Background URLSession downloads. Everything a collection needs is handed over at once
/// (`enqueue`), so the system goes on with the app suspended or gone, two songs at a time.
/// A download that finishes with nobody waiting leaves its file in place: `fetch` finds the
/// answer when it asks later in the same run, and after a relaunch the store adopts the file.
///
/// The system wakes the app when the session has news; the app's scene answers with
/// `.backgroundTask(.urlSession(OfflineBackgroundTransport.sessionIdentifier)) { await transport.handleBackgroundEvents() }`.
///
/// One per process: two sessions with the same identifier are not allowed. The composition
/// root owns it.
final class OfflineBackgroundTransport: NSObject, OfflineTransport, URLSessionDownloadDelegate, @unchecked Sendable {
    static let sessionIdentifier = (Bundle.main.bundleIdentifier ?? "slopify") + ".offline"

    private let lock = NSLock()
    /// destination base path -> the fetch waiting for it.
    private var waiting: [String: CheckedContinuation<OfflineFetched, Error>] = [:]
    /// task id -> the placed file (between didFinishDownloading and didComplete).
    private var placed: [Int: Result<OfflineFetched, Error>] = [:]
    /// destination base path -> how a download ended that nobody was waiting for.
    private var finished: [String: Result<OfflineFetched, Error>] = [:]
    /// Waiting for the system to say it has delivered everything (`handleBackgroundEvents`).
    private var eventWaiters: [CheckedContinuation<Void, Never>] = []
    private var _session: URLSession?

    private var session: URLSession {
        lock.lock(); defer { lock.unlock() }
        if let s = _session { return s }
        let cfg = URLSessionConfiguration.background(withIdentifier: Self.sessionIdentifier)
        cfg.sessionSendsLaunchEvents = true
        cfg.isDiscretionary = false
        cfg.httpMaximumConnectionsPerHost = 2
        let s = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        _session = s
        return s
    }

    private static func live(_ t: URLSessionTask) -> Bool { t.state == .running || t.state == .suspended }

    @MainActor func enqueue(_ requests: [OfflineRequest]) async {
        let session = session
        let under = Set(await session.allTasks.filter(Self.live).compactMap(\.taskDescription))
        lock.lock()
        // A new run asks again for what failed with nobody waiting.
        for r in requests { finished[r.base.path] = nil }
        lock.unlock()
        for r in requests where !under.contains(r.base.path) {
            let t = session.downloadTask(with: r.url)
            t.taskDescription = r.base.path
            t.resume()
        }
    }

    @MainActor func fetch(_ url: URL, to base: URL) async throws -> OfflineFetched {
        let key = base.path
        let session = session
        let under = await session.allTasks.contains { $0.taskDescription == key && Self.live($0) }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<OfflineFetched, Error>) in
                lock.lock()
                // It ended between `enqueue` and now (or just after the look above).
                if let done = finished.removeValue(forKey: key) { lock.unlock(); c.resume(with: done); return }
                waiting[key]?.resume(throwing: CancellationError())
                waiting[key] = c
                lock.unlock()
                if !under {
                    let t = session.downloadTask(with: url)
                    t.taskDescription = key
                    t.resume()
                }
            }
        } onCancel: { [weak self] in
            self?.cancel { $0 == key }
        }
    }

    @MainActor func cancel(except bases: Set<String>, under dir: URL) {
        let prefix = dir.path + "/"
        cancel { $0.hasPrefix(prefix) && !bases.contains($0) }
    }

    @MainActor func cancelAll() {
        lock.lock(); finished = [:]; lock.unlock()
        cancel { _ in true }
    }

    private func cancel(_ which: @escaping @Sendable (String) -> Bool) {
        session.getAllTasks { tasks in
            for t in tasks { if let key = t.taskDescription, which(key) { t.cancel() } }
        }
    }

    /// The system woke the app for this session: take the news in, and come back once it
    /// has all been delivered. The delegate calls below have by then put every finished file
    /// in place.
    func handleBackgroundEvents() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            lock.lock(); eventWaiters.append(c); lock.unlock()
            _ = session   // makes the session, if this is a fresh launch, so the events arrive
        }
    }

    // MARK: URLSessionDownloadDelegate

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The temp file is gone once this returns: move it now.
        guard let key = downloadTask.taskDescription else { return }
        let base = URL(fileURLWithPath: key)
        let r = Result { try OfflineFileNaming.place(location, base: base, response: downloadTask.response) }
        lock.lock(); placed[downloadTask.taskIdentifier] = r; lock.unlock()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let key = task.taskDescription else { return }
        let cancelled = (error as? URLError)?.code == .cancelled
        lock.lock()
        let r = placed.removeValue(forKey: task.taskIdentifier)
        let result: Result<OfflineFetched, Error> = error.map { .failure($0) } ?? r ?? .failure(OfflineFetchError.noFile)
        let c = waiting.removeValue(forKey: key)
        // Nobody waiting: kept for the `fetch` that asks later. (A file that landed is in
        // place either way, and the store adopts it when it resumes.)
        if c == nil, !cancelled { finished[key] = result }
        lock.unlock()
        c?.resume(with: result)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        lock.lock()
        let waiters = eventWaiters
        eventWaiters = []
        lock.unlock()
        for w in waiters { w.resume() }
    }
}

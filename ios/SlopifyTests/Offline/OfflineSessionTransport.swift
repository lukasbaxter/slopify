import Foundation
@testable import Slopify

/// Plain URLSession downloads for the store's tests: nothing runs ahead or in the background.
final class OfflineSessionTransport: OfflineTransport {
    private let session: URLSession
    private var tasks: [String: Task<OfflineFetched, Error>] = [:]
    private(set) var enqueued: [OfflineRequest] = []

    init(session: URLSession) { self.session = session }

    @MainActor func enqueue(_ requests: [OfflineRequest]) async { enqueued += requests }

    @MainActor func fetch(_ url: URL, to base: URL) async throws -> OfflineFetched {
        let session = session
        let task = Task.detached { () throws -> OfflineFetched in
            let (tmp, resp) = try await session.download(for: URLRequest(url: url))
            return try OfflineFileNaming.place(tmp, base: base, response: resp)
        }
        tasks[base.path] = task
        defer { if tasks[base.path] == task { tasks[base.path] = nil } }
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    @MainActor func cancel(except bases: Set<String>, under dir: URL) {
        for (key, task) in tasks where key.hasPrefix(dir.path + "/") && !bases.contains(key) { task.cancel() }
    }

    @MainActor func cancelAll() { tasks.values.forEach { $0.cancel() } }
}

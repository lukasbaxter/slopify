import Foundation

/// State of the Search tab: the query with its 60 ms debounce, the type chip, focus mode, the
/// result page and the error banner. The network sits behind `Backend` so tests can drive it.
@MainActor @Observable
final class SearchModel {
    struct Backend {
        var search: @MainActor (String) async throws -> SearchResponse
        /// The listener's playlists as the app already holds them: matched by name here.
        var playlists: @MainActor () -> [PlaylistSummary] = { [] }
        /// The app is offline: search the downloaded songs instead (`searchOffline`).
        var offline: @MainActor () -> Bool = { false }
        var searchOffline: @MainActor (String) -> [Track] = { _ in [] }

        /// Before the view has the signed-in client: every call is a no-op failure.
        static let idle = Backend(search: { _ in throw CancellationError() })

        /// Ten of each kind, like the web.
        static func live(_ api: APIClient, playlists: Playlists, connectivity: Connectivity, offline store: OfflineStore) -> Backend {
            Backend(
                search: { try await api.call(Routes.search, query: .init(q: $0, limit: 10)) },
                playlists: { playlists.list },
                offline: { connectivity.offline },
                searchOffline: { store.search($0) })
        }
    }

    private(set) var query = ""
    /// The field was tapped; only Cancel or leaving the tab clears it (blur does not: taps on
    /// the recents would be lost).
    var focused = false
    private(set) var type: SearchType = .all
    private(set) var page: SearchPage?
    private(set) var error: String?

    var backend: Backend
    var searchDelay: Duration = .milliseconds(60)

    @ObservationIgnored private var searchTask: Task<Void, Never>?

    init(backend: Backend) { self.backend = backend }

    var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    var focusMode: Bool { focused || !trimmed.isEmpty }
    /// Chips show once a result object exists.
    var showsChips: Bool { page != nil }
    /// The flat phone list; nil before the first result.
    var rows: [SearchItem]? { page.map { SearchLogic.phoneRows($0, type: type) } }

    // MARK: input

    func setQuery(_ q: String) {
        guard q != query else { return }
        let before = trimmed
        query = q
        // Spaces around the words change nothing: the answer on screen is still the one.
        if trimmed != before { runSearch() }
    }

    func setType(_ t: SearchType) { type = t }

    /// Cancel: clear the query and leave focus mode.
    func cancel() {
        focused = false
        setQuery("")
    }

    /// Leaving the tab ends focus mode (the query stays).
    func leftTab() { focused = false; error = nil }

    func clearError() { error = nil }

    // MARK: search

    /// The last answer stays up while the next one is on its way; an older query's answer never
    /// replaces a newer one.
    private func runSearch() {
        searchTask?.cancel()
        let q = trimmed
        guard !q.isEmpty else { page = nil; return }
        let backend = backend, delay = searchDelay
        searchTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            if backend.offline() { self?.showOffline(q); return }
            do {
                let r = try await backend.search(q)
                guard !Task.isCancelled, let self, self.trimmed == q else { return }
                self.page = SearchPage(query: q, results: r, playlists: backend.playlists())
                self.error = nil
            } catch {
                guard !Task.isCancelled, let self, self.trimmed == q else { return }
                if (error as? APIError) == .offline { self.showOffline(q); return }
                guard Self.reportable(error) else { return }
                self.error = error.localizedDescription
            }
        }
    }

    /// Songs only, from what is downloaded.
    private func showOffline(_ q: String) {
        guard trimmed == q else { return }
        page = SearchPage(query: q, results: SearchResponse(tracks: backend.searchOffline(q), albums: [], artists: []), playlists: [])
        error = nil
    }

    /// Aborts and the offline state never show the banner.
    static func reportable(_ e: Error) -> Bool {
        if e is CancellationError { return false }
        if (e as? URLError)?.code == .cancelled { return false }
        if (e as? APIError) == .offline { return false }
        return true
    }
}

import Foundation
import UIKit

/// Your Library for every screen that shows it: the server's one document (playlists, saved
/// albums, followed artists, in the listener's order and folders), the Liked Songs rows and
/// the playlist pages last seen. Painted from a local copy first, then read from the server,
/// and read again whenever any device of the account changes it.
///
/// A change made here is optimistic: shown at once, sent, then the server's document is read
/// again; when the server says no, what was there before comes back with a toast.
/// AppModel owns it; the list of playlists that menus offer stays in `Playlists`.
@MainActor @Observable
final class LibraryStore {
    /// The library as the server keeps it (unpinned order), folders holding their things.
    private(set) var items: [LibraryEntry] = []
    /// True until the first read of this run finished (or failed).
    private(set) var loading = true
    /// Liked Songs rows and when each was liked.
    private(set) var likedRows: [String: Track] = [:]
    private(set) var likedAt: [String: Timestamp] = [:]
    private(set) var likedLoaded = false
    /// Playlist pages last seen, for an instant repaint.
    private(set) var details: [String: Playlist] = [:]
    /// Goes up when playlists changed on another device: an open playlist page reloads.
    private(set) var remoteChanges = 0
    /// "Edit details" from Your Library: the playlist page opens its dialog once shown.
    var pendingEditDetails: String?

    @ObservationIgnored private weak var api: APIClient?
    @ObservationIgnored private weak var playlists: Playlists?
    @ObservationIgnored private weak var likes: Likes?
    @ObservationIgnored private var userId: String?
    /// A change made here is newer than any answer asked for before it.
    @ObservationIgnored private var changes = 0
    @ObservationIgnored private var sending = 0
    @ObservationIgnored private var reading = false
    @ObservationIgnored private var readAgain = false
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private let directory: URL

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]) {
        self.directory = directory
    }

    /// Wired once by the root. Likes and playlists changed on this device (a heart on an album
    /// page, "New playlist" in a menu) are followed, so the list is right without a socket echo.
    func attach(_ api: APIClient, playlists: Playlists, likes: Likes) {
        self.api = api; self.playlists = playlists; self.likes = likes
        follow()
    }

    /// Signed in: this account's library, starting from the copy kept on the device.
    func use(userId: String) {
        guard userId != self.userId else { return }
        clear()
        self.userId = userId
        restore(userId)
    }

    /// Signed out: the next account must not see this one's library (its kept copy stays).
    func reset() { clear(); userId = nil }

    private func clear() {
        changes += 1
        saveTask?.cancel()
        items = []; loading = true
        likedRows = [:]; likedAt = [:]; likedLoaded = false; details = [:]
        pendingEditDetails = nil
    }

    private func follow() {
        withObservationTracking {
            _ = likes?.albums; _ = likes?.artists; _ = playlists?.list
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.follow()
                if self.userId != nil { await self.refresh() }
            }
        }
    }

    // MARK: - Loading

    /// Reads the library again. Skipped while a change of ours is on its way (it would undo
    /// what is shown); the change reads again itself when it is through.
    func refresh() async {
        guard let api, userId != nil else { return }
        // One read at a time; a call that came meanwhile has it read once more.
        if reading { readAgain = true; return }
        reading = true
        defer { reading = false }
        repeat {
            readAgain = false
            let at = changes, user = userId
            let got = try? await api.call(Routes.yourLibrary)
            guard user == userId else { return }
            if let got, sending == 0, at == changes { set(LibraryEntry.list(got.items)) }
            loading = false
        } while readAgain
    }

    /// Something of the account's playlists changed on another device.
    func playlistsChangedElsewhere() async {
        remoteChanges += 1
        details = [:]
        await refresh()
    }

    private func set(_ next: [LibraryEntry]) {
        if next != items { items = next }
        persist()
    }

    /// Shows `next` now, then `send` makes the change on the server. Answers whether it went.
    @discardableResult
    func commit(_ next: [LibraryEntry], failed: String = "Could not save Your Library: {error}",
                _ send: @escaping () async throws -> Void) -> Task<Bool, Never> {
        let before = items
        changes += 1
        let mine = changes
        set(next)
        sending += 1
        return Task {
            do {
                try await send()
                sending -= 1
                if mine == changes { await refresh() }
                return true
            } catch {
                sending -= 1
                if mine == changes { set(before) }
                ToastCenter.shared.show(L(failed, ["error": error.localizedDescription]))
                return false
            }
        }
    }

    // MARK: - The arrangement and its folders

    func arrangement(pinned: [String]) -> LibraryArrangement { LibraryArrangement(items: items, pinned: pinned) }

    /// The whole arrangement, as it is after a drag.
    @discardableResult
    func arrange(_ next: [LibraryEntry]) -> Task<Bool, Never> {
        guard let api else { return Task { false } }
        let body = ArrangeYourLibraryBody(items: LibraryArrangement.placed(next))
        return commit(next) { _ = try await api.call(Routes.arrangeYourLibrary, body: body) }
    }

    @discardableResult
    func createFolder(_ name: String) -> Task<Bool, Never> {
        guard let api else { return Task { false } }
        let temp = "new-" + String(Int64(Date().timeIntervalSince1970 * 1000), radix: 36)
        return commit(LibraryArrangement.creatingFolder(items, tempId: temp, name: name)) {
            _ = try await api.call(Routes.createLibraryFolder, body: .init(name: name))
        }
    }

    @discardableResult
    func renameFolder(_ id: String, name: String) -> Task<Bool, Never> {
        guard let api else { return Task { false } }
        return commit(LibraryArrangement.renamingFolder(items, id: id, name: name)) {
            _ = try await api.call(Routes.renameLibraryFolder, params: .init(id: id), body: .init(name: name))
        }
    }

    /// What it held goes back where the folder was; none of it is deleted.
    @discardableResult
    func deleteFolder(_ id: String) -> Task<Bool, Never> {
        guard let api else { return Task { false } }
        return commit(LibraryArrangement.deletingFolder(items, id: id)) {
            _ = try await api.call(Routes.deleteLibraryFolder, params: .init(id: id))
        }
    }

    /// A picture of its own, like a playlist's.
    @discardableResult
    func setFolderCover(_ id: String, jpeg: Data) -> Task<Bool, Never> {
        guard let api else { return Task { false } }
        return commit(items) {
            _ = try await api.upload(Routes.setLibraryFolderCover, params: .init(id: id), data: jpeg, contentType: "image/jpeg")
        }
    }

    // MARK: - What is in it

    func createPlaylist(name: String) async {
        guard let playlists else { return }
        do {
            _ = try await playlists.create(name: name)
            await refresh()
            ToastCenter.shared.show(L("Created {name}", ["name": name]))
        } catch {
            ToastCenter.shared.show(L("Could not create playlist: {error}", ["error": error.localizedDescription]))
        }
    }

    /// True when deleted.
    func deletePlaylist(_ id: String, name: String) async -> Bool {
        guard let api else { return false }
        let went = await commit(LibraryArrangement.without(items, id), failed: "Could not delete: {error}") {
            _ = try await api.call(Routes.deletePlaylist, params: .init(id: id))
        }.value
        guard went else { return false }
        details[id] = nil
        await playlists?.refresh()
        ToastCenter.shared.show(L("Deleted {name}", ["name": name]))
        return true
    }

    /// Edit details: rename and/or a new cover. True when saved.
    func edit(_ p: PlaylistSummary, name: String, jpeg: Data?) async -> Bool {
        guard let api else { return false }
        do {
            if name != p.name { _ = try await api.call(Routes.renamePlaylist, params: .init(id: p.id), body: .init(name: name)) }
            if let jpeg { _ = try await api.upload(Routes.setPlaylistCover, params: .init(id: p.id), data: jpeg, contentType: "image/jpeg") }
            await playlists?.refresh()
            await refresh()
            ToastCenter.shared.show(L("Playlist updated"))
            return true
        } catch {
            ToastCenter.shared.show(L("Could not update playlist: {error}", ["error": error.localizedDescription]))
            return false
        }
    }

    func removeSavedAlbum(_ id: String) {
        guard let likes else { return }
        Task {
            let went = await commit(LibraryArrangement.without(items, id), failed: "Not saved: {error}") {
                try await likes.set(id, kind: .album, liked: false)
            }.value
            if went { ToastCenter.shared.show(L("Removed from Your Library")) }
        }
    }

    func unfollowArtist(_ id: String) {
        guard let likes, let api else { return }
        commit(LibraryArrangement.without(items, id), failed: "Not saved: {error}") {
            // The likes store may not know of it yet (followed a moment ago elsewhere).
            if likes.isLiked(id, kind: .artist) { try await likes.set(id, kind: .artist, liked: false) }
            else { _ = try await api.call(Routes.unfollowArtist, params: .init(id: id)) }
        }
    }

    func remember(_ p: Playlist) { details[p.id] = p }

    // MARK: - Liked Songs

    /// Every liked song, newest first, a page at a time.
    func loadLiked() async {
        guard let api else { return }
        let user = userId
        var rows: [String: Track] = [:], at: [String: Timestamp] = [:]
        var offset = 0
        while true {
            guard let page = try? await api.call(Routes.likedTracks, query: .init(offset: offset, limit: Self.likedPage)), user == userId else { return }
            for i in page.items { rows[i.track.id] = i.track; at[i.track.id] = i.likedAt }
            offset += page.items.count
            if page.items.isEmpty || offset >= page.total { break }
        }
        likedRows = rows; likedAt = at; likedLoaded = true
        persist()
    }
    static let likedPage = 500

    /// Liked ids the store has no row for yet (liked a moment ago, here or elsewhere): fetch them.
    func fillLiked(_ ids: [String]) async {
        guard let api, !ids.isEmpty else { return }
        for start in stride(from: 0, to: ids.count, by: 100) {
            let some = ids[start..<min(start + 100, ids.count)]
            guard let more = try? await api.call(Routes.tracks, query: .init(ids: some.joined(separator: ","))) else { return }
            for t in more { likedRows[t.id] = t }
        }
        persist()
    }

    // MARK: - Pictures

    /// A picked photo as the JPEG to upload: at most 1024 px on its long side (a phone photo
    /// is many megabytes at full size, and no cover is shown larger).
    nonisolated static func coverJPEG(_ image: UIImage, side: CGFloat = 1024) -> Data? {
        let longest = max(image.size.width, image.size.height) * image.scale
        guard longest > side else { return image.jpegData(compressionQuality: 0.9) }
        let k = side / longest
        let size = CGSize(width: (image.size.width * image.scale * k).rounded(), height: (image.size.height * image.scale * k).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            .jpegData(compressionQuality: 0.9)
    }

    // MARK: - Local copy

    private struct Snapshot: Codable {
        var items: [LibraryEntry]
        var liked: [Track]
        var likedAt: [String: Timestamp]
    }

    private func file(_ userId: String) -> URL {
        let safe = userId.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        return directory.appendingPathComponent("your-library-\(safe).json")
    }

    private func restore(_ userId: String) {
        guard let d = try? Data(contentsOf: file(userId)), let s = try? JSONDecoder().decode(Snapshot.self, from: d) else { return }
        items = s.items
        for t in s.liked { likedRows[t.id] = t }
        likedAt = s.likedAt
        likedLoaded = !s.likedAt.isEmpty
    }

    private func persist() {
        guard let userId else { return }
        saveTask?.cancel()
        let s = Snapshot(items: items, liked: Array(likedRows.values), likedAt: likedAt)
        let url = file(userId)
        saveTask = Task.detached(priority: .utility) {
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard !Task.isCancelled, let data = try? JSONEncoder().encode(s) else { return }
            try? data.write(to: url, options: .atomic)
        }
    }
}

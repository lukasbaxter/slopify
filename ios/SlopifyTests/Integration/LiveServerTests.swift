import XCTest
@testable import Slopify

/// The core against a real server. Skipped unless one is named:
///
///     TEST_RUNNER_SLOPIFY_TEST_SERVER=http://127.0.0.1:8102 \
///     TEST_RUNNER_SLOPIFY_TEST_PASSWORD=<the server's ADMIN_PASSWORD> \
///     xcodebuild ... test -only-testing:SlopifyTests/LiveServerTests
///
/// (`TEST_RUNNER_` is how xcodebuild hands a variable to the test process; it arrives without
/// the prefix. `SLOPIFY_TEST_USER` names another account than "admin".) The server needs at
/// least one album with a cover; the test scans the music folder itself.
@MainActor
final class LiveServerTests: XCTestCase {
    private func server() throws -> (base: URL, user: String, password: String) {
        let env = ProcessInfo.processInfo.environment
        guard let address = env["SLOPIFY_TEST_SERVER"], let base = URL(string: address), let password = env["SLOPIFY_TEST_PASSWORD"] else {
            throw XCTSkip("no server given (SLOPIFY_TEST_SERVER, SLOPIFY_TEST_PASSWORD)")
        }
        return (base, env["SLOPIFY_TEST_USER"] ?? "admin", password)
    }

    func testSignInBrowseLikeAndLoadArtwork() async throws {
        let server = try server()
        let storage = MemoryAccountStorage()
        let account = Account(connectivity: Connectivity(), device: testDevice, storage: storage, watchNetwork: false)
        let api = account.api

        // Find it and sign in.
        let found = await account.findServer(server.base.absoluteString)
        XCTAssertEqual(found, server.base)
        let methods = try await account.signInMethods(base: server.base)
        XCTAssertTrue(methods.password)
        do {
            try await account.signIn(base: server.base, username: server.user, password: "certainly not the password")
            XCTFail("a wrong password signed in")
        } catch {
            XCTAssertEqual((error as? APIError)?.status, 401)
            XCTAssertEqual(account.state, .signedOut)
        }
        try await account.signIn(base: server.base, username: server.user, password: server.password)
        XCTAssertEqual(account.state, .signedIn)
        XCTAssertEqual(account.user?.name, server.user)
        XCTAssertNotNil(storage.saved?.token)

        let devices = try await api.call(Routes.devices)
        XCTAssertEqual(devices.first { $0.current }?.name, testDevice.name, "this sign-in is in the device list under its name")
        XCTAssertEqual(devices.first { $0.current }?.kind, .phone)

        // The server tells where it lives; the account keeps the key for the home proof.
        await account.refreshAfterSignIn()
        XCTAssertNotNil(storage.saved?.key)

        // Make sure the library is there (a fresh server has not scanned yet).
        if account.user?.role == .admin {
            _ = try await api.call(Routes.startScan)
            for _ in 0..<100 {
                if try await !api.call(Routes.scanStatus).running { break }
                try await Task.sleep(for: .milliseconds(200))
            }
        }

        // Albums, and one album's songs.
        let albums = try await api.call(Routes.albums, query: .init(limit: 50, sort: .added))
        XCTAssertGreaterThan(albums.total, 0, "the server has no albums")
        let summary = try XCTUnwrap(albums.items.first)
        let album = try await api.call(Routes.album, params: .init(id: summary.id))
        XCTAssertEqual(album.id, summary.id)
        XCTAssertFalse(album.tracks.isEmpty)
        XCTAssertEqual(album.tracks.count, album.trackCount)
        let track = try XCTUnwrap(album.tracks.first)
        XCTAssertEqual(track.album.id, album.id)
        XCTAssertGreaterThan(track.durationMs, 0)

        // A route that is not there answers with the server's own error shape.
        do { _ = try await api.call(Routes.album, params: .init(id: "no-such-album")); XCTFail("should be 404") } catch {
            XCTAssertEqual(error.apiCode, APIError.Code.notFound)
        }

        // Like and unlike, through the store; the server agrees each time.
        let likes = Likes()
        likes.attach(api)
        await likes.refresh()
        XCTAssertTrue(likes.loaded)
        if likes.isLiked(track.id) { try await likes.set(track.id, liked: false) }
        try await likes.set(track.id, liked: true)
        XCTAssertTrue(likes.isLiked(track.id))
        var onServer = try await api.call(Routes.likedTrackIds)
        XCTAssertNotNil(onServer[track.id])
        try await likes.toggle(track.id)
        XCTAssertFalse(likes.isLiked(track.id))
        onServer = try await api.call(Routes.likedTrackIds)
        XCTAssertNil(onServer[track.id])

        // Prefs round trip, unknown keys kept.
        let prefs = Prefs(defaults: UserDefaults(suiteName: "live-\(UUID().uuidString)") ?? .standard, tablet: false)
        prefs.attach(api: api, userId: try XCTUnwrap(account.user?.id))
        await prefs.load()
        let gaplessBefore = prefs.gapless
        try await prefs.update(["gapless": .bool(!gaplessBefore), "iosCoreTest": ["n": 1]])
        XCTAssertEqual(prefs.gapless, !gaplessBefore)
        XCTAssertEqual(prefs["iosCoreTest"]?["n"]?.double, 1)
        try await prefs.update(["gapless": .bool(gaplessBefore), "iosCoreTest": .null])
        XCTAssertNil(prefs["iosCoreTest"])

        // A ticket, and a media address that works with it alone: no token, no header.
        let ticket = try await api.tickets.ticket()
        XCTAssertFalse(ticket.isEmpty)
        let stream = try await api.streamURL(trackId: track.id)
        XCTAssertFalse(stream.absoluteString.contains(try XCTUnwrap(api.token)))
        var range = URLRequest(url: stream)
        range.setValue("bytes=0-1023", forHTTPHeaderField: "Range")
        let (bytes, answer) = try await URLSession(configuration: .ephemeral).data(for: range)
        XCTAssertEqual((answer as? HTTPURLResponse)?.statusCode, 206)
        XCTAssertEqual(bytes.count, 1024)
        // Without the ticket the same address is refused.
        var bare = URLComponents(url: stream, resolvingAgainstBaseURL: false)
        bare?.query = nil
        let (_, refused) = try await URLSession(configuration: .ephemeral).data(from: try XCTUnwrap(bare?.url))
        XCTAssertEqual((refused as? HTTPURLResponse)?.statusCode, 401)

        // Artwork through the image loader, as a cover view asks for it.
        let art = try XCTUnwrap(album.art ?? track.art, "the album has no cover")
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("live-art-\(UUID().uuidString)", isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        let loader = ImageLoader(directory: dir)
        let url = try XCTUnwrap(CoverSource.art(art).url(api, size: 160))
        let loaded = await loader.image(url)
        let image = try XCTUnwrap(loaded, "no picture at \(url)")
        XCTAssertGreaterThanOrEqual(image.size.width * image.scale, 160)
        XCTAssertNotNil(loader.cached(url))

        // What the offline store asks: the album's listing with versions.
        let status = try await api.call(Routes.offlineStatus)
        if status.downloads {
            let listing = try await api.call(Routes.offlineCollection, params: .init(kind: .album, id: album.id))
            XCTAssertEqual(listing.items.map(\.track.id), album.tracks.map(\.id))
            XCTAssertFalse(listing.version.isEmpty)
        }

        // Sign out: the token is dead on the server too.
        let token = try XCTUnwrap(api.token)
        await account.signOut()
        XCTAssertEqual(account.state, .signedOut)
        let old = api.sibling(baseURL: server.base, token: token)
        var dead = false
        for _ in 0..<50 where !dead {
            do { _ = try await old.call(Routes.me) } catch { dead = (error as? APIError)?.isUnauthorized == true }
            if !dead { try await Task.sleep(for: .milliseconds(100)) }
        }
        XCTAssertTrue(dead, "the server still knows the token after sign-out")
    }

    /// An album saved for offline through the real background session: every song is handed
    /// to the system at once, lands under its own extension, and plays from the file.
    func testDownloadAnAlbumThroughTheBackgroundSession() async throws {
        let server = try server()
        let account = Account(connectivity: Connectivity(), device: testDevice, storage: MemoryAccountStorage(), watchNetwork: false)
        try await account.signIn(base: server.base, username: server.user, password: server.password)
        let api = account.api
        guard try await api.call(Routes.offlineStatus).downloads else { throw XCTSkip("this server does not allow downloads") }
        let albums = try await api.call(Routes.albums, query: .init(limit: 1))
        let first = try XCTUnwrap(albums.items.first, "the server has no albums")
        let album = try await api.call(Routes.album, params: .init(id: first.id))

        let root = FileManager.default.temporaryDirectory.appendingPathComponent("live-offline-\(UUID().uuidString)", isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let transport = OfflineBackgroundTransport()
        let store = OfflineStore(root: root, transport: { transport })
        var finished: OfflineProgress?
        store.onFinished = { finished = $0 }
        // The files as they are: nothing to transcode, so the test is quick.
        store.attach(api: api, server: OfflineStore.serverKey(server.base.absoluteString), userId: try XCTUnwrap(account.user?.id),
                     prefs: { ["phoneQuality": "original"] }, tablet: false)
        XCTAssertEqual(try store.save(id: album.id, name: album.title, kind: .album, tracks: album.tracks), .now)
        await eventually(120) { finished != nil }
        XCTAssertEqual(finished?.failed, 0)
        XCTAssertEqual(finished?.done, album.tracks.count)
        XCTAssertEqual(store.downloaded, Set(album.tracks.map(\.id)))
        for track in album.tracks {
            let file = try XCTUnwrap(store.localFile(track.id))
            let size = (try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.intValue ?? 0
            XCTAssertGreaterThan(size, 1000)
            XCTAssertFalse(file.pathExtension.isEmpty, "the player picks its decoder by the extension")
        }

        // The server's listing agrees with what was saved: versions are learned, nothing is fetched again.
        await store.compareWithServer()
        XCTAssertFalse(store.working)
        XCTAssertNotNil(store.index.collection(album.id)?.version)

        store.remove(album.id)
        await store.flushWrites()
        XCTAssertTrue(store.downloaded.isEmpty)
        store.detach()
        await account.signOut()
    }
}

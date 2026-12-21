import XCTest
@testable import Slopify

@MainActor
final class AccountTests: XCTestCase {
    private let main = URL(string: "https://music.example.com")!
    private let home = URL(string: "http://192.168.1.20:8096")!

    override func setUp() { StubServer.reset() }

    private func account(_ storage: MemoryAccountStorage = MemoryAccountStorage()) -> Account {
        Account(connectivity: Connectivity(), device: testDevice, storage: storage, session: StubServer.session(), watchNetwork: false)
    }

    private func saved(home: String? = nil, key: String? = nil, mustChange: Bool = false) -> Account.Saved {
        let user = User(id: "u1", name: "ada", role: .user, mustChangePassword: mustChange, avatar: nil, twoStep: false, email: nil)
        return Account.Saved(main: main.absoluteString, home: home, token: "TOKEN", user: user, key: key)
    }

    /// The usual server: signs in, knows the user, has no home address.
    private func serve(extra: @escaping (StubServer.Seen) -> StubServer.Answer? = { _ in nil }) {
        StubServer.answer = { seen in
            if let answer = extra(seen) { return answer }
            switch seen.path {
            case "/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/mail-code/login", "/api/v1/auth/pair/finish":
                return .json(#"{"token":"TOKEN","user":\#(userJSON())}"#)
            case "/api/v1/auth/me": return .json(userJSON())
            case "/api/v1/server/addresses": return .json(#"{"key":"aabb","lan":null,"public":[]}"#)
            default: return .json(#"{"ok":true}"#)
            }
        }
    }

    // MARK: finding a server

    func testFindServerTriesEveryGuessAndTheFirstInOrderWins() async {
        var asked: [String] = []
        let found = await Account.findServer("music.example.com", timeout: 1) { url, _ in asked.append(url.absoluteString); return true }
        XCTAssertEqual(found?.absoluteString, "https://music.example.com")
        XCTAssertEqual(Set(asked), ["https://music.example.com", "http://music.example.com"])
        let plain = await Account.findServer("music.example.com", timeout: 1) { url, _ in url.scheme == "http" }
        XCTAssertEqual(plain?.absoluteString, "http://music.example.com")
        let none = await Account.findServer("music.example.com", timeout: 1) { _, _ in false }
        XCTAssertNil(none)
    }

    func testProbeAsksHealthWithoutAToken() async {
        let a = account(MemoryAccountStorage(saved()))
        serve { $0.path == "/api/v1/health" ? .json(#"{"ok":true,"version":"1"}"#) : nil }
        let ok = await a.probe(home, timeout: 2)
        XCTAssertTrue(ok)
        let seen = StubServer.seen.first { $0.path == "/api/v1/health" }
        XCTAssertEqual(seen?.url.host, "192.168.1.20")
        XCTAssertNil(seen?.headers["Authorization"], "an address that has proved nothing gets no token")
    }

    // MARK: signing in

    func testSignInKeepsTheAccountAndNamesTheDevice() async throws {
        let storage = MemoryAccountStorage()
        let a = account(storage)
        XCTAssertEqual(a.state, .signedOut)
        serve()
        try await a.signIn(base: main, username: "ada", password: "pw")
        XCTAssertEqual(a.state, .signedIn)
        XCTAssertEqual(a.user?.name, "ada")
        XCTAssertEqual(a.api.token, "TOKEN")
        XCTAssertEqual(a.activeBase, main)
        XCTAssertEqual(storage.saved?.token, "TOKEN")
        XCTAssertEqual(storage.saved?.main, "https://music.example.com")
        XCTAssertNil(storage.saved?.home)
        let login = try XCTUnwrap(StubServer.seen.first { $0.path == "/api/v1/auth/login" })
        XCTAssertEqual(login.json?["device"] as? String, "Test Phone")
        XCTAssertEqual(login.json?["kind"] as? String, "phone")
        XCTAssertNil(login.json?["code"])
        XCTAssertNil(login.headers["Authorization"])

        // A relaunch reads it back.
        let again = account(storage)
        XCTAssertEqual(again.state, .signedIn)
        XCTAssertEqual(again.api.token, "TOKEN")
    }

    func testTwoStepAsksForTheCodeAndSendsAllThreeAgain() async throws {
        let a = account()
        serve { seen in
            guard seen.path == "/api/v1/auth/login" else { return nil }
            if seen.json?["code"] == nil { return .error(401, "code_required", "Enter the code") }
            return seen.json?["code"] as? String == "123456" ? nil : .error(401, "code_wrong", "That code is not right")
        }
        do { try await a.signIn(base: main, username: "ada", password: "pw"); XCTFail("should ask for the code") } catch {
            XCTAssertEqual(error.apiCode, APIError.Code.codeRequired)
        }
        XCTAssertEqual(a.state, .signedOut)
        do { try await a.signIn(base: main, username: "ada", password: "pw", code: "000000"); XCTFail("wrong code") } catch {
            XCTAssertEqual(error.apiCode, APIError.Code.codeWrong)
        }
        try await a.signIn(base: main, username: "ada", password: "pw", code: "123456")
        XCTAssertEqual(a.state, .signedIn)
    }

    func testSetUpAtHomeKeepsBothAddresses() async throws {
        let storage = MemoryAccountStorage()
        let a = account(storage)
        serve()
        try await a.signIn(base: home, main: main, username: "ada", password: "pw")
        XCTAssertEqual(storage.saved?.main, main.absoluteString)
        XCTAssertEqual(storage.saved?.home, home.absoluteString)
        XCTAssertEqual(storage.saved?.homeAuto, false)
    }

    func testATemporaryPasswordMustBeChangedFirst() async throws {
        let a = account()
        var changed = false
        serve { seen in
            switch seen.path {
            case "/api/v1/auth/login": return .json(#"{"token":"TOKEN","user":\#(userJSON(mustChange: true))}"#)
            case "/api/v1/auth/me": return .json(userJSON(mustChange: !changed))
            case "/api/v1/auth/password": changed = true; return nil
            default: return nil
            }
        }
        try await a.signIn(base: main, username: "ada", password: "temporary")
        XCTAssertEqual(a.state, .passwordChange)
        try await a.changePassword(current: nil, new: "a-better-one")
        XCTAssertEqual(a.state, .signedIn)
        XCTAssertEqual(a.user?.mustChangePassword, false)
        let sent = try XCTUnwrap(StubServer.seen.first { $0.path == "/api/v1/auth/password" })
        XCTAssertEqual(sent.json?["password"] as? String, "a-better-one")
        XCTAssertNil(sent.json?["current"], "not needed while a change is required")
        XCTAssertEqual(sent.headers["Authorization"], "Bearer TOKEN")
    }

    func testTheServerAskingForAPasswordChangeLaterShowsTheChangeScreen() async {
        let a = account(MemoryAccountStorage(saved()))
        StubServer.answer = { _ in .error(403, "password_change_required", "Change your password first") }
        _ = try? await a.api.call(Routes.library)
        XCTAssertEqual(a.state, .passwordChange)
    }

    func testMailedCodeQuickConnectAndPairing() async throws {
        let a = account()
        var approved = false
        serve { seen in
            switch seen.path {
            case "/api/v1/auth/quick-connect": return .json(#"{"code":"123456","secret":"s3cr3t-s3cr3t-s3cr3t-s3cr3t","expiresAt":9999999999999}"#)
            case "/api/v1/auth/quick-connect/finish":
                return approved ? .json(#"{"approved":true,"token":"TOKEN","user":\#(userJSON())}"#) : .json(#"{"approved":false}"#)
            default: return nil
            }
        }
        try await a.mailSignInCode(base: main, username: "ada@example.com")
        try await a.signIn(base: main, username: "ada@example.com", mailedCode: "654321")
        XCTAssertEqual(a.state, .signedIn)
        let mailed = try XCTUnwrap(StubServer.seen.first { $0.path == "/api/v1/auth/mail-code/login" })
        XCTAssertEqual(mailed.json?["code"] as? String, "654321")
        XCTAssertEqual(mailed.json?["kind"] as? String, "phone")
        await a.signOut()
        XCTAssertEqual(a.state, .signedOut)

        let started = try await a.startQuickConnect(base: main)
        XCTAssertEqual(started.code, "123456")
        let notYet = try await a.finishQuickConnect(base: main, secret: started.secret)
        XCTAssertFalse(notYet)
        XCTAssertEqual(a.state, .signedOut)
        approved = true
        let done = try await a.finishQuickConnect(base: main, secret: started.secret)
        XCTAssertTrue(done)
        XCTAssertEqual(a.state, .signedIn)
        await a.signOut()

        try await a.finishPairing(base: main, code: "ABCDEFGHJK")
        XCTAssertEqual(a.state, .signedIn)
    }

    // MARK: signing out

    func testSignOutForgetsAtOnceAndTellsTheServerOnItsOwn() async {
        let storage = MemoryAccountStorage(saved())
        let a = account(storage)
        serve()
        await a.signOut()
        XCTAssertEqual(a.state, .signedOut)
        XCTAssertNil(a.api.token)
        XCTAssertNil(storage.saved)
        await eventually { StubServer.lines.contains("POST /api/v1/auth/logout") }
        XCTAssertEqual(StubServer.seen.first { $0.path == "/api/v1/auth/logout" }?.headers["Authorization"], "Bearer TOKEN")
    }

    func testADeadTokenSignsOut() async {
        let storage = MemoryAccountStorage(saved())
        let a = account(storage)
        StubServer.answer = { _ in .error(401, "unauthorized", "Sign in first") }
        await a.refreshAfterSignIn()
        XCTAssertEqual(a.state, .signedOut)
        XCTAssertNil(storage.saved)
    }

    func testAnUnreachableServerKeepsTheSignIn() async {
        let a = account(MemoryAccountStorage(saved()))
        StubServer.answer = { _ in .failure(.cannotConnectToHost) }
        await a.refreshAfterSignIn()
        XCTAssertEqual(a.state, .signedIn)
        XCTAssertEqual(a.user?.name, "ada")
    }

    // MARK: home / main

    func testTheHomeAddressIsLearnedAndUsedOnlyOnceItProvesItself() async {
        let storage = MemoryAccountStorage(saved())
        let a = account(storage)
        var proves = false
        var asked: [(URL, String, String)] = []
        a.proveHome = { url, user, key in asked.append((url, user, key)); return proves }
        var moved: [URL] = []
        a.onBaseChanged = { moved.append($0) }
        serve { $0.path == "/api/v1/server/addresses" ? .json(#"{"key":"aabb","lan":"http://192.168.1.20:8096/","public":[]}"#) : nil }

        await a.refreshAfterSignIn()
        XCTAssertEqual(storage.saved?.home, home.absoluteString)
        XCTAssertEqual(storage.saved?.key, "aabb")
        XCTAssertEqual(asked.count, 1)
        XCTAssertEqual(asked.first?.1, "u1")
        XCTAssertEqual(asked.first?.2, "aabb")
        XCTAssertEqual(a.activeBase, main, "no proof: stay on main")
        XCTAssertFalse(a.onHome)
        XCTAssertFalse(StubServer.seen.contains { $0.url.host == "192.168.1.20" }, "nothing with the token went to the unproven address")

        proves = true
        await a.chooseAddress()
        XCTAssertEqual(a.activeBase, home)
        XCTAssertTrue(a.onHome)
        XCTAssertEqual(moved, [home])

        proves = false   // left the house
        await a.chooseAddress()
        XCTAssertEqual(a.activeBase, main)
        XCTAssertEqual(moved, [home, main])

        a.setHome(nil, off: true)
        await a.chooseAddress()
        XCTAssertEqual(asked.count, 3, "switched off: not even asked")
    }

    /// Two runs side by side used to finish out of order and leave the older answer in use.
    func testChoosingTheAddressRunsOneAfterAnother() async {
        let a = account(MemoryAccountStorage(saved(home: home.absoluteString, key: "aabb")))
        var calls = 0, running = 0, overlapped = false
        a.proveHome = { _, _, _ in
            calls += 1
            let mine = calls
            running += 1
            if running > 1 { overlapped = true }
            // The first run is slow and says yes; the second is quick and says no.
            try? await Task.sleep(for: .milliseconds(mine == 1 ? 150 : 5))
            running -= 1
            return mine == 1
        }
        async let first: Void = a.chooseAddress()
        try? await Task.sleep(for: .milliseconds(20))
        async let second: Void = a.chooseAddress()
        _ = await (first, second)
        XCTAssertEqual(calls, 2)
        XCTAssertFalse(overlapped)
        XCTAssertEqual(a.activeBase, main, "the later answer holds")
    }

    func testAnAddressThatIsNotOneDoesNotCrashOrMove() async {
        var s = saved(key: "aabb")
        s.main = ""
        let a = account(MemoryAccountStorage(s))
        XCTAssertEqual(a.state, .signedOut, "nothing to talk to")
        await a.chooseAddress()
        XCTAssertNil(a.activeBase)
    }
}

@MainActor
final class StoreTests: XCTestCase {
    override func setUp() { StubServer.reset() }

    private func client() -> APIClient {
        APIClient(baseURL: URL(string: "https://m.example.com")!, token: "T", deviceId: testDevice.id, session: StubServer.session())
    }

    // MARK: Likes

    func testLikesLoadWholeAndAnswerAtOnce() async throws {
        let api = client()
        let likes = Likes()
        likes.attach(api)
        StubServer.answer = { seen in
            switch seen.path {
            case "/api/v1/likes/tracks/ids": return .json(#"{"t1":100,"t2":200}"#)
            case "/api/v1/likes/albums": return .json(#"[{"savedAt":1,"album":{"id":"al1","title":"A","artist":{"id":"a","name":"A"},"year":null,"art":null,"trackCount":1,"durationMs":1,"addedAt":1}}]"#)
            case "/api/v1/likes/artists": return .json(#"[{"followedAt":1,"artist":{"id":"ar1","name":"A","art":null,"albumCount":1,"trackCount":1}}]"#)
            default: return .json(#"{"ok":true}"#)
            }
        }
        XCTAssertFalse(likes.loaded)
        await likes.refresh()
        XCTAssertTrue(likes.loaded)
        XCTAssertTrue(likes.isLiked("t1"))
        XCTAssertEqual(likes.tracks["t2"], 200)
        XCTAssertTrue(likes.isLiked("al1", kind: .album))
        XCTAssertTrue(likes.isLiked("ar1", kind: .artist))
        XCTAssertFalse(likes.isLiked("al1"), "an album id is not a liked song")

        try await likes.set("t3", liked: true)
        XCTAssertTrue(likes.isLiked("t3"))
        try await likes.toggle("t1")
        XCTAssertFalse(likes.isLiked("t1"))
        try await likes.set("al1", kind: .album, liked: false)
        try await likes.set("ar2", kind: .artist, liked: true)
        XCTAssertEqual(Array(StubServer.lines.suffix(4)), ["PUT /api/v1/likes/tracks/t3", "DELETE /api/v1/likes/tracks/t1",
                                                           "DELETE /api/v1/likes/albums/al1", "PUT /api/v1/likes/artists/ar2"])
        let before = StubServer.seen.count
        try await likes.set("t3", liked: true)
        XCTAssertEqual(StubServer.seen.count, before, "already liked: nothing is sent")

        likes.reset()
        XCTAssertFalse(likes.isLiked("t3"))
        XCTAssertFalse(likes.loaded)
    }

    func testALikeTheServerRefusesFlipsBack() async {
        let api = client()
        let likes = Likes()
        likes.attach(api)
        StubServer.answer = { seen in seen.path == "/api/v1/likes/tracks/ids" ? .json(#"{"t1":100}"#) : .error(404, "not_found", "No such track") }
        await likes.refresh()
        do { try await likes.set("gone", liked: true); XCTFail("should throw") } catch { XCTAssertEqual(error.apiCode, "not_found") }
        XCTAssertFalse(likes.isLiked("gone"))
        do { try await likes.set("t1", liked: false); XCTFail("should throw") } catch {}
        XCTAssertEqual(likes.tracks["t1"], 100, "back as it was, with its date")
    }

    // MARK: Prefs

    private func defaults() -> UserDefaults {
        let name = "prefs-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }

    func testPrefsAreTypedWithDefaults() {
        let phone = Prefs(defaults: defaults(), tablet: false)
        XCTAssertEqual(phone.quality, .high)
        XCTAssertTrue(phone.normalize)
        XCTAssertTrue(phone.gapless)
        XCTAssertEqual(phone.crossfade, 0)
        XCTAssertNil(phone.language)
        XCTAssertEqual(Prefs(defaults: defaults(), tablet: true).quality, .original)
        XCTAssertEqual(Prefs.quality(["phoneQuality": "low", "quality": "normal"], tablet: false), .low)
        XCTAssertEqual(Prefs.quality(["phoneQuality": "low", "quality": "normal"], tablet: true), .normal)
        XCTAssertEqual(Prefs.quality(["phoneQuality": "ultra"], tablet: false), .high, "a word this app does not know")
        XCTAssertEqual(StreamQuality.original.profile, .alac)
        XCTAssertEqual(StreamQuality.normal.profile, .aac160)
    }

    func testPrefsShowAChangeAtOnceSaveItAndKeepACopy() async throws {
        let api = client()
        let store = defaults()
        let prefs = Prefs(defaults: store, tablet: false)
        prefs.attach(api: api, userId: "u1")
        StubServer.answer = { seen in
            seen.method == "GET" ? .json(#"{"normalize":false,"crossfade":20,"other":{"kept":1}}"#)
                : .json(#"{"normalize":false,"crossfade":20,"other":{"kept":1},"gapless":false,"language":"de"}"#)
        }
        await prefs.load()
        XCTAssertFalse(prefs.normalize)
        XCTAssertEqual(prefs.crossfade, 12, "capped")
        XCTAssertEqual(prefs["other"]?["kept"]?.double, 1)

        try await prefs.update(["gapless": false])
        XCTAssertFalse(prefs.gapless)
        XCTAssertEqual(prefs.language, "de", "the server's answer is what holds")
        let sent = try XCTUnwrap(StubServer.seen.last)
        XCTAssertEqual(sent.line, "PATCH /api/v1/prefs")
        XCTAssertEqual(sent.json?.count, 1, "only what changed is sent")
        XCTAssertNotNil(sent.headers["x-change-id"])

        // The next launch starts from the kept copy, before the server answers.
        let next = Prefs(defaults: store, tablet: false)
        next.attach(api: api, userId: "u1")
        XCTAssertEqual(next.language, "de")
        // Another account on this phone does not see it.
        let other = Prefs(defaults: store, tablet: false)
        other.attach(api: api, userId: "u2")
        XCTAssertNil(other.language)
        prefs.reset()
        XCTAssertTrue(prefs.values.isEmpty)
    }

    func testAChangeTheServerRefusesStaysOnThisDeviceAndSaysSo() async {
        let api = client()
        let prefs = Prefs(defaults: defaults(), tablet: false)
        prefs.attach(api: api, userId: "u1")
        StubServer.answer = { _ in .error(400, "bad_request", "Settings can hold at most 64 KB") }
        do { try await prefs.update(["gapless": false, "gone": .null]); XCTFail("should throw") } catch {
            XCTAssertEqual(error.localizedDescription, "Settings can hold at most 64 KB")
        }
        XCTAssertFalse(prefs.gapless)
        XCTAssertNil(prefs["gone"], "null removes a key")
    }

    // MARK: Connectivity

    func testOneFailureIsConfirmedBeforeTheAppGoesOffline() async {
        let c = Connectivity()
        var healthy = true
        var changes: [Bool] = []
        c.healthCheck = { _ in healthy }
        c.onChange = { changes.append($0) }
        c.retryInterval = .milliseconds(20)
        c.note(reachable: false)
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(c.offline, "the health check answered: a blip")
        healthy = false
        c.note(reachable: false)
        await eventually { c.offline }
        healthy = true
        await eventually { !c.offline }
        XCTAssertEqual(changes, [true, false])
        c.pathChanged(satisfied: false)
        XCTAssertTrue(c.offline, "no network path is offline at once")
        c.reset()
        XCTAssertFalse(c.offline)
    }
}

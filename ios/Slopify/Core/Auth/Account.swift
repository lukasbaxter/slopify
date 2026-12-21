import Foundation
import Network

/// Where the signed-in account is kept between launches. The app uses the Keychain; tests
/// keep it in memory.
protocol AccountStorage {
    func load() -> Account.Saved?
    func save(_ saved: Account.Saved)
    func clear()
}

struct KeychainAccountStorage: AccountStorage {
    private static let key = "account"
    func load() -> Account.Saved? { Keychain.load(Account.Saved.self, for: Self.key) }
    func save(_ saved: Account.Saved) { Keychain.save(saved, for: Self.key) }
    func clear() { Keychain.delete(Self.key) }
}

/// The signed-in account: server addresses, token, user. Owns the APIClient and moves it
/// between the main and the home address. The token is never sent to a home address that has
/// not proved itself (`HomeProof`).
@MainActor @Observable
final class Account {
    struct Saved: Codable, Equatable {
        var main: String
        var home: String?
        var homeAuto: Bool = true
        var homeOff: Bool = false
        var token: String
        var user: User
        /// The key from `GET /server/addresses`, for the home proof.
        var key: String?
    }

    enum State: Equatable { case signedOut, passwordChange, signedIn }

    private(set) var state: State = .signedOut
    private(set) var user: User?
    private(set) var saved: Saved?
    /// Base the app is using right now (main or home).
    private(set) var activeBase: URL?
    var onHome: Bool { saved?.home != nil && activeBase?.absoluteString == saved?.home }

    @ObservationIgnored let api: APIClient
    @ObservationIgnored let device: DeviceIdentity
    @ObservationIgnored let connectivity: Connectivity
    /// Called after the base URL moves (the session reconnects there).
    @ObservationIgnored var onBaseChanged: ((URL) -> Void)?
    /// Proves a home address (tests answer for the network).
    @ObservationIgnored var proveHome: (_ home: URL, _ userId: String, _ keyHex: String) async -> Bool = { home, userId, key in
        await HomeProof.check(home: home, userId: userId, keyHex: key, timeout: 1.5)
    }

    @ObservationIgnored private let storage: AccountStorage
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private var path: NWPath?
    /// The last `chooseAddress` run; the next one waits for it.
    @ObservationIgnored private var choosing: Task<Void, Never>?

    /// `watchNetwork` off: tests have no path monitor.
    init(connectivity: Connectivity, device: DeviceIdentity? = nil, storage: AccountStorage = KeychainAccountStorage(),
         session: URLSession? = nil, watchNetwork: Bool = true) {
        let device = device ?? DeviceIdentity.current()
        self.device = device
        self.connectivity = connectivity
        self.storage = storage
        api = APIClient(baseURL: URL(fileURLWithPath: "/"), deviceId: device.id, session: session)
        api.onUnauthorized = { [weak self] in self?.clear() }
        api.onPasswordChangeRequired = { [weak self] in
            guard let self, self.state == .signedIn else { return }
            self.state = .passwordChange
        }
        api.onReachability = { [weak connectivity] reachable in connectivity?.note(reachable: reachable) }
        if let s = storage.load(), let main = URL(string: s.main) {
            saved = s; user = s.user
            api.baseURL = main; api.token = s.token; activeBase = main
            state = s.user.mustChangePassword ? .passwordChange : .signedIn
        }
        connectivity.healthCheck = { [weak self] timeout in
            guard let self, let base = self.activeBase else { return false }
            return await self.probe(base, timeout: timeout)
        }
        guard watchNetwork else { return }
        monitor.pathUpdateHandler = { [weak self] p in
            Task { @MainActor in
                guard let self else { return }
                self.path = p
                self.connectivity.pathChanged(satisfied: p.status == .satisfied)
                await self.chooseAddress()
            }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    deinit { monitor.cancel() }

    // MARK: Finding a server

    /// 6 s for the main address, 3 s for home.
    nonisolated static let mainProbeTimeout: TimeInterval = 6
    nonisolated static let homeProbeTimeout: TimeInterval = 3

    /// Finds a Slopify server at what the user typed: every scheme guess probed in parallel,
    /// the first in guess order that answers wins.
    func findServer(_ typed: String, timeout: TimeInterval = Account.mainProbeTimeout) async -> URL? {
        await Self.findServer(typed, timeout: timeout) { [weak self] url, timeout in await self?.probe(url, timeout: timeout) ?? false }
    }

    static func findServer(_ typed: String, timeout: TimeInterval,
                           probe: @escaping @MainActor @Sendable (URL, TimeInterval) async -> Bool) async -> URL? {
        let tries = Address.candidates(typed)
        guard !tries.isEmpty else { return nil }
        var ok = Array(repeating: false, count: tries.count)
        await withTaskGroup(of: (Int, Bool).self) { g in
            for (i, u) in tries.enumerated() { g.addTask { (i, await probe(u, timeout)) } }
            for await (i, r) in g { ok[i] = r }
        }
        return ok.firstIndex(of: true).map { tries[$0] }
    }

    /// `GET /health` at `url` answers within `timeout`. No token is sent.
    func probe(_ url: URL, timeout: TimeInterval) async -> Bool {
        (try? await api.sibling(baseURL: url).call(Routes.health, timeout: timeout))?.ok == true
    }

    /// The ways to sign in to the server at `base`, for the sign-in page.
    func signInMethods(base: URL) async throws -> GetSignInMethodsResponse {
        try await api.sibling(baseURL: base).call(Routes.signInMethods)
    }

    // MARK: Signing in
    //
    // Every way in takes `base`, the address that answered, and `main`, the address to keep as
    // the server address when it differs (set up at home: only the home address answered;
    // `base` is then kept as the home address).

    /// Name (or email) and password. An account with two-step sign-in answers
    /// `APIError.Code.codeRequired` to the right password: ask for the code and call again with it.
    func signIn(base: URL, main: URL? = nil, username: String, password: String, code: String? = nil) async throws {
        let r = try await api.sibling(baseURL: base).call(Routes.login, body: LoginBody(
            username: username, password: password, code: code, device: device.name, kind: device.kind))
        adopt(r, base: base, main: main)
    }

    /// Makes an account with an invitation, and signs in.
    func register(base: URL, main: URL? = nil, invite: String, username: String, password: String) async throws {
        let r = try await api.sibling(baseURL: base).call(Routes.register, body: RegisterBody(
            invite: invite, username: username, password: password, device: device.name, kind: device.kind))
        adopt(r, base: base, main: main)
    }

    /// Mails a code to sign in with. Always succeeds: whether the account exists is not told.
    func mailSignInCode(base: URL, username: String) async throws {
        _ = try await api.sibling(baseURL: base).call(Routes.mailLoginCode, body: .init(username: username))
    }

    /// The mailed code in place of the password. `codeRequired` asks for `twoStep` as well.
    func signIn(base: URL, main: URL? = nil, username: String, mailedCode: String, twoStep: String? = nil) async throws {
        let r = try await api.sibling(baseURL: base).call(Routes.mailCodeLogin, body: MailCodeLoginBody(
            username: username, code: mailedCode, twoStep: twoStep, device: device.name, kind: device.kind))
        adopt(r, base: base, main: main)
    }

    /// Mails a code to choose a new password with.
    func forgotPassword(base: URL, username: String) async throws {
        _ = try await api.sibling(baseURL: base).call(Routes.forgotPassword, body: .init(username: username))
    }

    /// The new password with the mailed code. Signs nobody in: sign in with it afterwards.
    func resetPassword(base: URL, username: String, code: String, password: String) async throws {
        _ = try await api.sibling(baseURL: base).call(Routes.resetPassword, body: .init(username: username, code: code, password: password))
    }

    /// Quick connect, this device being the new one: show `code`, then ask `finishQuickConnect`
    /// with `secret` every few seconds until `expiresAt`.
    func startQuickConnect(base: URL) async throws -> StartQuickConnectResponse {
        try await api.sibling(baseURL: base).call(Routes.quickConnect, body: StartQuickConnectBody(device: device.name, kind: device.kind))
    }

    /// True once someone approved the digits: the account is then signed in. False: ask again.
    /// 404 (`notFound`): it took too long, start again.
    func finishQuickConnect(base: URL, main: URL? = nil, secret: String) async throws -> Bool {
        let r = try await api.sibling(baseURL: base).call(Routes.finishQuickConnect, body: .init(secret: secret))
        guard r.approved, let token = r.token, let user = r.user else { return false }
        adopt(SignedIn(token: token, user: user), base: base, main: main)
        return true
    }

    /// Signs in with the code another device of the account is showing.
    func finishPairing(base: URL, main: URL? = nil, code: String) async throws {
        let r = try await api.sibling(baseURL: base).call(Routes.finishPairing, body: FinishPairingBody(
            code: code, device: device.name, kind: device.kind))
        adopt(r, base: base, main: main)
    }

    private func adopt(_ r: SignedIn, base: URL, main: URL?) {
        let main = main ?? base
        let viaHome = Address.origin(main) != Address.origin(base) || main.path != base.path
        let s = Saved(main: main.absoluteString, home: viaHome ? base.absoluteString : nil, homeAuto: !viaHome, token: r.token, user: r.user)
        // `base` handed out the token itself, so it is safe to keep using it until
        // `chooseAddress` has looked at the network.
        api.baseURL = base; api.token = r.token; activeBase = base
        saved = s; user = r.user
        storage.save(s)
        state = r.user.mustChangePassword ? .passwordChange : .signedIn
        Task { await refreshAfterSignIn() }
    }

    /// `current` is not needed while a change is required. Ends every other sign-in of the account.
    func changePassword(current: String?, new: String) async throws {
        _ = try await api.call(Routes.changePassword, body: .init(current: current, password: new))
        update { $0.user.mustChangePassword = false }
        state = .signedIn
        await refreshAfterSignIn()
    }

    /// The sign-in goes at once; the logout call runs on its own (offline it would otherwise
    /// hold the button for the whole request timeout).
    func signOut() async {
        let ending = api.sibling(baseURL: api.baseURL, token: api.token)
        clear()
        Task { _ = try? await ending.call(Routes.logout) }
    }

    /// The socket said the token is dead.
    func signedOutBySession() { clear() }

    private func clear() {
        storage.clear()
        saved = nil; user = nil; api.token = nil; activeBase = nil; state = .signedOut
    }

    /// Changes what is kept, in memory and in storage.
    private func update(_ change: (inout Saved) -> Void) {
        guard var s = saved else { return }
        change(&s)
        guard s != saved else { return }
        saved = s; user = s.user
        storage.save(s)
    }

    /// The account changed its own name, picture or address: keep what the server answered.
    func took(_ user: User) {
        update { $0.user = user }
    }

    /// On launch and foreground: check the token, refresh the user and the server's addresses.
    func refreshAfterSignIn() async {
        guard state != .signedOut, let token = api.token else { return }
        if let me = try? await api.call(Routes.me), token == api.token {
            update { $0.user = me }
            state = me.mustChangePassword ? .passwordChange : .signedIn
        }
        guard state == .signedIn else { return }
        if let a = try? await api.call(Routes.addresses), token == api.token {
            update { s in
                s.key = a.key
                if s.homeAuto, !s.homeOff, let lan = a.lan.flatMap(Address.normalise), let main = URL(string: s.main),
                   Address.origin(lan) != Address.origin(main) {
                    s.home = lan.absoluteString
                }
            }
        }
        await chooseAddress()
    }

    // MARK: home / main

    func setHome(_ url: URL?, off: Bool) {
        update { s in s.home = url?.absoluteString; s.homeAuto = url == nil && !off; s.homeOff = off }
        Task { await chooseAddress() }
    }

    /// Use home when it proves itself, else main. Runs one after another: the path monitor,
    /// `setHome` and `refreshAfterSignIn` all ask, and with a 1.5 s proof each two runs side
    /// by side could finish out of order and leave the older answer in use.
    func chooseAddress() async {
        let before = choosing
        let run = Task { [weak self] in
            await before?.value
            await self?.chooseNow()
        }
        choosing = run
        await run.value
    }

    private func chooseNow() async {
        guard let s = saved, state == .signedIn, let main = URL(string: s.main) else { return }
        var target = main
        if !s.homeOff, let homeS = s.home, let home = URL(string: homeS), let key = s.key {
            let cellularOnly = path?.usesInterfaceType(.cellular) == true && path?.usesInterfaceType(.wifi) != true && path?.usesInterfaceType(.wiredEthernet) != true
            if !(cellularOnly && Address.isLANOnly(home)), await proveHome(home, s.user.id, key) {
                target = home
            }
        }
        // Signed out, or in as someone else, while the proof was under way.
        guard saved?.token == s.token, state == .signedIn else { return }
        if target != activeBase {
            activeBase = target; api.baseURL = target
            onBaseChanged?(target)
        }
    }
}

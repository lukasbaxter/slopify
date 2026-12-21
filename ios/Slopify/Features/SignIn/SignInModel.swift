import Foundation
import Observation

/// What the sign-in flow needs from the outside world. `Account` in the app, a fake in tests.
/// `base` is the address that answered; `main` is the address to keep as the server address
/// when it differs (set up at home: only the home address answered).
@MainActor
protocol SignInBackend: AnyObject {
    /// A Slopify server answers at `url` within `timeout`.
    func probe(_ url: URL, timeout: TimeInterval) async -> Bool
    func signInMethods(base: URL) async throws -> GetSignInMethodsResponse
    func signIn(base: URL, main: URL?, username: String, password: String, code: String?) async throws
    func register(base: URL, main: URL?, invite: String, username: String, password: String) async throws
    func mailSignInCode(base: URL, username: String) async throws
    func signIn(base: URL, main: URL?, username: String, mailedCode: String, twoStep: String?) async throws
    func forgotPassword(base: URL, username: String) async throws
    func resetPassword(base: URL, username: String, code: String, password: String) async throws
    func startQuickConnect(base: URL) async throws -> StartQuickConnectResponse
    func finishQuickConnect(base: URL, main: URL?, secret: String) async throws -> Bool
    func changePassword(current: String?, new: String) async throws
    /// A home address typed before sign-in, applied once signed in.
    func setHome(_ url: URL?, off: Bool)
}

extension Account: SignInBackend {}

/// State of everything before the shell: server address, the sign-in / sign-up form with its
/// two-step code, a mailed code, a forgotten password, quick connect, and the first password.
/// The forced password screen itself follows `Account.state`.
@MainActor @Observable
final class SignInModel {
    enum Stage: Equatable { case server, login, mailCode, forgot, quickConnect }

    /// What the quick connect page shows.
    enum Quick: Equatable {
        case starting
        /// The six digits to type on a device that is already signed in.
        case showing(code: String)
        /// Nobody approved in time (ten minutes).
        case expired
        case failed(String)
    }

    private(set) var stage: Stage = .server
    /// The page before this one (the form takes the keyboard differently after some).
    private(set) var cameFrom: Stage?

    // Server address screen
    var main = ""
    var home = ""
    private(set) var serverError: String?
    private(set) var probing = false
    /// The answering server; set once the server screen succeeds (or from memory / an invite).
    private(set) var base: URL?
    /// Home address typed on the server screen, set on the account after sign-in.
    private(set) var pendingHome: URL?
    /// Set up at home: only the home address answered, so `base` is home and this is the
    /// typed main address, kept as the server address at sign-in.
    private(set) var awayMain: URL?
    /// The server can send mail: a mailed code signs in, and replaces a forgotten password.
    private(set) var mailOn = false

    // Sign-in form
    var username = ""
    var password = ""
    /// Two-step sign-in: the password (or mailed code) was right, the account also wants this.
    var code = ""
    private(set) var needCode = false
    private(set) var loginError: String?
    private(set) var busy = false
    /// Invite code from an invite link: the form becomes sign-up.
    private(set) var invite: String?

    // Mailed code, forgotten password
    var mailedCode = ""
    /// The code was asked for: the page now takes it.
    private(set) var mailSent = false

    // Quick connect
    private(set) var quick: Quick = .starting
    /// Goes up for every new code asked for (the page restarts its waiting with it).
    private(set) var quickRound = 0

    // First password, and the new one after a forgotten one
    var newPassword = ""
    var again = ""
    private(set) var passwordError: String?
    private(set) var saving = false

    /// Main probe 6 s, home 3 s.
    static let mainTimeout = Account.mainProbeTimeout
    static let homeTimeout = Account.homeProbeTimeout
    static let rememberKey = "slopify.signin.server"

    private let backend: SignInBackend
    private let defaults: UserDefaults
    /// Seconds between two "was I approved?" questions of quick connect.
    @ObservationIgnored var quickPollInterval: TimeInterval = 3
    @ObservationIgnored var now: () -> Date = Date.init

    init(backend: SignInBackend, defaults: UserDefaults = .standard) {
        self.backend = backend
        self.defaults = defaults
        if let s = defaults.string(forKey: Self.rememberKey), let u = URL(string: s) {
            base = u
            main = s
        }
    }

    /// Cancel shows on the server screen only when a server is already known (editing).
    var canCancelServer: Bool { base != nil }
    var canLogIn: Bool { !busy && !username.isEmpty }
    var canSendMail: Bool { !busy && !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var canUseMailedCode: Bool { canSendMail && !mailedCode.isEmpty }
    var canResetPassword: Bool { canUseMailedCode && !newPassword.isEmpty }
    var canSavePassword: Bool { !saving && !newPassword.isEmpty }

    private var name: String { username.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// First appearance: a remembered server goes straight to the form.
    func start() async {
        guard stage == .server, base != nil, !probing else { return }
        await enter()
    }

    // MARK: server address

    func connect() async {
        guard !probing else { return }
        if let e = SignInRules.serverFormError(main: main, home: home) { serverError = e; return }
        probing = true; serverError = nil
        let typedHome = !home.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        async let m = find(main, timeout: Self.mainTimeout)
        async let h = typedHome ? find(home, timeout: Self.homeTimeout) : nil
        let (mFound, hFound) = await (m, h)
        probing = false
        // Either answering is enough: set up at home, main may only answer from outside.
        guard let found = mFound ?? hFound else { serverError = SignInRules.noServerMessage(typed: main); return }
        base = found
        pendingHome = hFound.flatMap { $0 == found ? nil : $0 }
        awayMain = mFound == nil ? Address.candidates(main).first.flatMap { $0 == found ? nil : $0 } : nil
        defaults.set(found.absoluteString, forKey: Self.rememberKey)
        if let awayMain { main = awayMain.absoluteString } else { main = found.absoluteString }
        await enter()
    }

    func editServer() {
        guard !busy else { return }
        if let base { main = base.absoluteString }
        serverError = nil
        cameFrom = stage
        stage = .server
    }

    func cancelServerEdit() {
        guard base != nil, !probing else { return }
        serverError = nil
        cameFrom = stage
        stage = .login
    }

    /// Every scheme guess tried in parallel; the first in guess order that answers wins.
    private func find(_ typed: String, timeout: TimeInterval) async -> URL? {
        await Account.findServer(typed, timeout: timeout) { [backend] url, timeout in await backend.probe(url, timeout: timeout) }
    }

    /// The form shows at once; what else the server offers (mail) follows when it answers.
    private func enter() async {
        guard let base else { return }
        show(.login)
        let methods = try? await backend.signInMethods(base: base)
        if base == self.base { mailOn = methods?.mail ?? false }
    }

    // MARK: pages of the form

    func showLogin() { show(.login) }
    func showMailCode() { show(.mailCode) }
    func showForgot() { show(.forgot) }

    func showQuickConnect() {
        guard !busy else { return }
        quick = .starting
        show(.quickConnect)
    }

    /// Each page starts clean: no error, no half-typed code from another page.
    private func show(_ s: Stage) {
        guard !busy else { return }
        loginError = nil; passwordError = nil
        needCode = false; code = ""
        mailSent = false; mailedCode = ""
        newPassword = ""; again = ""
        cameFrom = stage
        stage = s
    }

    // MARK: invite

    func acceptInvite(_ url: URL) async {
        guard let link = SignInRules.invite(from: url) else { return }
        show(.login)
        invite = link.code
        base = link.base; main = link.base.absoluteString; awayMain = nil
        defaults.set(link.base.absoluteString, forKey: Self.rememberKey)
    }

    // MARK: sign in

    func logIn() async {
        guard canLogIn, let base else { return }
        await attempt {
            if let invite {
                try await backend.register(base: base, main: awayMain, invite: invite, username: name, password: password)
                self.invite = nil
            } else {
                try await backend.signIn(base: base, main: awayMain, username: name, password: password, code: needCode ? typedCode : nil)
            }
        }
    }

    /// Asks the server to mail a code, to sign in with or (`forgot`) to choose a new password with.
    /// The server answers the same whether or not the account exists.
    func sendMail() async {
        guard canSendMail, let base else { return }
        busy = true; loginError = nil
        defer { busy = false }
        do {
            if stage == .forgot { try await backend.forgotPassword(base: base, username: name) }
            else { try await backend.mailSignInCode(base: base, username: name) }
            mailSent = true
        } catch {
            loginError = SignInRules.message(for: error)
        }
    }

    func logInWithMailedCode() async {
        guard canUseMailedCode, let base else { return }
        let mailed = mailedCode.trimmingCharacters(in: .whitespacesAndNewlines)
        await attempt {
            try await backend.signIn(base: base, main: awayMain, username: name, mailedCode: mailed, twoStep: needCode ? typedCode : nil)
        }
    }

    /// The new password with the mailed code, then the normal sign-in with it (the server
    /// signs nobody in by a reset).
    func resetPassword() async {
        guard canResetPassword, let base else { return }
        if let e = SignInRules.newPasswordError(newPassword, again: again) { loginError = e; return }
        busy = true; loginError = nil
        do {
            try await backend.resetPassword(base: base, username: name, code: mailedCode.trimmingCharacters(in: .whitespacesAndNewlines), password: newPassword)
        } catch {
            busy = false
            loginError = SignInRules.message(for: error)
            return
        }
        busy = false
        let chosen = newPassword
        show(.login)
        password = chosen
        await logIn()
    }

    private var typedCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// One try at signing in. `code_required` is not an error: the page asks for the code.
    private func attempt(_ signIn: () async throws -> Void) async {
        busy = true; loginError = nil
        defer { busy = false }
        do {
            try await signIn()
            signedIn()
        } catch let e where e.apiCode == APIError.Code.codeRequired {
            needCode = true
        } catch {
            loginError = SignInRules.message(for: error)
        }
    }

    private func signedIn() {
        awayMain = nil
        password = ""; code = ""; needCode = false; mailedCode = ""; mailSent = false
        if let pendingHome { backend.setHome(pendingHome, off: false); self.pendingHome = nil }
    }

    // MARK: quick connect

    func renewQuickConnect() {
        quick = .starting
        quickRound += 1
    }

    /// Gets six digits to show, then asks every few seconds whether a signed-in device approved
    /// them, until it did or the digits ran out. The page runs this while it is on screen.
    func runQuickConnect() async {
        guard let base else { return }
        quick = .starting
        let started: StartQuickConnectResponse
        do {
            started = try await backend.startQuickConnect(base: base)
        } catch {
            if !Task.isCancelled { quick = .failed(SignInRules.message(for: error)) }
            return
        }
        quick = .showing(code: started.code)
        let ends = Date(timeIntervalSince1970: started.expiresAt / 1000)
        while now() < ends {
            try? await Task.sleep(for: .seconds(quickPollInterval))
            if Task.isCancelled { return }
            do {
                if try await backend.finishQuickConnect(base: base, main: awayMain, secret: started.secret) {
                    signedIn()
                    return
                }
            } catch let e where e.apiCode == APIError.Code.notFound {
                break
            } catch {
                // Out of reach for a moment: the digits are still good, keep asking.
            }
        }
        if !Task.isCancelled { quick = .expired }
    }

    // MARK: first password

    func savePassword() async {
        guard canSavePassword else { return }
        if let e = SignInRules.newPasswordError(newPassword, again: again) { passwordError = e; return }
        saving = true; passwordError = nil
        defer { saving = false }
        do {
            try await backend.changePassword(current: nil, new: newPassword)
            newPassword = ""; again = ""
        } catch {
            passwordError = SignInRules.message(for: error)
        }
    }
}

/// Pure rules of the sign-in flow (validation, messages, invite links). No UI, no network.
enum SignInRules {
    /// What the server form found wrong, nil when it may probe.
    static func serverFormError(main: String, home: String) -> String? {
        let m = main.trimmingCharacters(in: .whitespacesAndNewlines)
        if m.isEmpty { return L("Enter the address of your Slopify server.") }
        if Address.candidates(m).isEmpty { return L("That server address doesn’t look right. Try something like music.example.com.") }
        let h = home.trimmingCharacters(in: .whitespacesAndNewlines)
        if !h.isEmpty, Address.candidates(h).isEmpty { return L("That home address doesn’t look right. Try something like 192.168.1.10:8080.") }
        return nil
    }

    static func noServerMessage(typed: String) -> String {
        let host = Address.candidates(typed).first.map(hostLabel) ?? typed
        return L("No Slopify server answered at {host}. Check the address, and that the phone can reach it.", ["host": host])
    }

    /// No scheme, no path.
    static func hostLabel(_ url: URL) -> String {
        var s = url.absoluteString
        if let r = s.range(of: "://") { s = String(s[r.upperBound...]) }
        if let slash = s.firstIndex(of: "/") { s = String(s[..<slash]) }
        return s
    }

    static func newPasswordError(_ pw: String, again: String) -> String? {
        if pw.count < 8 { return L("Use 8 characters or more.") }
        if pw != again { return L("The two passwords differ.") }
        return nil
    }

    /// What the page shows for a failed call: the server's own sentence, or "You’re offline".
    static func message(for error: Error) -> String {
        switch error {
        case APIError.offline: return L("You’re offline")
        case APIError.server(let status, _, let message): return message.isEmpty ? "\(status)" : String(message.prefix(180))
        default: return error.localizedDescription
        }
    }

    /// An invite link (`<base>/?invite=<code>`): the server it came from and the code.
    static func invite(from url: URL) -> (base: URL, code: String)? {
        guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let code = c.queryItems?.first(where: { $0.name == "invite" })?.value, !code.isEmpty,
              let scheme = c.scheme, let host = c.host,
              let base = Address.normalise("\(scheme)://\(host)\(c.port.map { ":\($0)" } ?? "")") else { return nil }
        return (base, code)
    }

    /// Six digits as people read them out: "123 456".
    static func spaced(_ code: String) -> String {
        guard code.count == 6 else { return code }
        return code.prefix(3) + " " + code.suffix(3)
    }
}

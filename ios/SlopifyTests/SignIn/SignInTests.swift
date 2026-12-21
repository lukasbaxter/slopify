import XCTest
@testable import Slopify

final class SignInRulesTests: XCTestCase {
    func testServerFormMessages() {
        XCTAssertEqual(SignInRules.serverFormError(main: "  ", home: ""), "Enter the address of your Slopify server.")
        XCTAssertEqual(SignInRules.serverFormError(main: "-bad.com", home: ""), "That server address doesn’t look right. Try something like music.example.com.")
        XCTAssertEqual(SignInRules.serverFormError(main: "music.example.com", home: "ftp://x"), "That home address doesn’t look right. Try something like 192.168.1.10:8080.")
        XCTAssertNil(SignInRules.serverFormError(main: "music.example.com", home: ""))
        XCTAssertNil(SignInRules.serverFormError(main: "music.example.com", home: "192.168.1.10:8080"))
    }

    func testNoServerMessageUsesHostOnly() {
        XCTAssertEqual(SignInRules.noServerMessage(typed: "Music.Example.com/sub/"),
                       "No Slopify server answered at music.example.com. Check the address, and that the phone can reach it.")
        XCTAssertEqual(SignInRules.hostLabel(URL(string: "http://192.168.1.85:8080/x")!), "192.168.1.85:8080")
    }

    func testNewPassword() {
        XCTAssertEqual(SignInRules.newPasswordError("short", again: "short"), "Use 8 characters or more.")
        XCTAssertEqual(SignInRules.newPasswordError("longenough", again: "longenougH"), "The two passwords differ.")
        XCTAssertNil(SignInRules.newPasswordError("longenough", again: "longenough"))
    }

    func testErrorText() {
        XCTAssertEqual(SignInRules.message(for: APIError.server(status: 401, code: "unauthorized", message: "Wrong name or password")), "Wrong name or password")
        XCTAssertEqual(SignInRules.message(for: APIError.server(status: 500, code: "internal", message: "")), "500")
        XCTAssertEqual(SignInRules.message(for: APIError.offline), "You’re offline")
    }

    func testInviteLink() {
        let r = SignInRules.invite(from: URL(string: "https://Music.Example.com:443/?invite=abc123")!)
        XCTAssertEqual(r?.base.absoluteString, "https://music.example.com")
        XCTAssertEqual(r?.code, "abc123")
        XCTAssertEqual(SignInRules.invite(from: URL(string: "http://192.168.1.85:8080/?invite=x")!)?.base.absoluteString, "http://192.168.1.85:8080")
        XCTAssertNil(SignInRules.invite(from: URL(string: "https://music.example.com/?x=1")!))
        XCTAssertNil(SignInRules.invite(from: URL(string: "https://music.example.com/?invite=")!))
    }

    func testQuickConnectDigits() {
        XCTAssertEqual(SignInRules.spaced("012345"), "012 345")
        XCTAssertEqual(SignInRules.spaced("1234"), "1234")
    }
}

@MainActor
private final class SignInFakeBackend: SignInBackend {
    struct SignIn: Equatable { var base: URL; var main: URL?; var username: String; var password: String?; var code: String?; var mailed: String? }

    var answering: Set<String> = []
    var mail = false
    /// Thrown by the next sign-ins, first one first; then they succeed.
    var signInErrors: [Error] = []
    var probes: [(String, TimeInterval)] = []
    var signIns: [SignIn] = []
    var registers: [(URL, String, String)] = []
    var mails: [String] = []
    var forgots: [String] = []
    var resets: [[String]] = []
    var resetError: Error?
    var passwords: [String] = []
    var homes: [URL?] = []
    /// Quick connect: answers of `finish`, first one first (`nil` = 404), and when it runs out.
    var quickStartError: Error?
    var quickAnswers: [Bool?] = []
    var quickExpiresAt: Double = Date().timeIntervalSince1970 * 1000 + 600_000
    var quickAsked = 0

    static let codeRequired = APIError.server(status: 401, code: APIError.Code.codeRequired, message: "A code is needed")
    static let codeWrong = APIError.server(status: 401, code: APIError.Code.codeWrong, message: "That code is not right")

    func probe(_ url: URL, timeout: TimeInterval) async -> Bool {
        probes.append((url.absoluteString, timeout)); return answering.contains(url.absoluteString)
    }
    func signInMethods(base: URL) async throws -> GetSignInMethodsResponse { .init(password: true, passkeys: false, mail: mail) }
    func signIn(base: URL, main: URL?, username: String, password: String, code: String?) async throws {
        signIns.append(SignIn(base: base, main: main, username: username, password: password, code: code))
        if !signInErrors.isEmpty { throw signInErrors.removeFirst() }
    }
    func register(base: URL, main: URL?, invite: String, username: String, password: String) async throws {
        registers.append((base, invite, username))
    }
    func mailSignInCode(base: URL, username: String) async throws { mails.append(username) }
    func signIn(base: URL, main: URL?, username: String, mailedCode: String, twoStep: String?) async throws {
        signIns.append(SignIn(base: base, main: main, username: username, code: twoStep, mailed: mailedCode))
        if !signInErrors.isEmpty { throw signInErrors.removeFirst() }
    }
    func forgotPassword(base: URL, username: String) async throws { forgots.append(username) }
    func resetPassword(base: URL, username: String, code: String, password: String) async throws {
        if let resetError { throw resetError }
        resets.append([username, code, password])
    }
    func startQuickConnect(base: URL) async throws -> StartQuickConnectResponse {
        if let quickStartError { throw quickStartError }
        return .init(code: "012345", secret: "s3cret-s3cret-s3cret-s3cret", expiresAt: quickExpiresAt)
    }
    func finishQuickConnect(base: URL, main: URL?, secret: String) async throws -> Bool {
        quickAsked += 1
        guard !quickAnswers.isEmpty else { return false }
        guard let approved = quickAnswers.removeFirst() else { throw APIError.server(status: 404, code: APIError.Code.notFound, message: "Not found") }
        return approved
    }
    func changePassword(current: String?, new: String) async throws { passwords.append(new) }
    func setHome(_ url: URL?, off: Bool) { homes.append(url) }
}

@MainActor
final class SignInModelTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "SignInModelTests"
    private let server = "https://music.example.com"

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        UserDefaults().removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func make(_ b: SignInFakeBackend) -> SignInModel {
        let m = SignInModel(backend: b, defaults: defaults)
        m.quickPollInterval = 0
        return m
    }

    /// A model on the sign-in form of a remembered server.
    private func atLogin(_ b: SignInFakeBackend) async -> SignInModel {
        defaults.set(server, forKey: SignInModel.rememberKey)
        let m = make(b)
        await m.start()
        return m
    }

    // MARK: server address

    func testStartsOnServerScreenWithNothingRemembered() async {
        let m = make(SignInFakeBackend())
        await m.start()
        XCTAssertEqual(m.stage, .server)
        XCTAssertFalse(m.canCancelServer)
    }

    func testValidationErrorDoesNotProbe() async {
        let b = SignInFakeBackend()
        let m = make(b)
        await m.connect()
        XCTAssertEqual(m.serverError, "Enter the address of your Slopify server.")
        XCTAssertTrue(b.probes.isEmpty)
    }

    func testProbesBothSchemesAndFallsBackToHttp() async {
        let b = SignInFakeBackend(); b.answering = ["http://music.example.com"]
        let m = make(b)
        m.main = "music.example.com"
        await m.connect()
        XCTAssertEqual(Set(b.probes.map(\.0)), ["https://music.example.com", "http://music.example.com"])
        XCTAssertTrue(b.probes.allSatisfy { $0.1 == SignInModel.mainTimeout })
        XCTAssertEqual(m.base?.absoluteString, "http://music.example.com")
        XCTAssertEqual(m.stage, .login)
        XCTAssertEqual(defaults.string(forKey: SignInModel.rememberKey), "http://music.example.com")
    }

    func testGuessWinsWhenBothAnswer() async {
        let b = SignInFakeBackend(); b.answering = ["http://music.example.com", "https://music.example.com"]
        let m = make(b)
        m.main = "music.example.com"
        await m.connect()
        XCTAssertEqual(m.base?.absoluteString, "https://music.example.com")
    }

    func testNothingAnswers() async {
        let b = SignInFakeBackend()
        let m = make(b)
        m.main = "music.example.com"
        await m.connect()
        XCTAssertEqual(m.stage, .server)
        XCTAssertNil(m.base)
        XCTAssertEqual(m.serverError, "No Slopify server answered at music.example.com. Check the address, and that the phone can reach it.")
    }

    func testHomeTypedBesideMainIsSetAfterSignIn() async {
        let b = SignInFakeBackend(); b.answering = ["http://192.168.1.85:8080", "https://music.example.com"]
        let m = make(b)
        m.main = "music.example.com"; m.home = "192.168.1.85:8080"
        await m.connect()
        XCTAssertTrue(b.probes.contains { $0.0 == "http://192.168.1.85:8080" && $0.1 == SignInModel.homeTimeout })
        XCTAssertEqual(m.base?.absoluteString, "https://music.example.com")
        XCTAssertEqual(m.pendingHome?.absoluteString, "http://192.168.1.85:8080")
        m.username = " lukas "; m.password = "pw"
        await m.logIn()
        XCTAssertEqual(b.signIns, [.init(base: URL(string: server)!, main: nil, username: "lukas", password: "pw")])
        XCTAssertEqual(b.homes.map { $0?.absoluteString }, ["http://192.168.1.85:8080"])
        XCTAssertNil(m.pendingHome)
        XCTAssertEqual(m.password, "")
    }

    func testOnlyHomeAnswersSignsInThereAndKeepsMain() async {
        let b = SignInFakeBackend(); b.answering = ["http://192.168.1.85:8080"]
        let m = make(b)
        m.main = "music.example.com"; m.home = "192.168.1.85:8080"
        await m.connect()
        XCTAssertEqual(m.base?.absoluteString, "http://192.168.1.85:8080")
        XCTAssertNil(m.pendingHome)
        XCTAssertEqual(m.main, server)
        m.username = "lukas"; m.password = "pw"
        await m.logIn()
        XCTAssertEqual(b.signIns.first?.base.absoluteString, "http://192.168.1.85:8080")
        XCTAssertEqual(b.signIns.first?.main?.absoluteString, server)
        XCTAssertTrue(b.homes.isEmpty)
    }

    func testRememberedServerSkipsServerScreen() async {
        defaults.set(server, forKey: SignInModel.rememberKey)
        let m = make(SignInFakeBackend())
        XCTAssertEqual(m.main, server)
        await m.start()
        XCTAssertEqual(m.stage, .login)
        XCTAssertTrue(m.canCancelServer)
        m.editServer()
        XCTAssertEqual(m.stage, .server)
        m.cancelServerEdit()
        XCTAssertEqual(m.stage, .login)
    }

    func testMailWaysShowOnlyWhenTheServerSendsMail() async {
        let off = await atLogin(SignInFakeBackend())
        XCTAssertFalse(off.mailOn)
        let b = SignInFakeBackend(); b.mail = true
        let on = await atLogin(b)
        XCTAssertTrue(on.mailOn)
    }

    // MARK: password

    func testLoginNeedsAUsernameAndShowsServerError() async {
        let b = SignInFakeBackend()
        b.signInErrors = [APIError.server(status: 401, code: "unauthorized", message: "Wrong name or password")]
        let m = await atLogin(b)
        XCTAssertFalse(m.canLogIn)
        await m.logIn()
        XCTAssertNil(m.loginError)
        XCTAssertTrue(b.signIns.isEmpty)
        m.username = "lukas"; m.password = "nope"
        XCTAssertTrue(m.canLogIn)
        await m.logIn()
        XCTAssertEqual(m.loginError, "Wrong name or password")
        XCTAssertEqual(m.password, "nope")
        XCTAssertFalse(m.busy)
        m.password = "right"
        await m.logIn()
        XCTAssertNil(m.loginError)
        XCTAssertEqual(b.signIns.count, 2)
    }

    func testTwoStepAsksForTheCodeThenSendsIt() async {
        let b = SignInFakeBackend(); b.signInErrors = [SignInFakeBackend.codeRequired, SignInFakeBackend.codeWrong]
        let m = await atLogin(b)
        m.username = "lukas"; m.password = "pw"
        await m.logIn()
        // The right password of a two-step account: a third field, not an error.
        XCTAssertTrue(m.needCode)
        XCTAssertNil(m.loginError)
        XCTAssertNil(b.signIns[0].code)
        m.code = " 000000 "
        await m.logIn()
        XCTAssertEqual(b.signIns[1].code, "000000")
        XCTAssertEqual(m.loginError, "That code is not right")
        XCTAssertTrue(m.needCode)
        m.code = "123456"
        await m.logIn()
        XCTAssertEqual(b.signIns[2], .init(base: URL(string: server)!, main: nil, username: "lukas", password: "pw", code: "123456"))
        XCTAssertNil(m.loginError)
        XCTAssertFalse(m.needCode)
        XCTAssertEqual(m.code, "")
    }

    func testInviteRegisters() async {
        let b = SignInFakeBackend()
        let m = make(b)
        await m.acceptInvite(URL(string: "https://music.example.com/?invite=code1")!)
        XCTAssertEqual(m.stage, .login)
        XCTAssertEqual(m.invite, "code1")
        m.username = "newbie"; m.password = "longenough"
        await m.logIn()
        XCTAssertEqual(b.registers.first?.0.absoluteString, server)
        XCTAssertEqual(b.registers.first?.1, "code1")
        XCTAssertTrue(b.signIns.isEmpty)
        XCTAssertNil(m.invite)
    }

    // MARK: mailed code

    func testMailedCodeSignsIn() async {
        let b = SignInFakeBackend(); b.mail = true
        let m = await atLogin(b)
        m.showMailCode()
        XCTAssertEqual(m.stage, .mailCode)
        XCTAssertFalse(m.canSendMail)
        m.username = " lukas "
        await m.sendMail()
        XCTAssertEqual(b.mails, ["lukas"])
        XCTAssertTrue(b.forgots.isEmpty)
        XCTAssertTrue(m.mailSent)
        XCTAssertFalse(m.canUseMailedCode)
        m.mailedCode = " ABC123 "
        await m.logInWithMailedCode()
        XCTAssertEqual(b.signIns, [.init(base: URL(string: server)!, main: nil, username: "lukas", code: nil, mailed: "ABC123")])
        XCTAssertNil(m.loginError)
    }

    func testMailedCodeOfATwoStepAccountAsksForTheSecondCode() async {
        let b = SignInFakeBackend(); b.mail = true; b.signInErrors = [SignInFakeBackend.codeRequired]
        let m = await atLogin(b)
        m.showMailCode()
        m.username = "lukas"
        await m.sendMail()
        m.mailedCode = "ABC123"
        await m.logInWithMailedCode()
        XCTAssertTrue(m.needCode)
        XCTAssertNil(m.loginError)
        m.code = "654321"
        await m.logInWithMailedCode()
        XCTAssertEqual(b.signIns.last, .init(base: URL(string: server)!, main: nil, username: "lukas", code: "654321", mailed: "ABC123"))
    }

    func testLeavingAPageForgetsItsCodes() async {
        let b = SignInFakeBackend(); b.mail = true; b.signInErrors = [SignInFakeBackend.codeWrong]
        let m = await atLogin(b)
        m.showMailCode()
        m.username = "lukas"
        await m.sendMail()
        m.mailedCode = "ABC123"
        await m.logInWithMailedCode()
        XCTAssertNotNil(m.loginError)
        m.showLogin()
        XCTAssertEqual(m.stage, .login)
        XCTAssertEqual(m.cameFrom, .mailCode)
        XCTAssertNil(m.loginError)
        XCTAssertFalse(m.mailSent)
        XCTAssertEqual(m.mailedCode, "")
        XCTAssertEqual(m.username, "lukas")
    }

    // MARK: forgotten password

    func testForgotPasswordResetsThenSignsInWithTheNewOne() async {
        let b = SignInFakeBackend(); b.mail = true
        let m = await atLogin(b)
        m.showForgot()
        m.username = "lukas"
        await m.sendMail()
        XCTAssertEqual(b.forgots, ["lukas"])
        XCTAssertTrue(b.mails.isEmpty)
        m.mailedCode = "ABC123"; m.newPassword = "short"; m.again = "short"
        await m.resetPassword()
        XCTAssertEqual(m.loginError, "Use 8 characters or more.")
        XCTAssertTrue(b.resets.isEmpty)
        m.newPassword = "longenough"; m.again = "longenough"
        await m.resetPassword()
        XCTAssertEqual(b.resets, [["lukas", "ABC123", "longenough"]])
        XCTAssertEqual(b.signIns, [.init(base: URL(string: server)!, main: nil, username: "lukas", password: "longenough")])
        XCTAssertEqual(m.stage, .login)
        XCTAssertEqual(m.newPassword, "")
    }

    func testForgotPasswordWrongCodeStaysOnThePage() async {
        let b = SignInFakeBackend(); b.mail = true; b.resetError = SignInFakeBackend.codeWrong
        let m = await atLogin(b)
        m.showForgot()
        m.username = "lukas"
        await m.sendMail()
        m.mailedCode = "ABC123"; m.newPassword = "longenough"; m.again = "longenough"
        await m.resetPassword()
        XCTAssertEqual(m.stage, .forgot)
        XCTAssertEqual(m.loginError, "That code is not right")
        XCTAssertTrue(b.signIns.isEmpty)
        XCTAssertFalse(m.busy)
    }

    // MARK: quick connect

    func testQuickConnectShowsDigitsAndAsksUntilApproved() async {
        let b = SignInFakeBackend(); b.quickAnswers = [false, false, true]
        let m = await atLogin(b)
        m.showQuickConnect()
        XCTAssertEqual(m.stage, .quickConnect)
        XCTAssertEqual(m.quick, .starting)
        await m.runQuickConnect()
        XCTAssertEqual(b.quickAsked, 3)
        XCTAssertEqual(m.quick, .showing(code: "012345"))
    }

    func testQuickConnectRunsOutOn404AndCanBeRenewed() async {
        let b = SignInFakeBackend(); b.quickAnswers = [false, nil]
        let m = await atLogin(b)
        m.showQuickConnect()
        await m.runQuickConnect()
        XCTAssertEqual(m.quick, .expired)
        XCTAssertEqual(b.quickAsked, 2)
        let round = m.quickRound
        m.renewQuickConnect()
        XCTAssertEqual(m.quick, .starting)
        XCTAssertEqual(m.quickRound, round + 1)
    }

    func testQuickConnectStopsAskingWhenTheDigitsAreTooOld() async {
        let b = SignInFakeBackend()
        let m = await atLogin(b)
        var clock = Date()
        m.now = { clock.addTimeInterval(240); return clock }
        m.showQuickConnect()
        await m.runQuickConnect()
        XCTAssertEqual(m.quick, .expired)
        XCTAssertEqual(b.quickAsked, 2)
    }

    func testQuickConnectThatCannotStartSaysWhy() async {
        let b = SignInFakeBackend(); b.quickStartError = APIError.offline
        let m = await atLogin(b)
        m.showQuickConnect()
        await m.runQuickConnect()
        XCTAssertEqual(m.quick, .failed("You’re offline"))
    }

    func testQuickConnectStopsWhenThePageGoes() async {
        let b = SignInFakeBackend()
        let m = await atLogin(b)
        m.quickPollInterval = 30
        m.showQuickConnect()
        let run = Task { await m.runQuickConnect() }
        while m.quick == .starting { await Task.yield() }
        run.cancel()
        await run.value
        XCTAssertEqual(b.quickAsked, 0)
        XCTAssertEqual(m.quick, .showing(code: "012345"))
    }

    // MARK: first password

    func testChangePasswordValidatesFirst() async {
        let b = SignInFakeBackend()
        let m = make(b)
        XCTAssertFalse(m.canSavePassword)
        m.newPassword = "short"; m.again = "short"
        await m.savePassword()
        XCTAssertEqual(m.passwordError, "Use 8 characters or more.")
        m.newPassword = "longenough"; m.again = "different1"
        await m.savePassword()
        XCTAssertEqual(m.passwordError, "The two passwords differ.")
        XCTAssertTrue(b.passwords.isEmpty)
        m.again = "longenough"
        await m.savePassword()
        XCTAssertNil(m.passwordError)
        XCTAssertEqual(b.passwords, ["longenough"])
        XCTAssertEqual(m.newPassword, "")
    }
}

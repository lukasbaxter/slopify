import XCTest

/// The sign-in flow, driven for real against a local server:
///
///     TEST_RUNNER_SLOPIFY_TEST_SERVER=http://127.0.0.1:8111 \
///     TEST_RUNNER_SLOPIFY_TEST_PASSWORD=<the server's ADMIN_PASSWORD> \
///     xcodebuild ... test -only-testing:SlopifyUITests/SignInUITests
///
/// Skipped without them. `SLOPIFY_TEST_USER` names another admin than "admin";
/// `SLOPIFY_TEST_SHOTS` is a folder to put screenshots in. Whoever an earlier run left signed
/// in on the simulator (the Keychain outlives the app) is signed out first.
/// The test ends a sign-in the way another device would ("sign out everywhere else" through
/// the API) and opens the app again: the server does not close the open socket of a sign-in
/// it has ended, so a running app only learns of it at its next call.
final class SignInUITests: XCTestCase {
    private var app: XCUIApplication!
    private var server = ""
    private var admin = "admin"
    private var password = ""
    private var shots: URL?
    /// The file a test mail server appends what it is sent to (`SLOPIFY_TEST_MAILBOX`); the
    /// mail steps run only with it, against a server whose mail goes there.
    private var mailbox: URL?
    private var shotCount = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let s = env["SLOPIFY_TEST_SERVER"], !s.isEmpty, let p = env["SLOPIFY_TEST_PASSWORD"] else {
            throw XCTSkip("no server given (SLOPIFY_TEST_SERVER, SLOPIFY_TEST_PASSWORD)")
        }
        server = s; password = p
        admin = env["SLOPIFY_TEST_USER"] ?? "admin"
        shots = env["SLOPIFY_TEST_SHOTS"].map { URL(fileURLWithPath: $0, isDirectory: true) }
        mailbox = env["SLOPIFY_TEST_MAILBOX"].map { URL(fileURLWithPath: $0) }
        app = XCUIApplication()
        try endLeftovers()
        app.launch()
    }

    override func tearDownWithError() throws {
        guard !server.isEmpty else { return }
        try endLeftovers()
    }

    func testSignInJourney() throws {
        // Server address, typed without a scheme: both are tried, http answers.
        let title = app.staticTexts["Your Slopify server"]
        if title.waitForExistence(timeout: 8) {
            shot("server-empty")
            let field = app.textFields.element(boundBy: 0)
            field.tap()
            field.typeText("not a server\n")
            expect(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'That server address'")).firstMatch, 5)
            shot("server-error")
            clear(field, count: 12)
            field.typeText(server.replacingOccurrences(of: "http://", with: "") + "\n")
        }
        expect(logInButton, 15, "no sign-in form")
        XCTAssertFalse(logInButton.isEnabled, "Log in is live without a username")
        shot("login-empty")

        // Wrong password, then the right one.
        type(username: admin, password: "certainly not the password")
        shot("login-typed")
        logInButton.tap()
        let banner = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'password' AND NOT label IN {'Password'}")).firstMatch
        expect(banner, 10, "no error for a wrong password")
        shot("login-wrong-password")
        let secure = app.secureTextFields.firstMatch
        clear(secure, count: 30)
        secure.typeText(password + "\n")
        expect(library, 30, "sign-in did not reach the shell")
        shot("shell-admin")

        // Signed out from elsewhere: back on the form, the server remembered.
        try signOutEverywhereElse(user: admin, password: password)
        expect(logInButton, 15)
        shot("login-after-sign-out")

        // The server screen again, from the form, and back.
        app.buttons["Server address"].tap()
        expect(app.buttons["Cancel"], 5)
        shot("server-editing")
        app.buttons["Cancel"].tap()
        expect(logInButton, 5)

        // A fresh account must choose a password before anything else.
        let name = Self.freshPrefix + "\(Int(Date().timeIntervalSince1970) % 100_000)"
        let fresh = try createUser(name)
        type(username: name, password: fresh.password)
        logInButton.tap()
        expect(app.staticTexts["Choose a new password"], 15, "no forced password change")
        XCTAssertFalse(library.exists)
        shot("password-change")
        // The page arrives with the keyboard on its first field: no tap.
        let save = app.buttons["Save and continue"]
        XCTAssertFalse(save.isEnabled)
        let fields = app.secureTextFields
        app.typeText("short\n")
        app.typeText("short\n")
        expect(app.staticTexts["Use 8 characters or more."], 5)
        shot("password-change-too-short")
        var chosen = "a-better-password"
        clear(fields.element(boundBy: 0), count: 8)
        fields.element(boundBy: 0).typeText(chosen)
        clear(fields.element(boundBy: 1), count: 8)
        fields.element(boundBy: 1).typeText(chosen)
        shot("password-change-typed")
        save.tap()
        expect(library, 30, "the new password did not open the shell")
        shot("shell-fresh-account")

        // Out, and back in with the chosen password.
        try signOutEverywhereElse(user: name, password: chosen)
        expect(logInButton, 15)
        type(username: name, password: chosen)
        logInButton.tap()
        expect(library, 30, "could not sign back in")
        shot("shell-signed-back-in")
        try signOutEverywhereElse(user: name, password: chosen)
        expect(logInButton, 15)

        // With mail on at the server: a mailed code signs in, and replaces a forgotten password.
        if let mailbox {
            let token = try signInByAPI(user: admin, password: password)
            _ = try call("PUT", "/users/\(fresh.id)/email", token: token, body: ["email": "\(name)@example.org"])
            expect(app.buttons["Log in with a mailed code"], 10, "mail is on, the form does not offer it")
            shot("login-with-mail")
            app.buttons["Log in with a mailed code"].tap()
            expect(app.buttons["Send code"], 5)
            XCTAssertFalse(app.buttons["Send code"].isEnabled)
            shot("mail-code-empty")
            Thread.sleep(forTimeInterval: 0.6)
            app.typeText(name + "\n")
            expect(app.staticTexts["Code from the mail"], 10)
            shot("mail-code-sent")
            app.typeText("000000")
            logInButton.tap()
            expect(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'That code is not right'")).firstMatch, 10)
            shot("mail-code-wrong")
            let codeField = app.textFields.element(boundBy: 1)
            clear(codeField, count: 6)
            codeField.typeText(try mailedCode(in: mailbox))
            logInButton.tap()
            expect(library, 30, "the mailed code did not sign in")
            shot("shell-mailed-code")
            try signOutEverywhereElse(user: name, password: chosen)
            expect(logInButton, 15)

            app.buttons["Forgot your password?"].tap()
            expect(app.buttons["Send code"], 5)
            Thread.sleep(forTimeInterval: 0.6)
            app.typeText(name + "\n")
            expect(app.staticTexts["Code from the mail"], 10)
            app.typeText(try mailedCode(in: mailbox))
            chosen = "another-password"
            fields.element(boundBy: 0).tap()
            fields.element(boundBy: 0).typeText(chosen)
            fields.element(boundBy: 1).tap()
            fields.element(boundBy: 1).typeText(chosen)
            shot("forgot-typed")
            save.tap()
            expect(library, 30, "the new password after a forgotten one did not sign in")
            shot("shell-forgot")
            try signOutEverywhereElse(user: name, password: chosen)
            expect(logInButton, 15)
            // Back from a mail page to the form.
            app.buttons["Forgot your password?"].tap()
            expect(app.buttons["Send code"], 5)
            shot("forgot-empty")
            app.buttons["Back"].tap()
            expect(logInButton, 5)
        }

        // Quick connect: this phone shows six digits, a signed-in device (here: the API) lets it in.
        app.buttons["Quick Connect"].tap()
        let digits = app.staticTexts["quickConnect.code"]
        expect(digits, 10, "no quick connect digits")
        shot("quick-connect")
        let code = digits.label.filter(\.isNumber)
        XCTAssertEqual(code.count, 6)
        let token = try signInByAPI(user: admin, password: password)
        _ = try call("POST", "/auth/quick-connect/\(code)/approve", token: token)
        expect(library, 30, "approved quick connect did not sign in")
        shot("shell-quick-connect")
        try signOutEverywhereElse(user: admin, password: password)
        expect(logInButton, 15)
    }

    // MARK: the app

    private var logInButton: XCUIElement { app.buttons["Log in"] }
    private var library: XCUIElement { app.buttons["Your Library"] }

    private func type(username: String, password: String) {
        let user = app.textFields.element(boundBy: 0)
        clear(user, count: 30)
        user.typeText(username)
        let secure = app.secureTextFields.firstMatch
        clear(secure, count: 30)
        secure.typeText(password)
    }

    /// Puts the caret at the end of the field and deletes backwards.
    private func clear(_ field: XCUIElement, count: Int) {
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: count))
    }

    /// Waits for `element`; a miss leaves a picture of what was there instead.
    private func expect(_ element: XCUIElement, _ timeout: TimeInterval, _ message: String = "", line: UInt = #line) {
        if element.waitForExistence(timeout: timeout) { return }
        shot("missing")
        XCTFail("\(element) did not show. \(message)", line: line)
    }

    private func shot(_ name: String) {
        // Let a keyboard or a page settle first.
        Thread.sleep(forTimeInterval: 0.6)
        shotCount += 1
        let file = String(format: "%02d-%@", shotCount, name)
        let image = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: image)
        attachment.name = file
        attachment.lifetime = .keepAlways
        add(attachment)
        if let shots {
            try? FileManager.default.createDirectory(at: shots, withIntermediateDirectories: true)
            try? image.pngRepresentation.write(to: shots.appendingPathComponent(file + ".png"))
        }
    }

    // MARK: the server, as another device

    private func signOutEverywhereElse(user: String, password: String) throws {
        let token = try signInByAPI(user: user, password: password)
        _ = try call("POST", "/auth/devices/revoke-others", token: token)
        app.terminate()
        app.launch()
    }

    private static let freshPrefix = "uitest-fresh-"

    /// Removes the accounts this test made and ends every sign-in of the admin but this one's.
    private func endLeftovers() throws {
        let token = try signInByAPI(user: admin, password: password)
        for user in try callList("/users", token: token) {
            guard let id = user["id"] as? String, let name = user["name"] as? String, name.hasPrefix(Self.freshPrefix) else { continue }
            _ = try call("DELETE", "/users/\(id)", token: token)
        }
        _ = try call("POST", "/auth/devices/revoke-others", token: token)
        _ = try call("POST", "/auth/logout", token: token)
    }

    private func signInByAPI(user: String, password: String) throws -> String {
        let answer = try call("POST", "/auth/login", body: ["username": user, "password": password, "device": "UI test", "kind": "web"])
        return try XCTUnwrap(answer["token"] as? String)
    }

    /// Makes an account as the admin; answers its id and temporary password.
    private func createUser(_ name: String) throws -> (id: String, password: String) {
        let token = try signInByAPI(user: admin, password: password)
        let answer = try call("POST", "/users", token: token, body: ["name": name])
        let id = try XCTUnwrap((answer["user"] as? [String: Any])?["id"] as? String)
        return (id, try XCTUnwrap(answer["temporaryPassword"] as? String, "no temporary password in \(answer)"))
    }

    /// The code of the newest mail ("123456 is your … code").
    private func mailedCode(in mailbox: URL) throws -> String {
        let pattern = try NSRegularExpression(pattern: #"Subject: (\d{6}) is your"#)
        for _ in 0..<20 {
            let text = (try? String(contentsOf: mailbox, encoding: .utf8)) ?? ""
            if let last = pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).last,
               let range = Range(last.range(at: 1), in: text) { return String(text[range]) }
            Thread.sleep(forTimeInterval: 0.5)
        }
        throw XCTSkip("no code in the mailbox")
    }

    private func callList(_ path: String, token: String) throws -> [[String: Any]] {
        try request("GET", path, token: token, body: nil) as? [[String: Any]] ?? []
    }

    private func call(_ method: String, _ path: String, token: String? = nil, body: [String: Any]? = nil) throws -> [String: Any] {
        try request(method, path, token: token, body: body) as? [String: Any] ?? [:]
    }

    private func request(_ method: String, _ path: String, token: String?, body: [String: Any]?) throws -> Any {
        var request = URLRequest(url: try XCTUnwrap(URL(string: server + "/api/v1" + path)))
        request.httpMethod = method
        request.setValue("ui-test", forHTTPHeaderField: "x-device-id")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        var result: Result<Any, Error> = .success([String: Any]())
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { data, response, error in
            defer { done.signal() }
            if let error { result = .failure(error); return }
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } ?? [String: Any]()
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if !(200..<300).contains(status) {
                result = .failure(NSError(domain: "SignInUITests", code: status, userInfo: [NSLocalizedDescriptionKey: "\(method) \(path): \(status) \(json)"]))
            } else {
                result = .success(json)
            }
        }.resume()
        done.wait()
        return try result.get()
    }
}

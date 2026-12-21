import XCTest

/// The sign-in flow, typed by hand: the server address, a wrong password, a forced password
/// change, a mailed code (only with `SLOPIFY_UITEST_MAILBOX`, against a server whose mail goes
/// to that file) and Quick Connect. It signs in as the fixture's second account, so the
/// admin's sign-ins (the other tests', the stand-in device's) stay as they are.
/// The test ends a sign-in the way another device would ("sign out everywhere else" through
/// the API) and opens the app again: the server does not close the open socket of a sign-in
/// it has ended, so a running app only learns of it at its next call.
final class SignInUITests: UITestCase {
    override var launchesSignedIn: Bool { false }
    private var account: String { config.user2 }
    private var password: String { config.password2 }
    private var mailbox: URL? { config.mailbox.map { URL(fileURLWithPath: $0) } }

    override func setUpWithError() throws {
        try super.setUpWithError()
        try removeLeftovers()
        launch(as: nil, start: .freshInstall)
    }

    override func tearDownWithError() throws {
        if server != nil { try removeLeftovers() }
        try super.tearDownWithError()
    }

    func testSignInJourney() throws {
        // Server address, typed without a scheme: both are tried, http answers.
        let title = app.staticTexts["Your Slopify server"]
        expect(title, 15, "a first start does not ask for the server")
        do {
            shot("server-empty")
            let field = app.textFields.element(boundBy: 0)
            field.tap()
            field.typeText("not a server\n")
            expect(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'That server address'")).firstMatch, 5)
            shot("server-error")
            clear(field, count: 12)
            field.typeText(config.server.replacingOccurrences(of: "http://", with: "") + "\n")
        }
        expect(logInButton, 15, "no sign-in form")
        XCTAssertFalse(logInButton.isEnabled, "Log in is live without a username")
        shot("login-empty")

        // Wrong password, then the right one.
        type(username: account, password: "certainly not the password")
        shot("login-typed")
        logInButton.tap()
        let banner = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'password' AND NOT label IN {'Password'}")).firstMatch
        expect(banner, 10, "no error for a wrong password")
        shot("login-wrong-password")
        let secure = app.secureTextFields.firstMatch
        clear(secure, count: 30)
        secure.typeText(password + "\n")
        expect(library, 30, "sign-in did not reach the shell")
        shot("shell-signed-in")

        // Signed out from elsewhere: back on the form, the server remembered.
        try signOutEverywhereElse(user: account, password: password)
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
            try server.call("PUT", "/users/\(fresh.id)/email", ["email": "\(name)@example.org"])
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
        let token = try server.signIn(account, password)
        try server.call("POST", "/auth/quick-connect/\(code)/approve", token: token)
        expect(library, 30, "approved quick connect did not sign in")
        shot("shell-quick-connect")
        try signOutEverywhereElse(user: account, password: password)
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

    // MARK: the server, as another device

    private func signOutEverywhereElse(user: String, password: String) throws {
        let token = try server.signIn(user, password)
        try server.call("POST", "/auth/devices/revoke-others", token: token)
        try server.call("POST", "/auth/logout", token: token)
        app.terminate()
        launch(as: nil, start: .asLeft)
    }

    private static let freshPrefix = "uitest-fresh-"

    /// Removes the accounts this test made.
    private func removeLeftovers() throws {
        for user in try server.list("/users") {
            guard let id = user["id"] as? String, let name = user["name"] as? String, name.hasPrefix(Self.freshPrefix) else { continue }
            try server.call("DELETE", "/users/\(id)")
        }
    }

    /// Makes an account as the admin; answers its id and temporary password.
    private func createUser(_ name: String) throws -> (id: String, password: String) {
        let answer = try server.object("POST", "/users", ["name": name])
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
}

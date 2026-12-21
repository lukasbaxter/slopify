import SwiftUI

/// The pages behind a Settings row, and Quick Connect: each under the Settings bar with the
/// larger back chevron, like Scrobbling.
struct AccountSettingsPageView: View {
    let page: AppRoute.SettingsPage

    var body: some View {
        AccountSettingsScaffold(title: title, chevron: 22, topPadding: 8) {
            switch page {
            case .account: AccountEmailSection(); AccountPasswordSection()
            case .security: AccountTwoStepSection(); AccountDevicesSection()
            case .shares: AccountSharesSection()
            case .server: AccountServerSection()
            case .logs: AccountLogsSection()
            case .quickConnect: AccountQuickConnectSection()
            }
        }
    }

    private var title: String {
        switch page {
        case .account: L("Email and password")
        case .security: L("Sign-in and security")
        case .shares: L("Shared links")
        case .server: L("Server address")
        case .logs: L("Logs")
        case .quickConnect: L("Quick Connect")
        }
    }
}

// MARK: - Email and password

/// The account's email address: a new one is saved once the code mailed to it is typed here.
struct AccountEmailSection: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var runner = AccountRunner()
    @State private var email = ""
    @State private var password = ""
    @State private var pending: String?
    @State private var code = ""
    @FocusState private var focus: Field?

    enum Field: Hashable { case email, password, code }

    var body: some View {
        let current = account.user?.email
        AccountSettingsHeading(L("Email")).padding(.bottom, current == nil ? 8 : 0)
        if let current { AccountSettingsCaption(L("Your address is {email}.", ["email": current])) }
        if let pending {
            AccountField(label: L("Code"), focused: focus == .code) {
                TextField("", text: $code)
                    .keyboardType(.numberPad).textContentType(.oneTimeCode)
                    .focused($focus, equals: .code)
                    .accessibilityIdentifier("email.code")
            }
            AccountSettingsCaption(L("Mailed to {email}. Your address changes once the code is confirmed.", ["email": pending]))
            AccountSaveButton(title: L("Confirm"), enabled: !runner.busy && code.trimmingCharacters(in: .whitespaces).count >= 6) { confirm() }
            AccountTextButton(title: L("Cancel")) { self.pending = nil; code = "" }
        } else {
            AccountField(label: current != nil ? L("New email address") : L("Email address"), focused: focus == .email) {
                TextField("", text: $email, prompt: Text(verbatim: "name@example.com").foregroundColor(theme.fgFaint))
                    .keyboardType(.emailAddress).textContentType(.emailAddress)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($focus, equals: .email)
                    .submitLabel(.next).onSubmit { focus = .password }
                    .accessibilityIdentifier("email.address")
            }
            AccountField(label: L("Password"), focused: focus == .password) {
                SecureField("", text: $password)
                    .textContentType(.password)
                    .focused($focus, equals: .password)
                    .accessibilityIdentifier("email.password")
            }
            AccountSaveButton(title: L("Send code"), enabled: !runner.busy && !email.trimmingCharacters(in: .whitespaces).isEmpty && !password.isEmpty) { send() }
            if current != nil {
                AccountTextButton(title: L("Remove address")) { remove() }.disabled(runner.busy || password.isEmpty)
            }
        }
    }

    private func send() {
        focus = nil
        let api = account.api, address = email.trimmingCharacters(in: .whitespaces), pw = password
        runner.run(L("Could not change the email address")) {
            pending = try await api.call(Routes.setEmail, body: SetEmailBody(email: address, password: pw)).pending
            password = ""
        }
    }

    private func confirm() {
        focus = nil
        let api = account.api, typed = code.trimmingCharacters(in: .whitespaces)
        runner.run(L("Could not confirm the email address"), done: L("Email address saved")) {
            account.took(try await api.call(Routes.confirmEmail, body: ConfirmEmailBody(code: typed)))
            pending = nil; code = ""; email = ""
        }
    }

    private func remove() {
        focus = nil
        let api = account.api, pw = password
        runner.run(L("Could not remove the email address"), done: L("Email address removed")) {
            _ = try await api.call(Routes.setEmail, body: SetEmailBody(email: nil, password: pw))
            account.took(try await api.call(Routes.me))
            password = ""
        }
    }
}

struct AccountPasswordSection: View {
    @Environment(Account.self) private var account
    @State private var runner = AccountRunner()
    @State private var current = ""
    @State private var new = ""
    @State private var again = ""
    @FocusState private var focus: Field?

    enum Field: Hashable { case current, new, again }

    var body: some View {
        AccountSettingsHeading(L("Password")).padding(.bottom, 8)
        AccountField(label: L("Current password"), focused: focus == .current) {
            SecureField("", text: $current).textContentType(.password)
                .focused($focus, equals: .current).submitLabel(.next).onSubmit { focus = .new }
                .accessibilityIdentifier("password.current")
        }
        AccountField(label: L("New password"), focused: focus == .new) {
            SecureField("", text: $new).textContentType(.newPassword)
                .focused($focus, equals: .new).submitLabel(.next).onSubmit { focus = .again }
                .accessibilityIdentifier("password.new")
        }
        AccountField(label: L("Again"), focused: focus == .again) {
            SecureField("", text: $again).textContentType(.newPassword)
                .focused($focus, equals: .again).submitLabel(.done).onSubmit { focus = nil }
                .accessibilityIdentifier("password.again")
        }
        AccountSaveButton(title: L("Change password"), enabled: !runner.busy && !current.isEmpty && !new.isEmpty && !again.isEmpty) { submit() }
        AccountSettingsCaption(L("Every other device is signed out."))
    }

    private func submit() {
        focus = nil
        if let problem = AccountSettingsLogic.passwordProblem(new: new, again: again) {
            ToastCenter.shared.show(problem)
            return
        }
        let was = current, next = new
        runner.run(L("Could not change the password"), done: L("Password changed")) {
            try await account.changePassword(current: was, new: next)
            current = ""; new = ""; again = ""
        }
    }
}

// MARK: - Sign-in and security

/// Two-step sign-in: a code from an authenticator app on top of the password.
struct AccountTwoStepSection: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL
    @State private var runner = AccountRunner()
    @State private var state: GetTwoStepResponse?
    @State private var password = ""
    @State private var code = ""
    @State private var setup: StartTwoStepResponse?
    /// Recovery codes are shown once, when they are made.
    @State private var codes: [String]?
    @FocusState private var focus: Field?

    enum Field: Hashable { case password, code }

    var body: some View {
        AccountSettingsHeading(L("Two-step sign-in"))
        Group {
            if let codes { recovery(codes) }
            else if let setup { confirm(setup) }
            else if state?.enabled == true { on }
            else { off }
        }
        .task { await reload() }
    }

    @ViewBuilder
    private var off: some View {
        AccountSettingsCaption(L("Off. Turn it on and signing in takes a code from an authenticator app as well as your password."))
        passwordField
        AccountSaveButton(title: L("Set up"), enabled: !runner.busy && !password.isEmpty && state != nil) {
            focus = nil
            let api = account.api, pw = password
            runner.run(L("Could not start")) {
                setup = try await api.call(Routes.startTwoStep, body: StartTwoStepBody(password: pw))
                clear()
            }
        }
    }

    @ViewBuilder
    private func confirm(_ setup: StartTwoStepResponse) -> some View {
        AccountSettingsCaption(L("Add this key to your authenticator app, then type the code the app shows."))
        if let qr = AccountQRCode.image(setup.uri) {
            Image(uiImage: qr).interpolation(.none).resizable()
                .frame(width: 168, height: 168)
                .padding(8).background(Color.white, in: RoundedRectangle(cornerRadius: 4))
                .frame(maxWidth: .infinity)
                .padding(.bottom, 16)
                .accessibilityLabel(L("Key"))
        }
        VStack(alignment: .leading, spacing: 8) {
            Text(L("Key")).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
            Text(setup.secret)
                .font(.system(size: 15, design: .monospaced)).foregroundStyle(theme.fg)
                .textSelection(.enabled)
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.chip, in: RoundedRectangle(cornerRadius: 4))
                .accessibilityIdentifier("twostep.secret")
        }
        .padding(.bottom, 12)
        HStack(spacing: 8) {
            AccountPill(L("Copy")) { UIPasteboard.general.string = setup.secret; ToastCenter.shared.show(L("Copied")) }
            if let url = URL(string: setup.uri) {
                AccountPill(L("Open in an authenticator app")) { openURL(url) }
            }
        }
        .padding(.bottom, 16)
        codeField
        AccountSettingsCaption(L("Nothing changes until a code from the app is confirmed."))
        AccountSaveButton(title: L("Turn on"), enabled: !runner.busy && code.trimmingCharacters(in: .whitespaces).count >= 6) {
            focus = nil
            let api = account.api, typed = code.trimmingCharacters(in: .whitespaces)
            runner.run(L("Could not turn on two-step sign-in"), done: L("Two-step sign-in is on")) {
                codes = try await api.call(Routes.enableTwoStep, body: EnableTwoStepBody(code: typed)).recoveryCodes
                self.setup = nil; clear()
                await changed()
            }
        }
        AccountTextButton(title: L("Cancel")) { self.setup = nil; clear() }
    }

    @ViewBuilder
    private var on: some View {
        let left = state?.recoveryCodesLeft ?? 0
        AccountSettingsCaption(L("On. Signing in takes your password and a code from your authenticator app.") + " "
            + (left == 1 ? L("1 recovery code left.") : L("{n} recovery codes left.", ["n": left])))
        passwordField
        codeField
        AccountSettingsCaption(L("From your authenticator app, or a recovery code. Only needed to turn it off."))
        HStack(spacing: 8) {
            AccountPill(L("New recovery codes")) {
                focus = nil
                let api = account.api, pw = password
                runner.run(L("Could not make new recovery codes")) {
                    codes = try await api.call(Routes.newRecoveryCodes, body: NewRecoveryCodesBody(password: pw)).recoveryCodes
                    clear()
                    await reload()
                }
            }
            .disabled(runner.busy || password.isEmpty)
            AccountPill(L("Turn off")) {
                focus = nil
                let api = account.api, pw = password, typed = code.trimmingCharacters(in: .whitespaces)
                runner.run(L("Could not turn off two-step sign-in"), done: L("Two-step sign-in is off")) {
                    _ = try await api.call(Routes.disableTwoStep, body: DisableTwoStepBody(password: pw, code: typed))
                    clear()
                    await changed()
                }
            }
            .disabled(runner.busy || password.isEmpty || code.trimmingCharacters(in: .whitespaces).count < 6)
        }
        .padding(.bottom, 16)
    }

    @ViewBuilder
    private func recovery(_ codes: [String]) -> some View {
        AccountSettingsCaption(L("Keep these recovery codes somewhere safe. Each one works once in place of a code, for when you do not have your phone. They are shown only now."))
        Text(codes.joined(separator: "\n"))
            .font(.system(size: 15, design: .monospaced)).foregroundStyle(theme.fg)
            .textSelection(.enabled)
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(theme.chip, in: RoundedRectangle(cornerRadius: 4))
            .padding(.bottom, 12)
            .accessibilityIdentifier("twostep.recovery")
        AccountPill(L("Copy")) { UIPasteboard.general.string = codes.joined(separator: "\n"); ToastCenter.shared.show(L("Copied")) }
        AccountSaveButton(title: L("Done")) { self.codes = nil }
    }

    private var passwordField: some View {
        AccountField(label: L("Password"), focused: focus == .password) {
            SecureField("", text: $password).textContentType(.password)
                .focused($focus, equals: .password)
                .accessibilityIdentifier("twostep.password")
        }
    }

    private var codeField: some View {
        AccountField(label: L("Code"), focused: focus == .code) {
            TextField("", text: $code)
                .keyboardType(.numbersAndPunctuation).textContentType(.oneTimeCode)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .focused($focus, equals: .code)
                .accessibilityIdentifier("twostep.code")
        }
    }

    private func clear() { password = ""; code = "" }
    private func reload() async { if let s = try? await account.api.call(Routes.twoStep) { state = s } }
    /// On or off changed: the account says so too (the Settings row reads it).
    private func changed() async {
        await reload()
        await account.refreshAfterSignIn()
    }
}

/// A QR code of some text (the authenticator key, for scanning with another device).
enum AccountQRCode {
    static func image(_ text: String) -> UIImage? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(text.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let out = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// Where the account is signed in; any of them but this one can be signed out from here.
struct AccountDevicesSection: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var runner = AccountRunner()
    @State private var list: [Device]?
    @State private var confirm: ConfirmDialog?

    var body: some View {
        AccountSettingsHeading(L("Devices")).padding(.bottom, 4)
        VStack(alignment: .leading, spacing: 0) {
            if let list {
                let now = Timestamp.now
                ForEach(list) { d in row(d, now: now) }
                AccountPill(L("Sign out everywhere else")) {
                    confirm = ConfirmDialog(message: L("Sign out everywhere except here?"), confirm: L("Sign out"), destructive: true) {
                        let api = account.api
                        runner.run(L("Could not sign out"), done: L("Signed out everywhere else")) {
                            _ = try await api.call(Routes.revokeOtherDevices)
                            await reload()
                        }
                    }
                }
                .disabled(runner.busy || !list.contains { !$0.current })
                .padding(.top, 16)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .confirmDialog($confirm)
        .task { await reload() }
    }

    private func row(_ d: Device, now: Double) -> some View {
        let title = AccountSettingsLogic.deviceTitle(d)
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 16)).foregroundStyle(theme.fg).lineLimit(1)
                Text(AccountSettingsLogic.deviceLine(d, now: now)).font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if !d.current {
                AccountPill(L("Sign out")) {
                    let api = account.api
                    runner.run(L("Could not sign it out"), done: L("{name} signed out", ["name": title])) {
                        _ = try await api.call(Routes.revokeDevice, params: .init(id: d.id))
                        await reload()
                    }
                }
                .disabled(runner.busy)
            }
        }
        .padding(.vertical, 8)
        .frame(minHeight: 56)
    }

    private func reload() async { if let got = try? await account.api.call(Routes.devices) { list = got } }
}

// MARK: - Shared links

/// The account's public links: what each one shares and until when. A link can be copied or
/// ended here.
struct AccountSharesSection: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var runner = AccountRunner()
    @State private var list: [Share]?
    @State private var confirm: ConfirmDialog?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let list {
                if list.isEmpty {
                    AccountSettingsCaption(L("No links yet. Make one with Share on a song, an album or a playlist."))
                }
                let now = Timestamp.now
                ForEach(list) { s in row(s, now: now) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .confirmDialog($confirm)
        .task { await reload() }
    }

    private func row(_ s: Share, now: Double) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                CoverImage(.art(s.art), size: 48, shape: .rounded(Radius.art), placeholder: .chip)
                    .frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 2) {
                    Text(s.title ?? L("No longer in the library")).font(.system(size: 16)).foregroundStyle(theme.fg).lineLimit(1)
                    Text(AccountSettingsLogic.shareLine(s, now: now, locale: Localizer.shared.locale))
                        .font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
            HStack(spacing: 8) {
                AccountPill(L("Copy link")) {
                    guard let url = AccountSettingsLogic.shareURL(s, main: account.saved?.main) else { return }
                    UIPasteboard.general.string = url.absoluteString
                    ToastCenter.shared.show(L("Link copied"))
                }
                AccountPill(L("End link")) {
                    confirm = ConfirmDialog(message: L("End the link to \"{name}\"? It stops working at once, also for anyone listening.",
                                                       ["name": s.title ?? L("something no longer in the library")]),
                                            confirm: L("End link"), destructive: true) {
                        let api = account.api
                        runner.run(L("Could not end the link"), done: L("Link ended")) {
                            _ = try await api.call(Routes.deleteShare, params: .init(id: s.id))
                            await reload()
                        }
                    }
                }
                .disabled(runner.busy)
            }
            .padding(.leading, 60)
        }
        .padding(.vertical, 8)
    }

    private func reload() async { if let got = try? await account.api.call(Routes.shares) { list = got } }
}

// MARK: - Server address

/// The address the account signed in at, and the one to use at home: on the home network the
/// app streams straight from it and switches by itself when the phone leaves.
struct AccountServerSection: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var home = ""
    @State private var loaded = false
    @State private var busy = false
    @FocusState private var focused: Bool

    var body: some View {
        let saved = account.saved
        VStack(alignment: .leading, spacing: 8) {
            Text(L("Server address")).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
            Text(AccountSettingsLogic.host(saved?.main))
                .font(.system(size: 16)).foregroundStyle(theme.fgSub)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        }
        .padding(.bottom, 16)
        .onAppear {
            guard !loaded else { return }
            loaded = true
            home = AccountSettingsLogic.host(saved?.home)
        }
        AccountField(label: L("Home network address"), focused: focused) {
            TextField("", text: $home, prompt: Text(verbatim: "192.168.1.10:8080").foregroundColor(theme.fgFaint))
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                .focused($focused)
                .submitLabel(.done).onSubmit { save() }
                .accessibilityIdentifier("server.home")
        }
        AccountSaveButton(title: L("Save"), enabled: !busy && home.trimmingCharacters(in: .whitespaces) != AccountSettingsLogic.host(saved?.home)) { save() }
        AccountSettingsCaption(status(saved))
        if saved?.homeAuto != true {
            AccountTextButton(title: L("Find it for me")) {
                focused = false
                account.setHome(nil, off: false)
                Task {
                    await account.refreshAfterSignIn()
                    home = AccountSettingsLogic.host(account.saved?.home)
                }
            }
        }
    }

    private func status(_ saved: Account.Saved?) -> String {
        let using = account.onHome ? L("Using the home address now.") : L("Using the server address now.")
        return saved?.homeAuto == true && saved?.home != nil ? L("Found by the app.") + " " + using : using
    }

    private func save() {
        focused = false
        switch AccountSettingsLogic.homeAddress(home) {
        case .off:
            account.setHome(nil, off: true)
            ToastCenter.shared.show(L("Saved"))
        case .invalid:
            ToastCenter.shared.show(L("That home address doesn’t look right. Try something like 192.168.1.10:8080."), seconds: 4)
        case .address:
            busy = true
            Task {
                defer { busy = false }
                // Either scheme may be the one that answers when none was typed.
                if let url = await account.findServer(home, timeout: Account.homeProbeTimeout) {
                    account.setHome(url, off: false)
                    home = AccountSettingsLogic.host(url.absoluteString)
                    ToastCenter.shared.show(L("Saved"))
                } else {
                    ToastCenter.shared.show(L("No Slopify server answered at {host}. Check the address, and that the phone can reach it.",
                                              ["host": home.trimmingCharacters(in: .whitespaces)]), seconds: 5)
                }
            }
        }
    }
}

// MARK: - Quick Connect

/// Letting a new device in by the six digits it shows.
struct AccountQuickConnectSection: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var runner = AccountRunner()
    @State private var code = ""
    @State private var found: Found?
    @FocusState private var focused: Bool

    struct Found: Equatable { var device: QuickConnectDevice; var code: String }

    var body: some View {
        let digits = AccountSettingsLogic.digits(code)
        AccountSettingsCaption(L("A TV or another device shows six digits when it asks to be let in. Type them here to sign it in to your account, no password needed there."))
        if let found {
            AccountSettingsCaption(L("{device} ({kind}), calling from {address}. Let it in?", [
                "device": found.device.device.isEmpty ? L("A device") : found.device.device,
                "kind": AccountSettingsLogic.kindName(found.device.kind), "address": found.device.address,
            ]))
            AccountSaveButton(title: L("Let it in"), enabled: !runner.busy) {
                let api = account.api, name = found.device.device.isEmpty ? L("The device") : found.device.device
                runner.run(L("Could not let it in"), done: L("{name} is signed in", ["name": name])) {
                    _ = try await api.call(Routes.approveQuickConnect, params: .init(code: found.code))
                    self.found = nil; code = ""
                }
            }
            AccountTextButton(title: L("Cancel")) { self.found = nil }
        } else {
            AccountField(label: L("Code"), focused: focused) {
                TextField("", text: $code, prompt: Text(verbatim: "000000").foregroundColor(theme.fgFaint))
                    .keyboardType(.numberPad)
                    .focused($focused)
                    .accessibilityIdentifier("quickconnect.code")
            }
            AccountSaveButton(title: L("Continue"), enabled: !runner.busy && digits.count >= 6) {
                focused = false
                let api = account.api
                runner.run(L("Could not find that code")) {
                    found = Found(device: try await api.call(Routes.lookQuickConnect, params: .init(code: digits)), code: digits)
                }
            }
        }
    }
}

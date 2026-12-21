import SwiftUI

/// The two pages a mailed code opens, in the sign-in page style: signing in with the code in
/// place of the password, and choosing a new password after forgetting the old one. Both ask
/// for the username first, then for the code that was mailed.
struct MailCodeForm: View {
    @Bindable var model: SignInModel
    /// Forgotten password: the code comes with a new password.
    let forgot: Bool
    @FocusState private var focus: Field?

    private enum Field { case username, mailed, code, new, again }

    var body: some View {
        LoginPage {
            LoginHeading(title: forgot ? L("Choose a new password") : L("Log in with a mailed code"), subtitle: subtitle)
            LoginLabeled(title: L("Username or email")) {
                TextField("", text: $model.username)
                    .textFieldStyle(LoginFieldStyle(focused: focus == .username))
                    .focused($focus, equals: .username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(model.mailSent ? .next : .go)
                    .onSubmit { if model.mailSent { focus = .mailed } else { submit() } }
            }
            if model.mailSent {
                LoginLabeled(title: L("Code from the mail")) {
                    TextField("", text: $model.mailedCode)
                        .textFieldStyle(LoginFieldStyle(focused: focus == .mailed))
                        .focused($focus, equals: .mailed)
                        .textContentType(.oneTimeCode)
                        // Six digits. The number pad has no Go key: the button sends.
                        .keyboardType(.numberPad)
                }
                if forgot {
                    LoginLabeled(title: L("New password")) {
                        SecureField("", text: $model.newPassword)
                            .textFieldStyle(LoginFieldStyle(focused: focus == .new))
                            .focused($focus, equals: .new)
                            .textContentType(.newPassword)
                            .submitLabel(.next)
                            .onSubmit { focus = .again }
                    }
                    LoginLabeled(title: L("Again")) {
                        SecureField("", text: $model.again)
                            .textFieldStyle(LoginFieldStyle(focused: focus == .again))
                            .focused($focus, equals: .again)
                            .textContentType(.newPassword)
                            .submitLabel(.go)
                            .onSubmit(submit)
                    }
                }
                if model.needCode {
                    LoginLabeled(title: L("Code")) {
                        TextField("", text: $model.code)
                            .textFieldStyle(LoginFieldStyle(focused: focus == .code))
                            .focused($focus, equals: .code)
                            .textContentType(.oneTimeCode)
                            .keyboardType(.asciiCapable)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(submit)
                        LoginHint(text: L("From your authenticator app, or a recovery code."))
                    }
                }
            }
            if let e = model.loginError { ErrorBanner(message: e) }
            LoginButton(title: buttonTitle, enabled: canSubmit, action: submit)
            if model.mailSent {
                LoginLink(title: L("Send another code"), enabled: model.canSendMail) { Task { await model.sendMail() } }
            }
            LoginLink(title: L("Back"), enabled: !model.busy) { model.showLogin() }
        }
        .focusOnArrival(afterKeyboard: true) { focus = .username }
        .onChange(of: model.mailSent) { _, sent in if sent { focus = .mailed } }
        .onChange(of: model.needCode) { _, need in if need { focus = .code } }
    }

    private var subtitle: String {
        if model.mailSent { return L("If that account has an email address, a code is on its way to it.") }
        return forgot ? L("Slopify mails you a code to choose a new password with.") : L("Slopify mails you a code to log in with.")
    }

    private var canSubmit: Bool {
        if !model.mailSent { return model.canSendMail }
        return forgot ? model.canResetPassword : model.canUseMailedCode
    }

    private var buttonTitle: String {
        if !model.mailSent { return model.busy ? L("Sending…") : L("Send code") }
        if forgot { return model.busy ? L("Saving…") : L("Save and continue") }
        return model.busy ? L("Logging in…") : L("Log in")
    }

    private func submit() {
        guard canSubmit else { return }
        Task {
            if !model.mailSent { await model.sendMail() }
            else if forgot { await model.resetPassword() }
            else { await model.logInWithMailedCode() }
        }
    }
}

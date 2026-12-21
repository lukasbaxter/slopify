import SwiftUI

/// Sign-in form. With an invite code it is the sign-up form; an account with two-step sign-in
/// gets a third field once its password was right.
struct LoginForm: View {
    @Bindable var model: SignInModel
    @FocusState private var focus: Field?
    @Environment(\.theme) private var theme

    private enum Field { case username, password, code }

    var body: some View {
        LoginPage {
            LoginHeading(title: "Slopify", subtitle: L("Your library, on any speaker in the house."))
            LoginLabeled(title: L("Username or email")) {
                TextField("", text: $model.username)
                    .textFieldStyle(LoginFieldStyle(focused: focus == .username))
                    .focused($focus, equals: .username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.next)
                    .onSubmit { focus = .password }
            }
            LoginLabeled(title: L("Password")) {
                SecureField("", text: $model.password)
                    .textFieldStyle(LoginFieldStyle(focused: focus == .password))
                    .focused($focus, equals: .password)
                    .textContentType(model.invite == nil ? .password : .newPassword)
                    .submitLabel(.go)
                    .onSubmit(submit)
            }
            if model.needCode {
                LoginLabeled(title: L("Code")) {
                    TextField("", text: $model.code)
                        .textFieldStyle(LoginFieldStyle(focused: focus == .code))
                        .focused($focus, equals: .code)
                        .textContentType(.oneTimeCode)
                        // Not the number pad: a recovery code has letters.
                        .keyboardType(.asciiCapable)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.go)
                        .onSubmit(submit)
                    LoginHint(text: L("From your authenticator app, or a recovery code."))
                }
            }
            if let e = model.loginError { ErrorBanner(message: e) }
            if model.invite != nil {
                Text(L("You have been invited. Pick a username and a password (8 characters or more)."))
                    .font(.system(size: 12)).foregroundStyle(theme.fgDim)
                    .padding(.top, 2)
            }
            LoginButton(title: buttonTitle, enabled: model.canLogIn, action: submit)
            if model.invite == nil {
                if model.mailOn {
                    LoginLink(title: L("Forgot your password?"), enabled: !model.busy) { model.showForgot() }
                    LoginLink(title: L("Log in with a mailed code"), enabled: !model.busy) { model.showMailCode() }
                }
                LoginLink(title: L("Quick Connect"), enabled: !model.busy) { model.showQuickConnect() }
            }
            // Native only: the web page is served by its server. This is the way back to the
            // server screen before signing in.
            LoginLink(title: L("Server address"), enabled: !model.busy) { model.editServer() }
        }
        .focusOnArrival(afterKeyboard: model.cameFrom == .mailCode || model.cameFrom == .forgot) { focus = model.username.isEmpty ? .username : .password }
        .onChange(of: model.needCode) { _, need in if need { focus = .code } }
    }

    private var buttonTitle: String {
        if model.invite != nil { return model.busy ? L("Creating account…") : L("Create account") }
        return model.busy ? L("Logging in…") : L("Log in")
    }

    private func submit() {
        guard model.canLogIn else { return }
        Task { await model.logIn() }
    }
}

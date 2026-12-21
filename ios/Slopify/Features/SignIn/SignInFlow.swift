import SwiftUI

/// Everything before the shell: server address, sign-in / invite sign-up and the other ways in,
/// and the forced first password (`Account.state == .passwordChange`).
struct SignInFlow: View {
    @Environment(Account.self) private var account

    var body: some View {
        SignInFlowContent(account: account)
    }
}

private struct SignInFlowContent: View {
    let account: Account
    @State private var model: SignInModel
    @Environment(\.theme) private var theme

    init(account: Account) {
        self.account = account
        _model = State(initialValue: SignInModel(backend: account))
    }

    var body: some View {
        ZStack {
            theme.black.ignoresSafeArea()
            if account.state == .passwordChange {
                ChangePasswordView(model: model, name: account.user?.name)
                    // The app only checks a sign-in that is fully in. One left waiting here from
                    // an earlier launch may be dead by now (account removed, password reset
                    // again): ask, so the page gives way to the sign-in form.
                    .task { await account.refreshAfterSignIn() }
            } else {
                switch model.stage {
                case .server: ServerAddressForm(model: model)
                case .login: LoginForm(model: model)
                case .mailCode: MailCodeForm(model: model, forgot: false)
                case .forgot: MailCodeForm(model: model, forgot: true)
                case .quickConnect: QuickConnectView(model: model)
                }
            }
        }
        .preferredColorScheme(.dark)
        .task { await model.start() }
        .onOpenURL { url in Task { await model.acceptInvite(url) } }
    }
}

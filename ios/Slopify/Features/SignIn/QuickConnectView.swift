import SwiftUI

/// Quick connect, in the sign-in page style: this phone shows six digits, a device that is
/// already signed in types them under its own Quick Connect, and the phone is let in without
/// a password. The digits last ten minutes.
struct QuickConnectView: View {
    let model: SignInModel
    @Environment(\.theme) private var theme

    var body: some View {
        LoginPage {
            LoginHeading(title: L("Quick Connect"),
                         subtitle: L("On a device where you are already signed in, open Quick Connect and type these six digits."))
            switch model.quick {
            case .starting:
                waiting(nil)
            case .showing(let code):
                Text(SignInRules.spaced(code))
                    .font(.system(size: 40, weight: .heavy)).monospacedDigit().tracking(2)
                    .foregroundStyle(theme.fg)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .accessibilityLabel(code.map(String.init).joined(separator: " "))
                    .accessibilityIdentifier("quickConnect.code")
                waiting(L("Waiting for you to let this phone in…"))
            case .expired:
                ErrorBanner(message: L("Those digits are no longer good."))
                LoginButton(title: L("Show new digits"), enabled: true) { model.renewQuickConnect() }
            case .failed(let message):
                ErrorBanner(message: message)
                LoginButton(title: L("Try again"), enabled: true) { model.renewQuickConnect() }
            }
            LoginLink(title: L("Back")) { model.showLogin() }
        }
        // Asks while the page is on screen; leaving it stops the asking.
        .task(id: model.quickRound) { await model.runQuickConnect() }
    }

    private func waiting(_ text: String?) -> some View {
        HStack(spacing: 10) {
            ProgressView().tint(theme.fgDim)
            if let text { Text(text).font(.system(size: 14)).foregroundStyle(theme.fgDim) }
        }
        .frame(maxWidth: .infinity, minHeight: 48)
    }
}

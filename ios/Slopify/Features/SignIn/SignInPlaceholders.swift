import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

/// Shown instead of the shell while nobody is signed in, and while a password change is due
/// (`Account.state`).
struct SignInFlow: View {
    @Environment(Account.self) private var account
    var body: some View {
        PlaceholderScreen(name: "SignInFlow", detail: account.state == .passwordChange ? "passwordChange" : "signedOut")
    }
}

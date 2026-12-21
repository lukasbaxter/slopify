import SwiftUI

/// The account drawer (UI.md 2.7, 7.1): an overlay over the whole shell while
/// `Navigator.drawerOpen` (the avatar of a root page, or a swipe right on one, sets it).
/// Scrim `rgba(0,0,0,.55)` fading in, a `--page` panel `min(82 %, 340)` wide sliding in from the
/// left over 0.25 s. Tap the scrim or swipe left (anywhere, follows the finger) to close.
/// The drawer animates itself, so the shell shows it with `.transition(.identity)`.
struct AccountDrawer: View {
    @Environment(Navigator.self) private var nav
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var appeared = false
    @State private var drag: CGFloat = 0

    var body: some View {
        GeometryReader { g in
            let width = min(g.size.width * 0.82, 340)
            ZStack(alignment: .leading) {
                Theme.Fixed.drawerScrim
                    .opacity(appeared ? 1 : 0)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { close() }
                    .accessibilityLabel(L("Close"))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityIdentifier("drawer.scrim")
                panel(height: g.size.height)
                    .frame(width: width)
                    .frame(maxHeight: .infinity)
                    .background(theme.page.ignoresSafeArea())
                    .compositingGroup()
                    .shadow(color: .black.opacity(0.7), radius: 30)
                    .offset(x: appeared ? -drag : -(width + 60))
            }
            .swipeToDismiss(.left, offset: $drag, distance: min(width * 0.3, 80), rubberBand: false) { close() }
        }
        .onAppear { withAnimation(Motion.drawerIn) { appeared = true } }
    }

    private func panel(height: CGFloat) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header
                row(.drawerHistory, L("Listening history")) { nav.open(.history) }
                row(.drawerDownloads, L("Downloads")) { nav.open(.downloads) }
                row(.connect, L("Quick Connect")) { nav.open(.settingsPage(.quickConnect)) }
                row(.drawerSettings, L("Settings")) { nav.open(.settings) }
                Spacer(minLength: 0)
                row(.drawerLogOut, L("Log out")) { logOut() }
            }
            .padding(.vertical, 24)
            .frame(minHeight: height, alignment: .top)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
    }

    private var header: some View {
        Button { nav.open(.profile) } label: {
            HStack(spacing: 12) {
                AccountAvatar(art: account.user?.avatar, name: account.user?.name, size: 56,
                              background: Theme.Fixed.drawerAvatarFallback, initialSize: 22, initialColor: .white)
                VStack(alignment: .leading, spacing: 2) {
                    Text(account.user?.name.isEmpty == false ? account.user!.name : L("Signed in"))
                        .font(.system(size: 20, weight: .bold)).foregroundStyle(theme.fg).lineLimit(1)
                    Text(L("View profile")).font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 8).padding(.horizontal, 20).padding(.bottom, 20)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressFade)
        .padding(.bottom, 8)
    }

    private func row(_ icon: Icon, _ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 16) {
                IconView(icon, size: 24)
                Text(title).font(.system(size: 16)).lineLimit(1)
                Spacer(minLength: 0)
            }
            .foregroundStyle(theme.fg)
            .padding(.vertical, 14).padding(.horizontal, 20)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressFade)
    }

    /// Slides out, then goes (rows that navigate close it at once through `nav.open`).
    private func close() {
        withAnimation(Motion.drawerIn) { appeared = false; drag = 0 }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { nav.drawerOpen = false }
    }

    private func logOut() {
        close()
        Task { await account.signOut() }
    }
}

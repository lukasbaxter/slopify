import SwiftUI

// NEXT: (session + player step) this file stands in for `SlopifyApp.swift`, `AppModel.swift`
// and `MainShell.swift`, which are excluded in project.yml until they are ported. Delete it
// then; what it wires is what `AppModel` has to wire for the core:
//   - one `Connectivity`, one `OfflineBackgroundTransport`, `Account`, `Prefs`, `Likes`,
//     `OfflineStore`, `ThemeStore`, built here and nowhere else (no `.shared`);
//   - `.backgroundTask(.urlSession(...))` on the scene, or downloads that finish in the
//     background are never taken in;
//   - `attach` on sign-in, `reset` / `detach` on sign-out.

/// The long-lived objects below the player, wired together.
@MainActor @Observable
final class TemporaryCore {
    let connectivity = Connectivity()
    let account: Account
    let prefs = Prefs()
    let likes = Likes()
    let offline: OfflineStore
    let themeStore: ThemeStore

    init(downloads: OfflineBackgroundTransport) {
        account = Account(connectivity: connectivity)
        offline = OfflineStore(transport: { downloads })
        themeStore = ThemeStore(prefs: prefs)
        offline.isOffline = { [weak connectivity] in connectivity?.offline == true }
        offline.noteUnreachable = { [weak connectivity] in connectivity?.note(reachable: false) }
        offline.onFinished = { ToastCenter.shared.show(OfflineRules.finishedText($0), seconds: 5) }
        connectivity.onChange = { [weak offline] off in
            ToastCenter.shared.offline = off
            if !off { offline?.wentOnline() }
        }
        ToastCenter.shared.themeStore = themeStore
        Localizer.shared.follow(prefs)
        likes.attach(account.api)
    }

    /// Call when signed in (launch, after sign-in, foreground).
    func start() async {
        guard account.state == .signedIn, let user = account.user, let main = account.saved?.main else { return }
        prefs.attach(api: account.api, userId: user.id)
        let prefs = prefs
        offline.attach(api: account.api, server: OfflineStore.serverKey(main), userId: user.id, prefs: { prefs.values })
        await account.refreshAfterSignIn()
        await prefs.load()
        await likes.refresh()
        // After the first answers, so a launch with no network does not count songs as failed.
        offline.resume()
        await offline.flushPlays()
    }

    /// Signed out: nothing of the last account stays in memory.
    func stop() {
        likes.reset()
        prefs.reset()
        offline.detach()
        connectivity.reset()
    }
}

@main
struct TemporaryApp: App {
    /// One per process (a background session's identifier may be used once).
    private static let downloads = OfflineBackgroundTransport()
    @State private var core = TemporaryCore(downloads: TemporaryApp.downloads)
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            TemporaryRootView()
                .environment(core)
                .environment(core.account)
                .environment(core.connectivity)
                .environment(core.prefs)
                .environment(core.likes)
                .environment(core.offline)
                .environment(\.apiClient, core.account.api)
                .themed(core.themeStore)
                .onChange(of: phase) { _, p in if p == .active { Task { await core.start() } } }
                .onChange(of: core.account.state) { _, new in
                    if new == .signedOut { core.stop() } else { Task { await core.start() } }
                }
        }
        .backgroundTask(.urlSession(OfflineBackgroundTransport.sessionIdentifier)) {
            await TemporaryApp.downloads.handleBackgroundEvents()
        }
    }
}

/// Stands where the sign-in flow and the shell will: says which of the two it would be.
private struct TemporaryRootView: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: 8) {
            Text(verbatim: "Slopify").textStyle(.rowTitle).foregroundStyle(theme.fg)
            Text(verbatim: status).textStyle(.subLine).foregroundStyle(theme.fgSub)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.page)
    }

    private var status: String {
        switch account.state {
        case .signedOut: L("Not signed in")
        case .passwordChange: account.user?.name ?? ""
        case .signedIn: account.user?.name ?? ""
        }
    }
}

import SwiftUI

@main
struct SlopifyApp: App {
    /// One per process (a background session's identifier may be used once).
    private static let downloads = OfflineBackgroundTransport()
    /// Unit tests are hosted by the app: they build what they test themselves, and the app
    /// must not sign in, connect or take the audio session beside them.
    private static let hostsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    @State private var app: AppModel? = SlopifyApp.makeModel()

    private static func makeModel() -> AppModel? {
        if hostsTests { return nil }
        #if DEBUG
        DebugLaunch.prepare()
        #endif
        return AppModel(downloads: downloads)
    }
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            if let app {
                RootView()
                    .environment(app)
                    .environment(app.account)
                    .environment(app.connectivity)
                    .environment(app.prefs)
                    .environment(app.likes)
                    .environment(app.hidden)
                    .environment(app.playlists)
                    .environment(app.library)
                    .environment(app.offline)
                    .environment(app.session)
                    .environment(app.player)
                    .environment(app.nav)
                    .environment(\.apiClient, app.account.api)
                    .environment(\.queueing, app.player)
                    .themed(app.themeStore)
                    // The two moments the app has to get going: it came to the front, or someone
                    // just signed in. `start` shares one run when both happen at once.
                    .onChange(of: phase, initial: true) { _, p in if p == .active { Task { await app.start() } } }
                    .onChange(of: app.account.state) { _, new in
                        if new == .signedOut { app.stop() } else { Task { await app.start() } }
                    }
                    #if DEBUG
                    .task { await DebugLaunch.signInIfAsked(app) }
                    #endif
            }
        }
        .backgroundTask(.urlSession(OfflineBackgroundTransport.sessionIdentifier)) {
            await SlopifyApp.downloads.handleBackgroundEvents()
        }
    }
}

struct RootView: View {
    @Environment(Account.self) private var account

    var body: some View {
        switch account.state {
        case .signedIn: MainShell()
        case .signedOut, .passwordChange: SignInFlow()
        }
    }
}

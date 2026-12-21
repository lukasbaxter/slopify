#if DEBUG
import Foundation

/// For scripted runs of a debug build (the UI tests, a simulator against a local server).
/// What to do comes from the launch environment; none of it is in a release build.
///   SLOPIFY_DEBUG_FRESH=signout   forget the sign-in an earlier run left on the device
///   SLOPIFY_DEBUG_FRESH=install   forget everything, as after a first install
///   SLOPIFY_DEBUG_SERVER, SLOPIFY_DEBUG_USER, SLOPIFY_DEBUG_PASSWORD   sign in as this account
///   SLOPIFY_DEBUG_ROUTE=album:<id> | artist:<id> | playlist:<id>       open a page once signed in
enum DebugLaunch {
    private static var env: [String: String] { ProcessInfo.processInfo.environment }

    /// Before anything reads what is kept on the device.
    static func prepare() {
        guard let fresh = env["SLOPIFY_DEBUG_FRESH"] else { return }
        KeychainAccountStorage().clear()
        UserDefaults.standard.removeObject(forKey: Localizer.userKey)
        if fresh == "install", let id = Bundle.main.bundleIdentifier {
            // The device keeps its id: to the server it is the same phone.
            let device = DeviceIdentity.storedId()
            UserDefaults.standard.removePersistentDomain(forName: id)
            UserDefaults.standard.set(device, forKey: DeviceIdentity.defaultsKey)
        }
    }

    @MainActor
    static func signInIfAsked(_ app: AppModel) async {
        let account = app.account
        if account.state == .signedOut, let address = env["SLOPIFY_DEBUG_SERVER"], let base = URL(string: address),
           let user = env["SLOPIFY_DEBUG_USER"], let password = env["SLOPIFY_DEBUG_PASSWORD"] {
            try? await account.signIn(base: base, username: user, password: password)
        }
        guard account.state == .signedIn, let route = env["SLOPIFY_DEBUG_ROUTE"]?.split(separator: ":", maxSplits: 1).map(String.init), route.count == 2 else { return }
        // Pushed at once, before the tab's root has been on screen: what a cold start from a
        // widget tap does.
        switch route[0] {
        case "album": app.nav.push(.album(id: route[1]))
        case "artist": app.nav.push(.artist(id: route[1]))
        case "playlist": app.nav.push(.playlist(id: route[1]))
        default: break
        }
    }
}
#endif

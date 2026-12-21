import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

/// The account drawer: an overlay over the whole shell while `Navigator.drawerOpen`.
struct AccountDrawer: View {
    @Environment(Navigator.self) private var nav
    var body: some View {
        PlaceholderScreen(name: "AccountDrawer").onTapGesture { nav.drawerOpen = false }
    }
}

struct ProfileView: View {
    var body: some View { PlaceholderScreen(name: "ProfileView") }
}

struct HistoryView: View {
    var body: some View { PlaceholderScreen(name: "HistoryView") }
}

struct DownloadsView: View {
    var body: some View { PlaceholderScreen(name: "DownloadsView") }
}

struct SettingsView: View {
    var body: some View { PlaceholderScreen(name: "SettingsView") }
}

struct ScrobblingView: View {
    var body: some View { PlaceholderScreen(name: "ScrobblingView") }
}

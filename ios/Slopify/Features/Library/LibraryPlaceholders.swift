import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

/// The Your Library tab's root.
struct LibraryView: View {
    var body: some View { PlaceholderScreen(name: "LibraryView") }
}

struct PlaylistView: View {
    let id: String
    var body: some View { PlaceholderScreen(name: "PlaylistView", detail: id) }
}

struct LikedSongsView: View {
    var body: some View { PlaceholderScreen(name: "LikedSongsView") }
}

struct FolderView: View {
    let id: String
    var body: some View { PlaceholderScreen(name: "FolderView", detail: id) }
}

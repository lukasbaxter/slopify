import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

/// The Search tab's root.
struct SearchView: View {
    var body: some View { PlaceholderScreen(name: "SearchView") }
}

struct GenreView: View {
    let name: String
    var body: some View { PlaceholderScreen(name: "GenreView", detail: name) }
}

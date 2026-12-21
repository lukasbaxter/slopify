import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

struct AlbumView: View {
    let id: String
    /// A song to mark (a shared link to a song opens its album).
    var highlightTrack: String? = nil
    var body: some View { PlaceholderScreen(name: "AlbumView", detail: id) }
}

struct ArtistView: View {
    let id: String
    var body: some View { PlaceholderScreen(name: "ArtistView", detail: id) }
}

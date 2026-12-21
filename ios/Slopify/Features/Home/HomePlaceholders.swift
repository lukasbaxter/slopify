import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

/// The Home tab's root.
struct HomeView: View {
    var body: some View { PlaceholderScreen(name: "HomeView") }
}

/// One of the server's mixes (`Routes.mix`).
struct MixView: View {
    let id: String
    var title: String? = nil
    var body: some View { PlaceholderScreen(name: "MixView", detail: title ?? id) }
}

/// A station (`Routes.radio`).
struct RadioView: View {
    let seed: RadioSeed
    var name: String? = nil
    var body: some View { PlaceholderScreen(name: "RadioView", detail: name ?? "\(seed.kind.rawValue):\(seed.id)") }
}

struct TopSongsView: View {
    let year: Int
    var body: some View { PlaceholderScreen(name: "TopSongsView", detail: String(year)) }
}

struct SeeAllView: View {
    let kind: AppRoute.SeeAll
    var body: some View { PlaceholderScreen(name: "SeeAllView", detail: kind.rawValue) }
}

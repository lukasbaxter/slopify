import SwiftUI

struct RouteDestination: View {
    let route: AppRoute
    var body: some View {
        switch route {
        case let .album(id, hl): AlbumView(id: id, highlightTrack: hl)
        case let .artist(id): ArtistView(id: id)
        case let .playlist(id): PlaylistView(id: id)
        case .likedSongs: LikedSongsView()
        case let .mix(id, title): MixView(id: id, title: title)
        case let .radio(seed, name): RadioView(seed: seed, name: name)
        case let .topSongs(year): TopSongsView(year: year)
        case let .genre(name): GenreView(name: name)
        case let .folder(id): FolderView(id: id)
        case let .seeAll(kind): SeeAllView(kind: kind)
        case .profile: ProfileView()
        case .history: HistoryView()
        case .downloads: DownloadsView()
        case .settings: SettingsView()
        case .scrobbling: ScrobblingView()
        case let .settingsPage(page): AccountSettingsPageView(page: page)
        }
    }
}

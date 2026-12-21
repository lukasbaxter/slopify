import Foundation

/// Every pushable screen. Features push these with `NavigationLink(value:)` or
/// `nav.push(_:)`; `RouteDestination` maps them to views.
enum AppRoute: Hashable {
    case album(id: String, highlightTrack: String? = nil)
    case artist(id: String)
    case playlist(id: String)
    case likedSongs
    /// One of the server's mixes (`Routes.mix`): a Daily Mix, a top mix, a mix made for this
    /// listener, a genre's. `title`: its name when the caller knows it, shown before it loads.
    case mix(id: String, title: String? = nil)
    /// Go to radio: the listener's station of a song, artist, album or playlist. `name`: the
    /// seed's name when the caller knows it, so the title shows before the station loads.
    case radio(seed: RadioSeed, name: String? = nil)
    /// Your Top Songs of a year.
    case topSongs(year: Int)
    case genre(name: String)
    /// A folder of Your Library.
    case folder(id: String)
    case seeAll(SeeAll)
    case profile
    case history
    case downloads
    case settings
    case scrobbling

    enum SeeAll: String, Hashable { case albums, artists, topArtists }
}

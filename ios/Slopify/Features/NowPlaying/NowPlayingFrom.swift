import Foundation

/// "PLAYING FROM <KIND>" / "<name>" above now playing and the queue. Always two lines: what
/// cannot be named is "PLAYING FROM" / "Your Library". The session's context carries its own
/// name, so nothing is looked up.
struct NowPlayingFrom: Equatable, Sendable {
    var kind: String
    var name: String

    static var fallback: NowPlayingFrom { NowPlayingFrom(kind: L("PLAYING FROM"), name: L("Your Library")) }

    /// The header for a context. Nil while its name is still on its way from the server (an
    /// album just picked): the header keeps what it showed.
    static func named(_ ctx: PlayContext?) -> NowPlayingFrom? {
        guard let ctx else { return .fallback }
        let name = ctx.name.flatMap { $0.isEmpty ? nil : $0 }
        switch ctx.kind {
        case .liked: return NowPlayingFrom(kind: L("PLAYING FROM PLAYLIST"), name: L("Liked Songs"))
        case .album: return name.map { NowPlayingFrom(kind: L("PLAYING FROM ALBUM"), name: $0) }
        case .artist: return name.map { NowPlayingFrom(kind: L("PLAYING FROM ARTIST"), name: $0) }
        case .playlist: return name.map { NowPlayingFrom(kind: L("PLAYING FROM PLAYLIST"), name: $0) }
        case .radio: return NowPlayingFrom(kind: L("PLAYING FROM PLAYLIST"), name: name ?? L("Playlist"))
        // A list the app made itself (a mix, search results): its name came with it or never will.
        case .tracks: return name.map { NowPlayingFrom(kind: L("PLAYING FROM PLAYLIST"), name: $0) } ?? .fallback
        case .library, .unknown: return .fallback
        }
    }

    /// What the header shows for `ctx`, given what it showed before.
    static func resolve(_ ctx: PlayContext?, previous: NowPlayingFrom) -> NowPlayingFrom { named(ctx) ?? previous }
}

import Foundation

/// Which stream to ask for and how loud to play it. Pure.
enum StreamPolicy {
    /// Album gain when the queue was played from this track's album, else track gain.
    static func normMode(track: Track, context: PlayContext?, normalize: Bool) -> Normalize? {
        guard normalize else { return nil }
        return context?.kind == .album && context?.id == track.album.id ? .album : .track
    }

    /// Album falls back to track; unmeasured = 0 dB.
    static func gainDb(track: Track, mode: Normalize?) -> Double {
        guard let mode else { return 0 }
        return (mode == .album ? (track.gain.album ?? track.gain.track) : track.gain.track) ?? 0
    }

    /// Linear factor the player itself applies. Only where the server did not bake the gain
    /// in: lossless streams and downloaded originals. Capped at 1 because AVPlayer volume
    /// cannot amplify (positive gains play at 0 dB).
    static func clientGain(track: Track, context: PlayContext?, normalize: Bool, lossless: Bool) -> Float {
        guard lossless else { return 1 }
        let db = gainDb(track: track, mode: normMode(track: track, context: context, normalize: normalize))
        return Float(min(1, pow(10, db / 20)))
    }

    /// One rung lower (the mobile-data stall cap).
    static func capped(_ profile: StreamProfile) -> StreamProfile {
        switch profile {
        case .alac: .aac320
        case .aac320: .aac160
        case .aac160: .aac96
        default: profile
        }
    }

    /// How the current song hands over to the next when it ends by itself. An album in order
    /// is always gapless; fades are at most a third of either song.
    static func transition(current: Track, next: Track, context: PlayContext?, crossfade: Double, gapless: Bool,
                           repeatOne: Bool, sleepAfterCurrent: Bool) -> AudioTransition {
        if repeatOne || sleepAfterCurrent { return .none }
        let inAlbum = context?.kind == .album && current.album.id == context?.id && next.album.id == current.album.id
        var fade = inAlbum ? 0 : crossfade
        if fade > 0 { fade = min(fade, current.duration / 3, next.duration / 3) }
        if fade > 0 { return .crossfade(fade) }
        return gapless ? .gapless : .none
    }
}

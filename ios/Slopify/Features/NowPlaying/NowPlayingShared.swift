import SwiftUI

/// What the player screens read of the devices: where the sound is, and what reaches it.
@MainActor
struct NowPlayingSession {
    let player: Player

    /// The device the sound is on.
    var active: NowPlayingDevice { NowPlayingDevices.active(output: player.output, remote: player.isRemote, me: player.device) }

    /// Green state: another device plays and this phone is its remote control.
    var casting: Bool { player.isRemote }

    /// "Playing on {name}" target, nil when the sound is here.
    var elsewhere: String? { player.isRemote ? player.output?.name : nil }

    var others: [NowPlayingDevice] {
        let active = active
        let all = [NowPlayingDevices.thisPhone(player.device)] + NowPlayingDevices.others(player.devices, output: player.output, me: player.device.id)
        return all.filter { $0.id != active.id }
    }

    /// The quality line: another device is sent the original; this phone gets what its stream
    /// delivers (a downloaded file as it is). `planned`: how this phone would get the song when
    /// it is not playing it yet.
    func deliveredFormat(_ track: Track?, planned: Delivered) -> AudioFormat? {
        guard let track else { return nil }
        if casting { return DeliveredFormat.delivered(track.format, onThisDevice: false) }
        switch player.deliveredProfile ?? planned {
        case .file: return DeliveredFormat.delivered(track.format, onThisDevice: true, mode: .file)
        case .hls(let p): return DeliveredFormat.delivered(track.format, onThisDevice: true, mode: .hls, profile: p)
        }
    }
}

extension Session.Shuffle {
    var nowPlayingGlyph: ShuffleGlyph.Mode { ShuffleGlyph.Mode(rawValue: rawValue) ?? .off }
    /// off -> on -> smart -> off.
    var nowPlayingNext: Session.Shuffle { self == .off ? .on : self == .on ? .smart : .off }
}

extension Session.Repeat {
    var nowPlayingGlyph: RepeatGlyph.Mode { RepeatGlyph.Mode(rawValue: rawValue) ?? .off }
    /// off -> all -> one -> off.
    var nowPlayingNext: Session.Repeat { self == .off ? .all : self == .all ? .one : .off }
}

/// Each artist of a song its own tappable name, ", " between; the album artist when nobody
/// is credited.
struct NowPlayingArtistLinks: View {
    let track: Track
    var onArtist: (String) -> Void

    var body: some View {
        let credits = track.artists.filter { !$0.name.isEmpty }
        if credits.isEmpty {
            Text(track.albumArtist.name).lineLimit(1)
                .onTapGesture { if !track.albumArtist.id.isEmpty { onArtist(track.albumArtist.id) } }
        } else {
            HStack(spacing: 0) {
                ForEach(Array(credits.enumerated()), id: \.offset) { i, c in
                    Text(c.name).lineLimit(1)
                        .onTapGesture { if !c.id.isEmpty { onArtist(c.id) } }
                    if i < credits.count - 1 { Text(verbatim: ", ") }
                }
            }
            .lineLimit(1)
            .truncationMode(.tail)
        }
    }
}

import Foundation

/// What the screens ask of the generated models beyond their fields.
extension Track {
    var duration: TimeInterval { Double(durationMs) / 1000 }

    /// "A, B": everyone credited, or the album artist when nobody is.
    var artistLine: String {
        let names = artists.map(\.name).filter { !$0.isEmpty }
        return names.isEmpty ? albumArtist.name : names.joined(separator: ", ")
    }

    /// A stand-in track for previews and tests.
    static func preview(_ title: String = "Paranoid Android", artist: String = "Radiohead", id: String = UUID().uuidString) -> Track {
        let by = ArtistRef(id: "artist-" + artist, name: artist)
        return Track(id: id, title: title, artists: [by], album: AlbumRef(id: "album-ok", title: "OK Computer"), albumArtist: by,
                     trackNo: 2, discNo: 1, year: 1997, durationMs: 383_000, genres: [], art: nil,
                     format: AudioFormat(codec: "FLAC", bitrate: nil, sampleRate: 44_100, bitDepth: 16, channels: 2),
                     addedAt: 0, gain: .init(track: nil, album: nil))
    }
}

extension Album {
    /// The album without its songs, as lists carry it.
    var summary: AlbumSummary {
        AlbumSummary(id: id, title: title, artist: artist, year: year, art: art, trackCount: trackCount, durationMs: durationMs, addedAt: addedAt)
    }
}

extension Playlist {
    /// Its songs in order.
    var tracks: [Track] { items.map(\.track) }
}

extension Timestamp {
    /// Now, as the server counts time: whole milliseconds since 1970.
    static var now: Timestamp { (Date().timeIntervalSince1970 * 1000).rounded() }
}

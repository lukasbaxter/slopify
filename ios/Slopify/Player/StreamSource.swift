import Foundation

/// Turns a queue entry into what the audio engine loads: the downloaded file when there is
/// one (online or not, a downloaded song never streams), else the adaptive stream capped at
/// the quality the listener picked, with the gain the phone has to apply itself.
@MainActor
protocol StreamSourcing: AnyObject {
    /// Nil when the song has to be streamed and no ticket is at hand yet (`prepare` gets one).
    func item(for entry: QueueEntry, context: PlayContext?) -> AudioItem?
    /// Makes sure stream addresses can be built. False when the server cannot be reached.
    func prepare() async -> Bool
    /// A song starved for data (the mobile-data cap listens).
    func noteStarve()
}

@MainActor
final class StreamSource: StreamSourcing {
    private let api: APIClient
    private let prefs: Prefs
    private let localFile: (String) -> URL?
    private let linkWatch: LinkWatch?

    init(api: APIClient, prefs: Prefs, localFile: @escaping (String) -> URL?, linkWatch: LinkWatch?) {
        self.api = api
        self.prefs = prefs
        self.localFile = localFile
        self.linkWatch = linkWatch
    }

    /// The most the adaptive stream may climb to right now.
    var profile: StreamProfile {
        let p = prefs.quality.profile
        return linkWatch?.profile(p) ?? p
    }

    func item(for entry: QueueEntry, context: PlayContext?) -> AudioItem? {
        let track = entry.track
        let normalize = prefs.normalize
        if let file = localFile(track.id) {
            // Kept at "original" quality the file is the untouched original; otherwise the
            // server made it with the gain already in.
            let gain = StreamPolicy.clientGain(track: track, context: context, normalize: normalize, lossless: prefs.quality == .original)
            return AudioItem(id: entry.id, url: file, gain: gain, duration: track.duration)
        }
        // Built from the address in use now, so a retry follows a move between home and main.
        guard let ticket = api.tickets.current else { return nil }
        let p = profile
        let norm = p == .alac ? nil : StreamPolicy.normMode(track: track, context: context, normalize: normalize)
        guard let url = try? APIClient.url(base: api.baseURL, Routes.hlsMaster, params: .init(id: track.id), query: .init(max: p, norm: norm),
                                           extraQuery: "t=" + ContractEncoding.escape(ticket)) else { return nil }
        let gain = StreamPolicy.clientGain(track: track, context: context, normalize: normalize, lossless: p == .alac)
        return AudioItem(id: entry.id, url: url, gain: gain, duration: track.duration)
    }

    func prepare() async -> Bool { (try? await api.tickets.ticket()) != nil }

    func noteStarve() { linkWatch?.noteStarve() }
}

/// How this phone gets a song: a downloaded file, or the stream capped at a quality.
enum Delivered: Equatable, Sendable {
    case file
    case hls(profile: StreamProfile)

    /// What an item's address says about it.
    init(_ item: AudioItem) {
        if item.url.isFileURL { self = .file; return }
        let max = URLComponents(url: item.url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "max" }?.value
        self = .hls(profile: max.map(StreamProfile.init(rawValue:)) ?? .aac320)
    }
}

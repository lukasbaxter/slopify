import Foundation

/// Addresses that something other than `call` loads: AVPlayer, a download task, an image view.
/// Routes the contract marks `ticket` get "?t=<ticket>"; pictures are public and get nothing.
/// No address ever carries the token.
extension APIClient {
    /// The address of a route for a player or a download task. Asks for a ticket when the
    /// route takes one and none is fresh.
    func mediaURL<P, Q, B, R>(_ route: Route<P, Q, B, R>, params: P, query: Q) async throws -> URL {
        guard route.ticket else { return try url(route, params: params, query: query) }
        let ticket = try await tickets.ticket()
        return try Self.url(base: baseURL, route, params: params, query: query, extraQuery: "t=" + ContractEncoding.escape(ticket))
    }

    func mediaURL<P, B, R>(_ route: Route<P, NoValue, B, R>, params: P) async throws -> URL {
        try await mediaURL(route, params: params, query: NoValue())
    }

    /// The original file, with byte ranges.
    func streamURL(trackId: String) async throws -> URL {
        try await mediaURL(Routes.streamOriginal, params: .init(id: trackId), query: .init())
    }

    /// The adaptive stream. Lossless is never normalised by the server, so `norm` is left out for it.
    func hlsURL(trackId: String, max: StreamProfile, norm: Normalize?) async throws -> URL {
        try await mediaURL(Routes.hlsMaster, params: .init(id: trackId), query: .init(max: max, norm: max == .alac ? nil : norm))
    }

    /// One quality as a single .m4a, for keeping offline. Not for lossless.
    func wholeFileURL(trackId: String, variant: StreamProfile, norm: Normalize?) async throws -> URL {
        try await mediaURL(Routes.streamWhole, params: .init(id: trackId, variant: variant.rawValue), query: .init(norm: norm))
    }

    /// The file to save: as it is on the server, or converted.
    func downloadURL(trackId: String, format: DownloadTrackQuery.Format = .original) async throws -> URL {
        try await mediaURL(Routes.download, params: .init(id: trackId), query: .init(format: format))
    }

    /// The sizes the server keeps ready; anything else is made on request.
    nonisolated static let artSizes = [64, 160, 320, 640, 1280]

    /// A picture by its id (`Track.art`, `Album.art`, `User.avatar`...), as a square of at least
    /// `size` pixels; nil size is the picture as stored. Public: the id is the picture's hash.
    func artURL(_ id: String?, size: Int? = nil) -> URL? {
        guard let id, !id.isEmpty else { return nil }
        let snapped = size.map { want in Self.artSizes.first { $0 >= want } ?? Self.artSizes[Self.artSizes.count - 1] }
        return try? url(Routes.art, params: .init(id: id), query: .init(size: snapped))
    }

    /// The live connection's address on `base`: ws for http, wss for https. A native socket
    /// sends the Authorization header, so the address carries neither a ticket nor the token.
    nonisolated static func sessionSocketURL(base: URL) -> URL? {
        guard var c = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        var prefix = c.percentEncodedPath
        while prefix.hasSuffix("/") { prefix.removeLast() }
        c.percentEncodedPath = prefix + Routes.apiPrefix + Routes.sessionSocketPath
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        return c.url
    }
}

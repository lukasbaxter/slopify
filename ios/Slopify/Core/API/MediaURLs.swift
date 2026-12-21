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
}

// NEXT: (session step) the session socket (`GET /api/v1/session/socket`) is not among the
// generated `Routes`: the contract describes it in a comment only. Have the generator emit its
// path before building the address here. A native socket can send the Authorization header,
// so it needs neither a ticket nor the token in its address.

import Foundation

/// Calls to one signed-in server. Every call names a route from the generated contract, so the
/// address, what goes in and what comes back are checked by the compiler:
///
///     let album = try await api.call(Routes.album, params: .init(id: id))
///     let found = try await api.call(Routes.search, query: .init(q: "kid a"))
///     try await api.call(Routes.likeTrack, params: .init(id: id))
///
/// The token rides in the Authorization header and nowhere else. Addresses that a player or a
/// download task loads by itself carry a ticket instead (`mediaURL`, MediaURLs.swift).
/// `baseURL` can move between the main and the home address at runtime (Account).
@MainActor
final class APIClient {
    var baseURL: URL
    var token: String? {
        // A ticket belongs to one sign-in.
        didSet { if token != oldValue { tickets.reset() } }
    }
    /// Sent as `x-device-id`: the session knows this device by it.
    let deviceId: String

    /// A signed-in route answered 401 to the token in use: the app signs out.
    var onUnauthorized: (() -> Void)?
    /// 403 `password_change_required`: only the password routes work until it is changed.
    var onPasswordChangeRequired: (() -> Void)?
    /// true after any server answer, false when the server could not be reached (Connectivity).
    var onReachability: ((Bool) -> Void)?

    let session: URLSession
    /// Tickets for media addresses, renewed before they end.
    private(set) lazy var tickets = MediaTickets { [weak self] in
        guard let self else { throw APIError.offline }
        return try await self.call(Routes.streamTicket)
    }

    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()
    /// The `x-change-id`s of this client's own changes, newest last (see `isOwnChange`).
    private var ownChanges: [String] = []

    init(baseURL: URL, token: String? = nil, deviceId: String, session: URLSession? = nil) {
        self.baseURL = baseURL
        self.token = token
        self.deviceId = deviceId
        if let session { self.session = session } else {
            let cfg = URLSessionConfiguration.default
            cfg.timeoutIntervalForRequest = 30
            cfg.waitsForConnectivity = false
            self.session = URLSession(configuration: cfg)
        }
    }

    /// A client for another address of the same install (probing, signing in): same device id
    /// and connection pool, no token unless given.
    func sibling(baseURL: URL, token: String? = nil) -> APIClient {
        APIClient(baseURL: baseURL, token: token, deviceId: deviceId, session: session)
    }

    // MARK: - Calls

    /// The full form. The shorter ones below leave out what a route does not have.
    /// `timeout` overrides the session's 30 s for this call.
    func call<P, Q, B, R>(_ route: Route<P, Q, B, R>, params: P, query: Q, body: B, timeout: TimeInterval? = nil) async throws -> R {
        var req = URLRequest(url: try url(route, params: params, query: query))
        req.httpMethod = route.method.rawValue
        if let timeout { req.timeoutInterval = timeout }
        if !(body is NoValue) {
            let data = try encoder.encode(body)
            // An optional body that is nil is not sent at all.
            if data != Data("null".utf8) {
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = data
            }
        }
        return try await perform(req, route: route)
    }

    /// A route that takes a file (`consumes`): the bytes themselves, with their type.
    func upload<P, R>(_ route: Route<P, NoValue, Data, R>, params: P, data: Data, contentType: String) async throws -> R {
        var req = URLRequest(url: try url(route, params: params, query: NoValue()))
        req.httpMethod = route.method.rawValue
        req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        return try await perform(req, route: route)
    }

    func upload<R>(_ route: Route<NoValue, NoValue, Data, R>, data: Data, contentType: String) async throws -> R {
        try await upload(route, params: NoValue(), data: data, contentType: contentType)
    }

    private func perform<P, Q, B, R>(_ request: URLRequest, route: Route<P, Q, B, R>) async throws -> R {
        var req = request
        let sent = token
        if let sent { req.setValue("Bearer \(sent)", forHTTPHeaderField: "Authorization") }
        req.setValue(deviceId, forHTTPHeaderField: "x-device-id")
        req.setValue(route.produces ?? "application/json", forHTTPHeaderField: "Accept")
        if route.changes != nil {
            // The server passes this on with the socket's "change" message, so this device
            // can tell its own change from one made elsewhere.
            let id = UUID().uuidString
            req.setValue(id, forHTTPHeaderField: "x-change-id")
            ownChanges.append(id)
            if ownChanges.count > 64 { ownChanges.removeFirst(ownChanges.count - 64) }
        }

        let data: Data, resp: URLResponse
        do { (data, resp) = try await session.data(for: req) }
        catch let e as URLError where [.notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .timedOut].contains(e.code) {
            // A timeout alone says nothing about the link (a slow server).
            if e.code != .timedOut { onReachability?(false) }
            throw APIError.offline
        }
        onReachability?(true)

        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let said = try? decoder.decode(ApiError.self, from: data)
            let error = APIError.server(status: status, code: said?.error ?? "error",
                                        message: said?.message ?? HTTPURLResponse.localizedString(forStatusCode: status))
            // Only the token in use signs the app out: an answer to an older sign-in's call does not.
            // Nor does a wrong code typed into a form, which is also a 401.
            if status == 401, said?.error == "unauthorized", route.access != .public, let sent, sent == token { onUnauthorized?() }
            if status == 403, said?.error == APIError.Code.passwordChangeRequired, sent == token { onPasswordChangeRequired?() }
            throw error
        }
        if let raw = data as? R { return raw }   // a file (`produces`)
        do { return try decoder.decode(R.self, from: data) }
        catch { throw APIError.decoding("\(route.id): \(error)") }
    }

    /// Whether a socket "change" message came from a call this client made itself.
    func isOwnChange(_ changeId: String?) -> Bool {
        guard let changeId else { return false }
        return ownChanges.contains(changeId)
    }

    // MARK: - Addresses

    /// The address of a route on the server in use, parameters filled in. No token, no ticket.
    func url<P, Q, B, R>(_ route: Route<P, Q, B, R>, params: P, query: Q) throws -> URL {
        try Self.url(base: baseURL, route, params: params, query: query)
    }

    nonisolated static func url<P, Q, B, R>(base: URL, _ route: Route<P, Q, B, R>, params: P, query: Q, extraQuery: String? = nil) throws -> URL {
        guard var c = URLComponents(url: base, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        // The server may live under a path ("https://example.com/music").
        var prefix = c.percentEncodedPath
        while prefix.hasSuffix("/") { prefix.removeLast() }
        c.percentEncodedPath = prefix + (try route.resolvedPath(params))
        let query = [try route.percentEncodedQuery(query), extraQuery].compactMap { $0 }.joined(separator: "&")
        c.percentEncodedQuery = query.isEmpty ? nil : query
        guard let url = c.url else { throw URLError(.badURL) }
        return url
    }
}

// MARK: - Shorter calls

extension APIClient {
    func call<R>(_ route: Route<NoValue, NoValue, NoValue, R>, timeout: TimeInterval? = nil) async throws -> R {
        try await call(route, params: NoValue(), query: NoValue(), body: NoValue(), timeout: timeout)
    }

    func call<P, R>(_ route: Route<P, NoValue, NoValue, R>, params: P) async throws -> R {
        try await call(route, params: params, query: NoValue(), body: NoValue())
    }

    func call<Q, R>(_ route: Route<NoValue, Q, NoValue, R>, query: Q) async throws -> R {
        try await call(route, params: NoValue(), query: query, body: NoValue())
    }

    func call<B, R>(_ route: Route<NoValue, NoValue, B, R>, body: B) async throws -> R {
        try await call(route, params: NoValue(), query: NoValue(), body: body)
    }

    func call<P, Q, R>(_ route: Route<P, Q, NoValue, R>, params: P, query: Q) async throws -> R {
        try await call(route, params: params, query: query, body: NoValue())
    }

    func call<P, B, R>(_ route: Route<P, NoValue, B, R>, params: P, body: B) async throws -> R {
        try await call(route, params: params, query: NoValue(), body: body)
    }

    func call<Q, B, R>(_ route: Route<NoValue, Q, B, R>, query: Q, body: B) async throws -> R {
        try await call(route, params: NoValue(), query: query, body: body)
    }

    // A body the contract makes optional (`LikeTrackBody?`) may be left out altogether.

    func call<B, R>(_ route: Route<NoValue, NoValue, B?, R>) async throws -> R {
        try await call(route, params: NoValue(), query: NoValue(), body: nil)
    }

    func call<P, B, R>(_ route: Route<P, NoValue, B?, R>, params: P) async throws -> R {
        try await call(route, params: params, query: NoValue(), body: nil)
    }
}

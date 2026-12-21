import XCTest

/// The fixture server, asked directly: what a test seeds before it starts and reads back to
/// see that a gesture reached the server. Calls block; they run on the test's own thread.
final class TestServer {
    let address: String
    let user: String
    private let password: String
    /// One sign-in per account for the whole run (a test may end it: then it signs in again).
    private static var tokens: [String: String] = [:]

    init(address: String, user: String, password: String) throws {
        self.address = address; self.user = user; self.password = password
        _ = try token()
    }

    struct Failure: Error, CustomStringConvertible {
        var status: Int, text: String
        var description: String { "server answered \(status): \(text)" }
    }

    // MARK: Calls

    /// The admin's token.
    func token() throws -> String { try token(for: user, password: password) }

    /// Signs in as `user` (once) and answers the token.
    func token(for user: String, password: String) throws -> String {
        if let t = Self.tokens[user] { return t }
        let t = try signIn(user, password)
        Self.tokens[user] = t
        return t
    }

    /// A new sign-in of its own, not shared with other tests.
    func signIn(_ user: String, _ password: String, device: String = "UI test") throws -> String {
        let answer = try send("POST", "/auth/login", body: ["username": user, "password": password, "device": device, "kind": "web"], token: nil) as? [String: Any]
        return try XCTUnwrap(answer?["token"] as? String, "could not sign in as \(user)")
    }

    /// A call as the admin; `token` names another sign-in, `auth: false` none.
    @discardableResult
    func call(_ method: String, _ path: String, _ body: [String: Any]? = nil, token: String? = nil, auth: Bool = true) throws -> Any? {
        guard auth else { return try send(method, path, body: body, token: nil) }
        if let token { return try send(method, path, body: body, token: token) }
        do {
            return try send(method, path, body: body, token: try self.token())
        } catch let f as Failure where f.status == 401 {
            // Ended by a test ("sign out everywhere else"): once more with a new sign-in.
            Self.tokens[user] = nil
            return try send(method, path, body: body, token: try self.token())
        }
    }

    func object(_ method: String, _ path: String, _ body: [String: Any]? = nil, token: String? = nil, auth: Bool = true) throws -> [String: Any] {
        try call(method, path, body, token: token, auth: auth) as? [String: Any] ?? [:]
    }

    func list(_ path: String, token: String? = nil) throws -> [[String: Any]] {
        let answer = try call("GET", path, token: token)
        if let page = answer as? [String: Any] { return page["items"] as? [[String: Any]] ?? [] }
        return answer as? [[String: Any]] ?? []
    }

    private func send(_ method: String, _ path: String, body: [String: Any]?, token: String?) throws -> Any? {
        var request = URLRequest(url: try XCTUnwrap(URL(string: address + "/api/v1" + path)))
        request.httpMethod = method
        request.timeoutInterval = 20
        request.setValue("ui-test", forHTTPHeaderField: "x-device-id")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        var result: Result<Any?, Error> = .success(nil)
        let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: request) { data, response, error in
            defer { done.signal() }
            if let error { result = .failure(error); return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if !(200..<300).contains(status) {
                result = .failure(Failure(status: status, text: "\(method) \(path): " + (String(data: data ?? Data(), encoding: .utf8) ?? "")))
            } else {
                result = .success(data.flatMap { try? JSONSerialization.jsonObject(with: $0) })
            }
        }.resume()
        done.wait()
        return try result.get()
    }

    // MARK: The library

    func albums() throws -> [[String: Any]] { try list("/albums?limit=200") }

    func album(_ title: String) throws -> [String: Any] {
        let summary = try XCTUnwrap(try albums().first { $0["title"] as? String == title }, "the library has no album \(title)")
        return try object("GET", "/albums/\(summary["id"] as? String ?? "")")
    }

    func tracks(ofAlbum title: String) throws -> [[String: Any]] { try album(title)["tracks"] as? [[String: Any]] ?? [] }

    func titles(ofAlbum title: String) throws -> [String] { try tracks(ofAlbum: title).compactMap { $0["title"] as? String } }

    /// The songs of two minutes or more, the album with lyrics first.
    func longSongIds() throws -> [String] {
        try ["Tides", "Ember Days", "Understudy"].flatMap { try tracks(ofAlbum: $0) }
            .filter { ($0["durationMs"] as? Double ?? 0) >= 120_000 }.compactMap { $0["id"] as? String }
    }

    func playlistId(_ name: String, token: String? = nil) throws -> String? {
        try list("/playlists", token: token).first { $0["name"] as? String == name }?["id"] as? String
    }

    func songTitles(ofPlaylist id: String) throws -> [String] {
        let items = try object("GET", "/playlists/\(id)")["items"] as? [[String: Any]] ?? []
        return items.compactMap { ($0["track"] as? [String: Any])?["title"] as? String }
    }

    func likedTitles() throws -> [String] {
        try list("/likes/tracks?limit=500").compactMap { (($0["track"] as? [String: Any]) ?? $0)["title"] as? String }
    }

    /// Your Library as the server has it: "Workouts[Gym Mix]", "Road Trip", …
    func libraryNames() throws -> [String] {
        func names(_ items: [[String: Any]]) -> [String] {
            items.map { e in
                let kind = e["kind"] as? String ?? ""
                if kind == "folder" {
                    let inside = names(e["items"] as? [[String: Any]] ?? []).joined(separator: ",")
                    return "\((e["folder"] as? [String: Any])?["name"] as? String ?? "?")[\(inside)]"
                }
                let thing = e[kind] as? [String: Any]
                return (thing?["name"] ?? thing?["title"]) as? String ?? "?"
            }
        }
        return names(try object("GET", "/your-library")["items"] as? [[String: Any]] ?? [])
    }

    // MARK: The play session

    struct Now {
        var title: String?
        var playing: Bool
        /// Where the song is now, by the server's clock.
        var positionMs: Double
        var upNext: [String]
        var length: Int
        var deviceId: String?
        var deviceKind: String?
        var raw: [String: Any]
        var durationMs: Double? { ((raw["current"] as? [String: Any])?["track"] as? [String: Any])?["durationMs"] as? Double }
    }

    func session() throws -> Now {
        let s = try object("GET", "/session")
        func title(_ e: Any?) -> String? { ((e as? [String: Any])?["track"] as? [String: Any])?["title"] as? String }
        var pos = s["positionMs"] as? Double ?? 0
        let playing = s["playing"] as? Bool ?? false
        // While playing, the position is where it was at `at`, moved on by the server's clock.
        if playing, let at = s["at"] as? Double, let now = s["serverTime"] as? Double { pos += now - at }
        let device = s["device"] as? [String: Any]
        return Now(title: title(s["current"]), playing: playing, positionMs: pos, upNext: (s["upNext"] as? [Any] ?? []).compactMap(title),
                   length: s["length"] as? Int ?? 0, deviceId: device?["id"] as? String, deviceKind: device?["kind"] as? String, raw: s)
    }

    func devices() throws -> [[String: Any]] { try call("GET", "/session/devices") as? [[String: Any]] ?? [] }

    /// The phone's device id, once the app has connected to the session.
    func phone() throws -> String {
        for _ in 0..<80 {
            if let id = try devices().first(where: { $0["kind"] as? String == "phone" })?["id"] as? String { return id }
            usleep(250_000)
        }
        throw Failure(status: 0, text: "the phone never connected to the session")
    }

    /// The stand-in for a second device that `uitest-server.sh` runs.
    func otherDevice() throws -> (id: String, name: String)? {
        guard let d = try devices().first(where: { $0["kind"] as? String != "phone" && $0["canPlay"] as? Bool == true }),
              let id = d["id"] as? String, let name = d["name"] as? String else { return nil }
        return (id, name)
    }

    func play(_ ids: [String], name: String, on device: String, shuffle: Bool = false) throws {
        try call("POST", "/session/play", ["source": ["kind": "tracks", "ids": ids, "name": name], "shuffle": shuffle, "deviceId": device])
    }

    /// Paused, nothing coming up, no repeat, no shuffle: what a test starts from.
    func quietSession() throws {
        _ = try? call("POST", "/session/pause")
        _ = try? call("POST", "/session/queue/clear")
        _ = try? call("POST", "/session/repeat", ["repeat": "off"])
        _ = try? call("POST", "/session/shuffle", ["shuffle": "off"])
        _ = try? call("POST", "/session/sleep", ["sleep": NSNull()])
    }

    /// The settings a test may have changed, back to their defaults.
    func resetPrefs() throws {
        _ = try? call("PATCH", "/prefs", ["theme": NSNull(), "language": NSNull(), "phoneQuality": NSNull()])
    }
}

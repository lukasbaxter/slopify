import XCTest
@testable import Slopify

/// A track with only what a test cares about.
func makeTrack(_ id: String, title: String? = nil, artists: [(id: String, name: String)] = [("ar1", "Artist")],
               album: String = "Album", albumId: String = "al1", codec: String? = nil) -> Track {
    let credits = artists.map { ArtistRef(id: $0.id, name: $0.name) }
    return Track(id: id, title: title ?? "T\(id)", artists: credits, album: AlbumRef(id: albumId, title: album),
                 albumArtist: credits.first ?? ArtistRef(id: "", name: ""), trackNo: nil, discNo: nil, year: nil, durationMs: 1000,
                 genres: [], art: nil, format: AudioFormat(codec: codec, bitrate: nil, sampleRate: nil, bitDepth: nil, channels: nil),
                 addedAt: 0, gain: .init(track: nil, album: nil))
}

func tracks(_ ids: String...) -> [Track] { ids.map { makeTrack($0) } }

/// Stands in for the server: every request of a session made with `StubServer.session()` is
/// answered by `StubServer.answer`, and remembered. One test at a time (XCTest runs a class's
/// tests in sequence); call `reset()` in `setUp`. A session made before the last `reset` gets
/// no answer and leaves no trace, so a task an earlier test left running cannot disturb the next.
final class StubServer: URLProtocol {
    struct Answer {
        var status = 200
        var headers: [String: String] = ["Content-Type": "application/json"]
        var body = Data("{}".utf8)
        /// Fails the connection instead of answering.
        var error: URLError.Code?

        static func json(_ text: String, status: Int = 200) -> Answer { Answer(status: status, body: Data(text.utf8)) }
        static func failure(_ code: URLError.Code) -> Answer { Answer(error: code) }
        static func error(_ status: Int, _ code: String, _ message: String = "no") -> Answer {
            .json(#"{"error":"\#(code)","message":"\#(message)"}"#, status: status)
        }
    }

    struct Seen {
        var method: String
        var url: URL
        var headers: [String: String]
        var body: Data
        var path: String { url.path }
        /// "GET /api/v1/albums?limit=2"
        var line: String { "\(method) \(url.path)" + (url.query.map { "?" + $0 } ?? "") }
        var json: [String: Any]? { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] }
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var _answer: (Seen) -> Answer = { _ in Answer() }
    nonisolated(unsafe) private static var _seen: [Seen] = []
    nonisolated(unsafe) private static var generation = 0
    private static let generationHeader = "x-stub-generation"

    static var answer: (Seen) -> Answer {
        get { lock.withLock { _answer } }
        set { lock.withLock { _answer = newValue } }
    }
    static var seen: [Seen] { lock.withLock { _seen } }
    static var lines: [String] { seen.map(\.line) }
    static func reset() { lock.withLock { _answer = { _ in Answer() }; _seen = []; generation += 1 } }

    static func session() -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [StubServer.self]
        cfg.httpAdditionalHeaders = [generationHeader: String(lock.withLock { generation })]
        return URLSession(configuration: cfg)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        guard request.value(forHTTPHeaderField: Self.generationHeader) == String(Self.lock.withLock { Self.generation }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cancelled))
            return
        }
        // URLProtocol gets an uploaded body as a stream.
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buf, maxLength: buf.count)
                if n <= 0 { break }
                body.append(buf, count: n)
            }
            stream.close()
        }
        var headers = request.allHTTPHeaderFields ?? [:]
        headers[Self.generationHeader] = nil
        let seen = Seen(method: request.httpMethod ?? "GET", url: url, headers: headers, body: body)
        let respond = Self.lock.withLock { Self._seen.append(seen); return Self._answer }
        let answer = respond(seen)
        if let code = answer.error { client?.urlProtocol(self, didFailWithError: URLError(code)); return }
        guard let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: nil, headerFields: answer.headers) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.body)
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// An account kept in memory.
final class MemoryAccountStorage: AccountStorage {
    var saved: Account.Saved?
    init(_ saved: Account.Saved? = nil) { self.saved = saved }
    func load() -> Account.Saved? { saved }
    func save(_ saved: Account.Saved) { self.saved = saved }
    func clear() { saved = nil }
}

let testDevice = DeviceIdentity(id: "device0123456789", name: "Test Phone", kind: .phone)

func userJSON(_ id: String = "u1", name: String = "ada", mustChange: Bool = false) -> String {
    #"{"id":"\#(id)","name":"\#(name)","role":"user","mustChangePassword":\#(mustChange),"avatar":null,"twoStep":false,"email":null}"#
}

extension XCTestCase {
    /// Waits until `condition` holds, at most `seconds`.
    @MainActor
    func eventually(_ seconds: Double = 3, _ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
        for _ in 0..<Int(seconds * 100) where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition(), "did not happen in time", file: file, line: line)
    }
}

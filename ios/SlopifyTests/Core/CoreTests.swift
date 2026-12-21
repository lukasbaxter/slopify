import XCTest
@testable import Slopify

final class AddressTests: XCTestCase {
    func testGuessesSchemeAndTriesTheOther() {
        XCTAssertEqual(Address.candidates("music.example.com").map(\.absoluteString), ["https://music.example.com", "http://music.example.com"])
        XCTAssertEqual(Address.candidates("192.168.1.85:8080").map(\.absoluteString), ["http://192.168.1.85:8080", "https://192.168.1.85:8080"])
        XCTAssertEqual(Address.candidates("debster.local").first?.absoluteString, "http://debster.local")
        XCTAssertEqual(Address.candidates("server").first?.absoluteString, "http://server")
    }
    func testTypedSchemeIsKeptAndNormalised() {
        XCTAssertEqual(Address.candidates(" HTTPS://Music.Example.com:443/ ").map(\.absoluteString), ["https://music.example.com"])
        XCTAssertEqual(Address.candidates("http://h.example.com:80/sub/").map(\.absoluteString), ["http://h.example.com/sub"])
    }
    func testRejectsJunk() {
        XCTAssertEqual(Address.candidates(""), [])
        XCTAssertEqual(Address.candidates("ftp://x.com"), [])
        XCTAssertEqual(Address.candidates("-bad.com"), [])
    }
    func testLANOnly() {
        XCTAssertTrue(Address.isLANOnly(URL(string: "http://192.168.1.85:8080")!))
        XCTAssertTrue(Address.isLANOnly(URL(string: "http://debster.local")!))
        XCTAssertFalse(Address.isLANOnly(URL(string: "http://100.64.1.2")!)) // Tailscale
        XCTAssertFalse(Address.isLANOnly(URL(string: "https://music.example.com")!))
    }
}

final class HomeProofTests: XCTestCase {
    // Expected value from Node: createHmac('sha256', Buffer.from(key,'hex')).update(nonce).digest('hex')
    let key = "9c1e" + String(repeating: "ab", count: 30)
    let nonce = "00112233445566778899aabbccddeeff"
    let proof = "45f6ad170a57486a84d2451f10554db3488f0d95776923bcef656ad681bda23b"

    override func setUp() { StubServer.reset() }

    func testMatchesServerHMAC() {
        XCTAssertEqual(HomeProof.expected(keyHex: key, nonce: nonce), proof)
        XCTAssertTrue(HomeProof.verify(keyHex: key, nonce: nonce, proof: proof.uppercased()))
        XCTAssertFalse(HomeProof.verify(keyHex: key, nonce: nonce, proof: String(proof.dropLast()) + "0"))
        XCTAssertFalse(HomeProof.verify(keyHex: "zz", nonce: nonce, proof: proof))
    }
    func testNonceShape() {
        XCTAssertNotNil(HomeProof.nonce().range(of: "^[0-9a-f]{32}$", options: .regularExpression))
    }

    /// The question goes to the proof route with the account and a fresh number, and with
    /// nothing that says who is asking: no token, no device.
    func testAsksTheProofRouteWithoutAToken() async {
        let key = key
        StubServer.answer = { seen in
            let n = URLComponents(url: seen.url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "n" }?.value ?? ""
            return .json(#"{"proof":"\#(HomeProof.expected(keyHex: key, nonce: n) ?? "")"}"#)
        }
        let home = URL(string: "http://192.168.1.20:8096")!
        let ok = await HomeProof.check(home: home, userId: "u1", keyHex: key, timeout: 2, session: StubServer.session())
        XCTAssertTrue(ok)
        let seen = StubServer.seen[0]
        XCTAssertEqual(seen.path, "/api/v1/server/proof")
        XCTAssertTrue(seen.url.query?.contains("u=u1") == true)
        XCTAssertNil(seen.headers["Authorization"])
        XCTAssertNil(seen.headers["x-device-id"])

        // Another server at that address cannot answer right.
        StubServer.answer = { _ in .json(#"{"proof":"\#(String(repeating: "0", count: 64))"}"#) }
        let wrong = await HomeProof.check(home: home, userId: "u1", keyHex: key, timeout: 2, session: StubServer.session())
        XCTAssertFalse(wrong)
        // From the internet the route does not exist.
        StubServer.answer = { _ in .error(404, "not_found") }
        let outside = await HomeProof.check(home: home, userId: "u1", keyHex: key, timeout: 2, session: StubServer.session())
        XCTAssertFalse(outside)
    }
}

/// The generated models read what the server sends.
final class ModelDecodingTests: XCTestCase {
    static let trackJSON = #"{"id":"t1","title":"Paranoid Android","artists":[{"id":"a1","name":"Radiohead"}],"album":{"id":"al1","title":"OK Computer"},"albumArtist":{"id":"a1","name":"Radiohead"},"trackNo":2,"discNo":1,"year":1997,"durationMs":383000,"genres":["Alternative Rock"],"art":"5f1d","format":{"codec":"FLAC","bitrate":1011000,"sampleRate":44100,"bitDepth":16,"channels":2},"addedAt":1760000000000,"gain":{"track":-6.3,"album":null},"somethingNew":true}"#

    func testTrack() throws {
        let t = try JSONDecoder().decode(Track.self, from: Data(Self.trackJSON.utf8))
        XCTAssertEqual(t.duration, 383)
        XCTAssertEqual(t.gain.track, -6.3)
        XCTAssertNil(t.gain.album)
        XCTAssertEqual(t.artistLine, "Radiohead")
        XCTAssertEqual(t.album.title, "OK Computer")
    }

    func testArtistLineFallsBackToTheAlbumArtist() {
        XCTAssertEqual(makeTrack("x", artists: [("a", "A"), ("b", "B")]).artistLine, "A, B")
        var t = makeTrack("x", artists: [])
        t.albumArtist = ArtistRef(id: "va", name: "Various Artists")
        XCTAssertEqual(t.artistLine, "Various Artists")
    }

    func testAWordTheAppDoesNotKnowDoesNotFail() throws {
        let u = try JSONDecoder().decode(User.self, from: Data(#"{"id":"u","name":"n","role":"owner","mustChangePassword":false,"avatar":null,"twoStep":false,"email":null}"#.utf8))
        XCTAssertEqual(u.role, .unknown("owner"))
    }

    func testPrefsKeepUnknownKeys() throws {
        let json = ##"{"theme":{"accent":"#1ed760"},"normalize":false,"weird":[1,"x",null]}"##
        let p = try JSONDecoder().decode([String: JSONValue].self, from: Data(json.utf8))
        XCTAssertEqual(p["theme"]?["accent"]?.string, "#1ed760")
        XCTAssertEqual(p["normalize"]?.bool, false)
        let back = try JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder().encode(p))
        XCTAssertEqual(back, p)
    }
}

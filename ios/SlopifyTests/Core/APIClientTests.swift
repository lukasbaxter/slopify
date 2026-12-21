import XCTest
@testable import Slopify

@MainActor
final class APIClientTests: XCTestCase {
    override func setUp() { StubServer.reset() }

    private func client(_ base: String = "https://m.example.com", token: String? = "T") -> APIClient {
        APIClient(baseURL: URL(string: base)!, token: token, deviceId: testDevice.id, session: StubServer.session())
    }

    // MARK: addresses

    func testAddressesComeFromTheRoute() throws {
        let api = client()
        XCTAssertEqual(try api.url(Routes.album, params: .init(id: "a b/c"), query: NoValue()).absoluteString,
                       "https://m.example.com/api/v1/albums/a%20b%2Fc")
        XCTAssertEqual(try api.url(Routes.search, params: NoValue(), query: .init(q: "kid a+b", limit: 5)).absoluteString,
                       "https://m.example.com/api/v1/search?limit=5&q=kid%20a%2Bb")
        XCTAssertEqual(try api.url(Routes.albums, params: NoValue(), query: .init()).absoluteString, "https://m.example.com/api/v1/albums",
                       "nothing set: no query")
        XCTAssertThrowsError(try api.url(Routes.album, params: .init(id: ""), query: NoValue()), "an empty id is not an address")
    }

    func testAServerUnderAPathKeepsIt() throws {
        let api = client("http://home.test:8096/music/")
        XCTAssertEqual(try api.url(Routes.health, params: NoValue(), query: NoValue()).absoluteString, "http://home.test:8096/music/api/v1/health")
    }

    func testPicturesArePublicAndSnapToAKeptSize() {
        let api = client()
        XCTAssertEqual(api.artURL("abc", size: 200)?.absoluteString, "https://m.example.com/api/v1/art/abc?size=320")
        XCTAssertEqual(api.artURL("abc", size: 64)?.absoluteString, "https://m.example.com/api/v1/art/abc?size=64")
        XCTAssertEqual(api.artURL("abc", size: 5000)?.absoluteString, "https://m.example.com/api/v1/art/abc?size=1280")
        XCTAssertEqual(api.artURL("abc")?.absoluteString, "https://m.example.com/api/v1/art/abc")
        XCTAssertNil(api.artURL(nil, size: 64))
        XCTAssertNil(api.artURL("", size: 64))
        XCTAssertTrue(StubServer.seen.isEmpty, "no ticket was asked for")
    }

    func testMediaAddressesCarryATicketAndNeverTheToken() async throws {
        let api = client(token: "SECRET")
        StubServer.answer = { _ in .json(#"{"ticket":"tok.9.sig+/=","expiresAt":\#(Date().timeIntervalSince1970 * 1000 + 86_400_000)}"#) }
        let hls = try await api.hlsURL(trackId: "x", max: .aac160, norm: .track)
        XCTAssertEqual(hls.absoluteString, "https://m.example.com/api/v1/stream/x/hls/master.m3u8?max=aac-160&norm=track&t=tok.9.sig%2B%2F%3D")
        let lossless = try await api.hlsURL(trackId: "x", max: .alac, norm: .track)
        XCTAssertEqual(lossless.absoluteString, "https://m.example.com/api/v1/stream/x/hls/master.m3u8?max=alac&t=tok.9.sig%2B%2F%3D", "lossless is never normalised")
        let whole = try await api.wholeFileURL(trackId: "x", variant: .aac320, norm: .album)
        XCTAssertEqual(whole.absoluteString, "https://m.example.com/api/v1/stream/x/whole/aac-320?norm=album&t=tok.9.sig%2B%2F%3D")
        let file = try await api.downloadURL(trackId: "x")
        XCTAssertEqual(file.absoluteString, "https://m.example.com/api/v1/download/x?format=original&t=tok.9.sig%2B%2F%3D")
        let stream = try await api.streamURL(trackId: "x")
        XCTAssertEqual(stream.absoluteString, "https://m.example.com/api/v1/stream/x?t=tok.9.sig%2B%2F%3D")
        for url in [hls, lossless, whole, file, stream] { XCTAssertFalse(url.absoluteString.contains("SECRET")) }
        XCTAssertEqual(StubServer.lines, ["POST /api/v1/stream/ticket"], "one ticket for all of them")
        XCTAssertEqual(StubServer.seen[0].headers["Authorization"], "Bearer SECRET", "the token goes in the header")
    }

    // MARK: calls

    func testHeadersAndBody() async throws {
        let api = client()
        StubServer.answer = { _ in .json(#"{"ok":true}"#) }
        _ = try await api.call(Routes.changePassword, body: .init(current: "old", password: "new-password"))
        let seen = StubServer.seen[0]
        XCTAssertEqual(seen.line, "POST /api/v1/auth/password")
        XCTAssertEqual(seen.headers["Authorization"], "Bearer T")
        XCTAssertEqual(seen.headers["x-device-id"], testDevice.id)
        XCTAssertEqual(seen.headers["Content-Type"], "application/json")
        XCTAssertEqual(seen.json?["current"] as? String, "old")
        XCTAssertEqual(seen.json?["password"] as? String, "new-password")
        XCTAssertNil(seen.headers["x-change-id"], "this route changes nothing the other devices read")
    }

    func testABodyTheContractMakesOptionalIsLeftOut() async throws {
        let api = client()
        StubServer.answer = { _ in .json(#"{"ok":true}"#) }
        _ = try await api.call(Routes.likeTrack, params: .init(id: "t1"))
        let seen = StubServer.seen[0]
        XCTAssertEqual(seen.line, "PUT /api/v1/likes/tracks/t1")
        XCTAssertTrue(seen.body.isEmpty)
        XCTAssertNil(seen.headers["Content-Type"])
        // A change other devices are told about names itself, so its echo can be told apart.
        let id = try XCTUnwrap(seen.headers["x-change-id"])
        XCTAssertTrue(api.isOwnChange(id))
        XCTAssertFalse(api.isOwnChange("someone-else"))
        XCTAssertFalse(api.isOwnChange(nil))
    }

    func testAFileGoesAsItIsAndAFileComesBackAsBytes() async throws {
        let api = client()
        StubServer.answer = { seen in seen.method == "PUT" ? .json(userJSON()) : StubServer.Answer(headers: ["Content-Type": "image/jpeg"], body: Data([1, 2, 3])) }
        let user = try await api.upload(Routes.setAvatar, data: Data([9, 9]), contentType: "image/png")
        XCTAssertEqual(user.name, "ada")
        XCTAssertEqual(StubServer.seen[0].headers["Content-Type"], "image/png")
        XCTAssertEqual(StubServer.seen[0].body, Data([9, 9]))
        let picture = try await api.call(Routes.art, params: .init(id: "abc"), query: .init(size: 64))
        XCTAssertEqual(picture, Data([1, 2, 3]))
    }

    // MARK: errors

    func testTheServersNoBecomesATypedError() async {
        let api = client()
        StubServer.answer = { _ in .error(404, "not_found", "No such album") }
        do {
            _ = try await api.call(Routes.album, params: .init(id: "nope"))
            XCTFail("should throw")
        } catch {
            XCTAssertEqual(error as? APIError, .server(status: 404, code: "not_found", message: "No such album"))
            XCTAssertEqual(error.apiCode, APIError.Code.notFound)
            XCTAssertEqual(error.localizedDescription, "No such album")
        }
    }

    func testAnAnswerThatIsNotTheServersStillHasACode() async {
        let api = client()
        StubServer.answer = { _ in StubServer.Answer(status: 502, headers: ["Content-Type": "text/html"], body: Data("<html>bad gateway</html>".utf8)) }
        do { _ = try await api.call(Routes.library); XCTFail("should throw") } catch {
            XCTAssertEqual((error as? APIError)?.status, 502)
            XCTAssertEqual(error.apiCode, "error")
        }
    }

    func testA401OnASignedInRouteSignsOut() async {
        let api = client()
        var signedOut = 0
        api.onUnauthorized = { signedOut += 1 }
        StubServer.answer = { _ in .error(401, "unauthorized", "Sign in first") }
        do { _ = try await api.call(Routes.me); XCTFail("should throw") } catch {
            XCTAssertEqual((error as? APIError)?.isUnauthorized, true)
        }
        XCTAssertEqual(signedOut, 1)
    }

    func testAWrongPasswordOrCodeDoesNotSignOut() async {
        let api = client()
        var signedOut = 0
        api.onUnauthorized = { signedOut += 1 }
        StubServer.answer = { _ in .error(401, "code_required", "Enter the code from your authenticator app") }
        do {
            _ = try await api.call(Routes.login, body: LoginBody(username: "ada", password: "pw"))
            XCTFail("should throw")
        } catch {
            XCTAssertEqual(error.apiCode, APIError.Code.codeRequired)
        }
        XCTAssertEqual(signedOut, 0, "login is a public route")
    }

    func testA401WithoutATokenDoesNotSignOut() async {
        let api = client(token: nil)
        var signedOut = 0
        api.onUnauthorized = { signedOut += 1 }
        StubServer.answer = { _ in .error(401, "unauthorized") }
        _ = try? await api.call(Routes.me)
        XCTAssertEqual(signedOut, 0)
    }

    func testPasswordChangeRequired() async {
        let api = client()
        var asked = 0
        api.onPasswordChangeRequired = { asked += 1 }
        StubServer.answer = { _ in .error(403, "password_change_required", "Change your password first") }
        do { _ = try await api.call(Routes.library); XCTFail("should throw") } catch {
            XCTAssertEqual(error.apiCode, APIError.Code.passwordChangeRequired)
        }
        XCTAssertEqual(asked, 1)
        // Any other 403 is just an error.
        StubServer.answer = { _ in .error(403, "admin_only") }
        _ = try? await api.call(Routes.listUsers)
        XCTAssertEqual(asked, 1)
    }

    func testUnreachableIsOfflineAndATimeoutSaysNothingAboutTheLink() async {
        let api = client()
        var reach: [Bool] = []
        api.onReachability = { reach.append($0) }
        StubServer.answer = { _ in .failure(.cannotConnectToHost) }
        do { _ = try await api.call(Routes.library); XCTFail("should throw") } catch { XCTAssertEqual(error as? APIError, .offline) }
        XCTAssertEqual(reach, [false])
        StubServer.answer = { _ in .failure(.timedOut) }
        do { _ = try await api.call(Routes.library); XCTFail("should throw") } catch { XCTAssertEqual(error as? APIError, .offline) }
        XCTAssertEqual(reach, [false], "a slow server is not a dead link")
        StubServer.answer = { _ in .error(500, "error") }
        _ = try? await api.call(Routes.library)
        XCTAssertEqual(reach, [false, true], "any answer means the server is there")
    }

    func testAnAnswerOfTheWrongShapeIsADecodingError() async {
        let api = client()
        StubServer.answer = { _ in .json(#"{"unexpected":1}"#) }
        do { _ = try await api.call(Routes.me); XCTFail("should throw") } catch {
            guard case .decoding(let what) = error as? APIError else { return XCTFail("\(error)") }
            XCTAssertTrue(what.hasPrefix("getMe:"))
        }
    }

    // MARK: tickets

    func testATicketIsKeptUntilAnHourIsLeftThenRenewed() async throws {
        var now = 1_000_000.0
        var asked = 0
        let tickets = MediaTickets {
            asked += 1
            return CreateStreamTicketResponse(ticket: "ticket\(asked)", expiresAt: now + 86_400_000)
        }
        tickets.now = { now }
        XCTAssertNil(tickets.current)
        let first = try await tickets.ticket()
        XCTAssertEqual(first, "ticket1")
        XCTAssertEqual(tickets.current, "ticket1")
        now += 86_400_000 - MediaTickets.renewBefore - 1
        let still = try await tickets.ticket()
        XCTAssertEqual(still, "ticket1")
        XCTAssertEqual(asked, 1)
        now += 2   // less than an hour left
        XCTAssertNil(tickets.current)
        let renewed = try await tickets.ticket()
        XCTAssertEqual(renewed, "ticket2")
        XCTAssertEqual(asked, 2)
    }

    func testCallersAtTheSameTimeShareOneRequest() async throws {
        var asked = 0
        let tickets = MediaTickets {
            asked += 1
            try await Task.sleep(for: .milliseconds(30))
            return CreateStreamTicketResponse(ticket: "shared", expiresAt: Date().timeIntervalSince1970 * 1000 + 86_400_000)
        }
        async let a = tickets.ticket()
        async let b = tickets.ticket()
        let got = try await [a, b]
        XCTAssertEqual(got, ["shared", "shared"])
        XCTAssertEqual(asked, 1)
    }

    func testAFailedRequestIsAskedAgainAndATicketDiesWithItsSignIn() async throws {
        var asked = 0
        let tickets = MediaTickets {
            asked += 1
            if asked == 1 { throw APIError.offline }
            return CreateStreamTicketResponse(ticket: "t\(asked)", expiresAt: Date().timeIntervalSince1970 * 1000 + 86_400_000)
        }
        do { _ = try await tickets.ticket(); XCTFail("should throw") } catch { XCTAssertEqual(error as? APIError, .offline) }
        let second = try await tickets.ticket()
        XCTAssertEqual(second, "t2")
        tickets.reset()
        XCTAssertNil(tickets.current)
        let third = try await tickets.ticket()
        XCTAssertEqual(third, "t3")
    }

    func testSigningInAsSomeoneElseDropsTheTicket() async throws {
        let api = client(token: "one")
        StubServer.answer = { seen in .json(#"{"ticket":"for-\#(seen.headers["Authorization"] ?? "")","expiresAt":\#(Date().timeIntervalSince1970 * 1000 + 86_400_000)}"#) }
        let a = try await api.tickets.ticket()
        api.token = "two"
        let b = try await api.tickets.ticket()
        XCTAssertEqual(a, "for-Bearer one")
        XCTAssertEqual(b, "for-Bearer two")
    }
}

import XCTest
@testable import Slopify

final class AccountSettingsLogicTests: XCTestCase {
    func testQualityDefaultsAndFallback() {
        XCTAssertEqual(AccountSettingsLogic.quality(.phoneQuality, prefs: [:]).id, "high")
        XCTAssertEqual(AccountSettingsLogic.quality(.quality, prefs: [:]).id, "original")
        XCTAssertEqual(AccountSettingsLogic.quality(.quality, prefs: ["quality": .string("low")]).id, "low")
        XCTAssertEqual(AccountSettingsLogic.quality(.phoneQuality, prefs: ["phoneQuality": .string("bogus")]).id, "high")
    }

    func testTogglesFollowWeb() {
        XCTAssertTrue(AccountSettingsLogic.normalizeOn([:]))
        XCTAssertFalse(AccountSettingsLogic.normalizeOn(["normalize": .bool(false)]))
        XCTAssertTrue(AccountSettingsLogic.gaplessOn(["gapless": .string("x")]))
        // `{ key: prefs.key === false }`
        XCTAssertEqual(AccountSettingsLogic.togglePatch("normalize", prefs: [:]), ["normalize": .bool(false)])
        XCTAssertEqual(AccountSettingsLogic.togglePatch("normalize", prefs: ["normalize": .bool(false)]), ["normalize": .bool(true)])
        XCTAssertEqual(AccountSettingsLogic.togglePatch("gapless", prefs: ["gapless": .bool(true)]), ["gapless": .bool(false)])
    }

    func testCrossfade() {
        XCTAssertEqual(AccountSettingsLogic.crossfade([:]), 0)
        XCTAssertEqual(AccountSettingsLogic.crossfade(["crossfade": .number(5)]), 5)
        XCTAssertEqual(AccountSettingsLogic.crossfade(["crossfade": .string("8")]), 8)
        XCTAssertEqual(AccountSettingsLogic.crossfade(["crossfade": .bool(true)]), 0)
        XCTAssertEqual(AccountSettingsLogic.crossfadeLabel(0), "Off")
        XCTAssertEqual(AccountSettingsLogic.crossfadeLabel(1), "1 second")
        XCTAssertEqual(AccountSettingsLogic.crossfadeLabel(12), "12 seconds")
    }

    func testScrobbling() {
        func state(lb: String?? = nil, fm: String? = nil, waiting: Int = 0) -> Scrobbling {
            Scrobbling(lastfm: .init(available: true, username: fm),
                       listenbrainz: .init(available: true, connected: lb != nil, username: lb ?? nil), waiting: waiting)
        }
        XCTAssertEqual(AccountSettingsLogic.scrobblingSubtitle(nil), "Off")
        XCTAssertEqual(AccountSettingsLogic.scrobblingSubtitle(state()), "Off")
        XCTAssertEqual(AccountSettingsLogic.scrobblingStatus(state()), "Scrobbling is off until a token is saved.")
        XCTAssertEqual(AccountSettingsLogic.scrobblingSubtitle(state(lb: "ava")), "On, as ava")
        XCTAssertEqual(AccountSettingsLogic.scrobblingStatus(state(lb: "ava")), "Scrobbling as ava.")
        XCTAssertEqual(AccountSettingsLogic.scrobblingSubtitle(state(lb: .some(nil))), "On, as your account")
        XCTAssertEqual(AccountSettingsLogic.scrobblingStatus(state(lb: .some(nil), waiting: 1)), "Scrobbling as your account. 1 play is waiting to be sent.")
        XCTAssertEqual(AccountSettingsLogic.scrobblingStatus(state(lb: "ava", waiting: 3)), "Scrobbling as ava. 3 plays are waiting to be sent.")
        // Last.fm alone also counts as on; ListenBrainz's name wins when both are linked.
        XCTAssertEqual(AccountSettingsLogic.scrobblingSubtitle(state(fm: "fmuser")), "On, as fmuser")
        XCTAssertEqual(AccountSettingsLogic.scrobblingSubtitle(state(lb: "ava", fm: "fmuser")), "On, as ava")
    }

    func testLanguageAndTheme() {
        XCTAssertEqual(AccountSettingsLogic.languageLabel(pick: ""), "Automatic")
        XCTAssertEqual(AccountSettingsLogic.languageLabel(pick: "de"), "Deutsch")
        XCTAssertEqual(AccountSettingsLogic.themeLabel(.default), "Classic")
        XCTAssertEqual(AccountSettingsLogic.themeLabel(ThemeColors(accent: "#123456", bg: "#000000", surface: "#111111", fg: "#ffffff")), "Custom")
        XCTAssertFalse(AccountSettingsLogic.canReset(ThemeColors(accent: "#1ED760", bg: "#121212", surface: "#1f1f1f", fg: "#FFFFFF")))
        XCTAssertTrue(AccountSettingsLogic.canReset(ThemePreset.all[1].colors))
    }

    func testThemeColours() {
        XCTAssertEqual(AccountSettingsLogic.hex(red: 1, green: 0, blue: 0.5), "#ff0080")
        XCTAssertEqual(AccountSettingsLogic.hex(red: 1.2, green: -0.1, blue: 30.0 / 255), "#ff001e", "clamped")
        XCTAssertEqual(AccountSettingsLogic.ThemeKey.allCases.map(\.title), ["Accent", "Background", "Surface", "Text"])
        var c = ThemeColors.default
        c[keyPath: AccountSettingsLogic.ThemeKey.bg.path] = "#000000"
        XCTAssertEqual(c.bg, "#000000")
        XCTAssertEqual(c.accent, ThemeColors.default.accent)
    }

    func testAboutLinks() {
        let a = AccountAboutText.paragraph(version: "1.2", source: "https://example.org/code/", fg: .white)
        let text = String(a.characters)
        XCTAssertTrue(text.hasPrefix("Slopify 1.2 is free software under the GNU AGPL v3."))
        XCTAssertFalse(text.contains("<a>"))
        let links = a.runs.compactMap(\.link).map(\.absoluteString)
        XCTAssertEqual(links, ["https://www.gnu.org/licenses/agpl-3.0.html", "https://example.org/code",
                               "https://example.org/code/blob/main/docs/PRIVACY.md"])
        // A server that names no source gets the licence alone.
        let bare = AccountAboutText.paragraph(version: nil, source: "", fg: .white)
        XCTAssertEqual(String(bare.characters), "Slopify is free software under the GNU AGPL v3.")
        XCTAssertEqual(bare.runs.compactMap(\.link).count, 1)
    }

    func testAccountRules() {
        XCTAssertFalse(AccountSettingsLogic.canRename("  ", current: "ava"))
        XCTAssertFalse(AccountSettingsLogic.canRename(" ava ", current: "ava"))
        XCTAssertTrue(AccountSettingsLogic.canRename("eva", current: "ava"))
        XCTAssertEqual(AccountSettingsLogic.passwordProblem(new: "short", again: "short"), "Use 8 characters or more.")
        XCTAssertEqual(AccountSettingsLogic.passwordProblem(new: "longenough", again: "longenougH"), "The two passwords differ.")
        XCTAssertNil(AccountSettingsLogic.passwordProblem(new: "longenough", again: "longenough"))
        XCTAssertEqual(AccountSettingsLogic.digits(" 123 456\n"), "123456")
        XCTAssertEqual(AccountSettingsLogic.digits("12a"), "12")
    }

    func testDevices() {
        let now: Double = 1_800_000_000_000
        XCTAssertEqual(AccountSettingsLogic.ago(nil, now: now), "never")
        XCTAssertEqual(AccountSettingsLogic.ago(now - 20_000, now: now), "just now")
        XCTAssertEqual(AccountSettingsLogic.ago(now - 5 * 60_000, now: now), "5 min ago")
        XCTAssertEqual(AccountSettingsLogic.ago(now - 3 * 3_600_000, now: now), "3 h ago")
        XCTAssertEqual(AccountSettingsLogic.ago(now - 2 * 86_400_000, now: now), "2 d ago")
        let here = Device(id: "1", name: "Ava's iPhone", kind: .phone, createdAt: 0, lastSeenAt: now - 60_000, expiresAt: now + 1, current: true)
        XCTAssertEqual(AccountSettingsLogic.deviceTitle(here), "Ava's iPhone (this device)")
        XCTAssertEqual(AccountSettingsLogic.deviceLine(here, now: now), "Phone · last seen 1 min ago")
        let tv = Device(id: "2", name: "", kind: .tv, createdAt: 0, lastSeenAt: now - 86_400_000, expiresAt: nil, current: false)
        XCTAssertEqual(AccountSettingsLogic.deviceTitle(tv), "TV")
        XCTAssertEqual(AccountSettingsLogic.deviceLine(tv, now: now), "TV · last seen 1 d ago · never expires")
        XCTAssertEqual(AccountSettingsLogic.kindName(.unknown("fridge")), "fridge")
    }

    func testSharedLinks() {
        let now: Double = 1_800_000_000_000
        func share(url: String, expires: Double, password: Bool = false, subtitle: String? = "Radiohead") -> Share {
            Share(id: "s", url: url, token: "tok", kind: .album, itemId: "al", title: "OK Computer", subtitle: subtitle, art: nil, description: "",
                  createdAt: 0, expiresAt: expires, allowDownload: false, allowOriginal: false, hasPassword: password, maxPlays: nil,
                  playCount: 3, viewCount: 5, lastAccessedAt: nil, owner: .init(id: "u", name: "ava"))
        }
        let utc = Locale(identifier: "en_US")
        let live = AccountSettingsLogic.shareLine(share(url: "/s/tok", expires: now + 86_400_000 * 30, password: true), now: now, locale: utc)
        XCTAssertTrue(live.hasPrefix("Album · Radiohead · ends "), live)
        XCTAssertTrue(live.hasSuffix(" · 3 plays, 5 views · password"), live)
        let over = AccountSettingsLogic.shareLine(share(url: "/s/tok", expires: now - 1, subtitle: nil), now: now, locale: utc)
        XCTAssertTrue(over.hasPrefix("Album · ended "), over)
        // The link is made on the main address, also when the app is on the home one.
        XCTAssertEqual(AccountSettingsLogic.shareURL(share(url: "/s/tok", expires: 0), main: "https://music.example.com/slopify/")?.absoluteString,
                       "https://music.example.com/slopify/s/tok")
        XCTAssertEqual(AccountSettingsLogic.shareURL(share(url: "https://other.example/s/tok", expires: 0), main: "https://music.example.com")?.absoluteString,
                       "https://other.example/s/tok")
        XCTAssertNil(AccountSettingsLogic.shareURL(share(url: "/s/tok", expires: 0), main: nil))
    }

    func testServerAddress() {
        XCTAssertEqual(AccountSettingsLogic.host("https://music.example.com"), "music.example.com")
        XCTAssertEqual(AccountSettingsLogic.host("http://192.168.1.10:8080"), "192.168.1.10:8080")
        XCTAssertEqual(AccountSettingsLogic.host(nil), "")
        XCTAssertEqual(AccountSettingsLogic.homeAddress("  "), .off)
        XCTAssertEqual(AccountSettingsLogic.homeAddress("192.168.1.10:8080"), .address(URL(string: "http://192.168.1.10:8080")!))
        XCTAssertEqual(AccountSettingsLogic.homeAddress("https://home.example.com/"), .address(URL(string: "https://home.example.com")!))
        XCTAssertEqual(AccountSettingsLogic.homeAddress("not an address"), .invalid)
    }

    @MainActor
    func testLogKeepsTheLastLinesAndCutsAReport() {
        let defaults = UserDefaults(suiteName: "account-log-test-\(UUID().uuidString)")!
        let log = AppLog(defaults: defaults, now: { Date(timeIntervalSince1970: 1_797_854_587) })
        log.add("offline")
        XCTAssertEqual(log.lines, ["2026-12-21 12:03:07 offline"])
        for i in 0..<AppLog.kept + 20 { log.add("line \(i)") }
        XCTAssertEqual(log.lines.count, AppLog.kept)
        XCTAssertTrue(log.lines.last?.hasSuffix("line \(AppLog.kept + 19)") == true)
        // Kept between launches.
        XCTAssertEqual(AppLog(defaults: defaults).lines, log.lines)
        let report = AppLog.forReport(log.lines + [String(repeating: "x", count: 3000)])
        XCTAssertEqual(report.count, 300)
        XCTAssertEqual(report.last?.count, 1000)
    }

    /// The drawer closes with the shared swipe (`SwipeDismiss`, leftwards) once it is 30 % of
    /// its width out, at most 80 pt, or on a flick.
    func testDrawerSwipe() {
        XCTAssertTrue(SwipeDismiss.isDismissward(CGPoint(x: -60, y: 10), .left))
        XCTAssertFalse(SwipeDismiss.isDismissward(CGPoint(x: 80, y: 0), .left))
        XCTAssertFalse(SwipeDismiss.shouldDismiss(along: 40, velocity: 0, distance: 80))
        XCTAssertTrue(SwipeDismiss.shouldDismiss(along: 90, velocity: 0, distance: 80))
        XCTAssertTrue(SwipeDismiss.shouldDismiss(along: 40, velocity: 800, distance: 80), "flick")
    }
}

final class AccountProfileLogicTests: XCTestCase {
    func testTexts() {
        XCTAssertEqual(AccountProfileLogic.playlistCount(1), "1 public playlist")
        XCTAssertEqual(AccountProfileLogic.playlistCount(3), "3 public playlists")
        XCTAssertEqual(AccountProfileLogic.initial("lukas"), "L")
        XCTAssertEqual(AccountProfileLogic.initial(nil), "?")
        XCTAssertEqual(AccountProfileLogic.initial(""), "?")
    }

    func testPhotoReencodedAsSmallJPEG() throws {
        let img = UIGraphicsImageRenderer(size: CGSize(width: 2000, height: 1000), format: {
            let f = UIGraphicsImageRendererFormat.default(); f.scale = 1; return f }()).image { c in
            UIColor.red.setFill(); c.fill(CGRect(x: 0, y: 0, width: 2000, height: 1000))
        }
        let jpeg = try XCTUnwrap(AccountProfilePhoto.jpeg(try XCTUnwrap(img.pngData())))
        XCTAssertEqual(Array(jpeg.prefix(2)), [0xFF, 0xD8])
        let back = try XCTUnwrap(UIImage(data: jpeg))
        XCTAssertEqual(back.size.width * back.scale, 1024)
        XCTAssertNil(AccountProfilePhoto.jpeg(Data("nope".utf8)))
    }
}

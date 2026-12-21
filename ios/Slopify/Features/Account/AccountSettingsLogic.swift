import Foundation

/// The pure parts of Settings and its sub-pages. Every read takes the settings object (or the
/// server's answer) so it can be tested without an account.
enum AccountSettingsLogic {
    struct Quality: Hashable, Identifiable {
        var id: String
        var label: String
    }

    static let qualities: [Quality] = [
        Quality(id: "original", label: "Lossless (original file)"),
        Quality(id: "high", label: "Very high (320 kbps)"),
        Quality(id: "normal", label: "Normal (160 kbps)"),
        Quality(id: "low", label: "Low (96 kbps)"),
    ]

    /// Crossfade lengths offered, in seconds; 0 is off.
    static let crossfades: [Int] = [0, 1, 2, 3, 5, 8, 12]

    enum QualityKey: String { case phoneQuality, quality }

    /// The selected quality for a key; unknown ids fall back to the key's default.
    static func quality(_ key: QualityKey, prefs: [String: JSONValue]) -> Quality {
        let raw = prefs[key.rawValue]?.string ?? ""
        let def = key == .phoneQuality ? "high" : "original"
        let id = raw.isEmpty ? def : raw
        return qualities.first { $0.id == id } ?? qualities.first { $0.id == def }!
    }

    /// On unless set to false.
    static func normalizeOn(_ prefs: [String: JSONValue]) -> Bool { prefs["normalize"]?.bool != false }
    static func gaplessOn(_ prefs: [String: JSONValue]) -> Bool { prefs["gapless"]?.bool != false }

    /// The toggle patch: false -> true, anything else -> false.
    static func togglePatch(_ key: String, prefs: [String: JSONValue]) -> [String: JSONValue] {
        [key: .bool(prefs[key]?.bool == false)]
    }

    /// Whole seconds; a number kept as text counts too.
    static func crossfade(_ prefs: [String: JSONValue]) -> Int {
        switch prefs["crossfade"] {
        case .number(let n)?: return n.isFinite ? Int(n) : 0
        case .string(let s)?: return Double(s.trimmingCharacters(in: .whitespaces)).map { $0.isFinite ? Int($0) : 0 } ?? 0
        default: return 0
        }
    }

    static func crossfadeLabel(_ seconds: Int) -> String {
        if seconds <= 0 { return L("Off") }
        if seconds == 1 { return L("1 second") }
        return L("{n} seconds", ["n": seconds])
    }

    // MARK: Scrobbling

    /// Settings row subtitle: "On, as name", from whichever service is linked.
    static func scrobblingSubtitle(_ s: Scrobbling?) -> String {
        guard let s, s.listenbrainz.connected || s.lastfm.username != nil else { return L("Off") }
        let user = s.listenbrainz.connected ? s.listenbrainz.username : s.lastfm.username
        guard let user, !user.isEmpty else { return L("On, as your account") }
        return L("On, as {user}", ["user": user])
    }

    /// The status caption under the token field, with the plays still waiting to be sent.
    static func scrobblingStatus(_ s: Scrobbling?) -> String {
        guard let s, s.listenbrainz.connected else { return L("Scrobbling is off until a token is saved.") }
        var out: String
        if let user = s.listenbrainz.username, !user.isEmpty { out = L("Scrobbling as {user}.", ["user": user]) }
        else { out = L("Scrobbling as your account.") }
        if s.waiting > 0 {
            out += " " + (s.waiting == 1 ? L("1 play is waiting to be sent.") : L("{n} plays are waiting to be sent.", ["n": s.waiting]))
        }
        return out
    }

    // MARK: Language and theme

    /// The Language row subtitle: the native name of the stored pick, or Automatic.
    static func languageLabel(pick: String) -> String {
        Localizer.languages.first { $0.code == pick }?.name ?? L("Automatic")
    }

    /// The Theme row subtitle: the matching preset name, or Custom.
    static func themeLabel(_ colors: ThemeColors) -> String {
        ThemePreset.matching(colors)?.label ?? L("Custom")
    }

    /// "Reset to default" is disabled while the theme already is the default.
    static func canReset(_ colors: ThemeColors) -> Bool { !colors.matches(.default) }

    /// The four colours of a theme, in the order Settings lists them.
    enum ThemeKey: String, CaseIterable, Identifiable {
        case accent, bg, surface, fg
        var id: String { rawValue }

        /// The row title and what the colour paints (translation keys).
        var title: String {
            switch self {
            case .accent: "Accent"
            case .bg: "Background"
            case .surface: "Surface"
            case .fg: "Text"
            }
        }
        var paints: String {
            switch self {
            case .accent: "Play button, likes, the active track"
            case .bg: "The page behind everything"
            case .surface: "Cards, menus, the queue panel"
            case .fg: "Titles and icons"
            }
        }
        var path: WritableKeyPath<ThemeColors, String> {
            switch self {
            case .accent: \.accent
            case .bg: \.bg
            case .surface: \.surface
            case .fg: \.fg
            }
        }
    }

    /// A picked colour as the account keeps it: lowercase `#rrggbb`, components clamped to 0...1.
    static func hex(red: Double, green: Double, blue: Double) -> String {
        func byte(_ v: Double) -> Int { Int((min(1, max(0, v)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }

    // MARK: Account

    /// A name may be saved when it is not blank and differs from the current one.
    static func canRename(_ typed: String, current: String?) -> Bool {
        let name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return !name.isEmpty && name != current
    }

    /// Why a new password cannot be sent, or nil when it can.
    static func passwordProblem(new: String, again: String) -> String? {
        if new.count < 8 { return L("Use 8 characters or more.") }
        if new != again { return L("The two passwords differ.") }
        return nil
    }

    /// The digits of what was typed as a code ("123 456" is six digits).
    static func digits(_ typed: String) -> String { String(typed.unicodeScalars.filter { ("0"..."9").contains($0) }) }

    // MARK: Devices

    static func kindName(_ kind: DeviceKind) -> String {
        switch kind {
        case .web: L("Web browser")
        case .phone: L("Phone")
        case .desktop: L("Desktop app")
        case .tv: L("TV")
        case .service: L("Service")
        case .household: L("Home controller")
        case .unknown(let other): other
        }
    }

    /// "never" / "just now" / "5 min ago" / "3 h ago" / "2 d ago". Times in ms.
    static func ago(_ at: Double?, now: Double) -> String {
        guard let at, at > 0 else { return L("never") }
        let s = ((now - at) / 1000).rounded()
        if s < 60 { return L("just now") }
        if s < 3600 { return L("{n} min ago", ["n": Int((s / 60).rounded())]) }
        if s < 86400 { return L("{n} h ago", ["n": Int((s / 3600).rounded())]) }
        return L("{n} d ago", ["n": Int((s / 86400).rounded())])
    }

    /// A device's name as listed: its own, else its kind; "(this device)" for the one in hand.
    static func deviceTitle(_ d: Device) -> String {
        let name = d.name.isEmpty ? kindName(d.kind) : d.name
        return d.current ? L("{name} (this device)", ["name": name]) : name
    }

    /// "Phone · last seen 5 min ago", with "never expires" for a sign-in that does not end.
    static func deviceLine(_ d: Device, now: Double) -> String {
        var parts = [kindName(d.kind), L("last seen {when}", ["when": ago(d.lastSeenAt, now: now)])]
        if d.expiresAt == nil { parts.append(L("never expires")) }
        return parts.joined(separator: " · ")
    }

    // MARK: Shared links

    static func shareKind(_ kind: PublicShare.Kind) -> String {
        switch kind {
        case .track: L("Song")
        case .album: L("Album")
        case .playlist: L("Playlist")
        case .unknown(let other): other
        }
    }

    /// "Album · Radiohead · ends Mar 4, 2027 · 3 plays, 5 views · password".
    static func shareLine(_ s: Share, now: Double, locale: Locale) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.dateStyle = .medium
        f.timeStyle = .none
        let day = f.string(from: Date(timeIntervalSince1970: s.expiresAt / 1000))
        var parts = [shareKind(s.kind)]
        if let sub = s.subtitle, !sub.isEmpty { parts.append(sub) }
        parts.append(s.expiresAt < now ? L("ended {date}", ["date": day]) : L("ends {date}", ["date": day]))
        parts.append(L("{plays} plays, {views} views", ["plays": s.playCount, "views": s.viewCount]))
        if s.hasPassword { parts.append(L("password")) }
        return parts.joined(separator: " · ")
    }

    /// The whole address of a link: the server gives a path, the main address goes in front
    /// (never the home one, which only works at home).
    static func shareURL(_ s: Share, main: String?) -> URL? {
        if let u = URL(string: s.url), u.scheme != nil { return u }
        guard let main, var base = URLComponents(string: main) else { return nil }
        var path = base.percentEncodedPath
        while path.hasSuffix("/") { path.removeLast() }
        base.percentEncodedPath = path + (s.url.hasPrefix("/") ? s.url : "/" + s.url)
        return base.url
    }

    // MARK: Server address

    /// An address without its scheme, as the Settings row shows it.
    static func host(_ address: String?) -> String {
        guard let address else { return "" }
        return address.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
    }

    enum HomeAddress: Equatable {
        /// Nothing typed: always use the server address.
        case off
        case address(URL)
        case invalid
    }

    /// What a typed home address means. Without a scheme, a LAN name or number gets http.
    static func homeAddress(_ typed: String) -> HomeAddress {
        let s = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return .off }
        guard let url = Address.candidates(s).first else { return .invalid }
        return .address(url)
    }
}

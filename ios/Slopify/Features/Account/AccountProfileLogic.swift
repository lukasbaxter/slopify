import Foundation

/// The words of the Profile page.
enum AccountProfileLogic {
    /// `'1 public playlist'` / `'{n} public playlists'`.
    static func playlistCount(_ n: Int) -> String {
        n == 1 ? L("1 public playlist") : L("{n} public playlists", ["n": n])
    }

    /// First letter, uppercased, or "?".
    static func initial(_ name: String?) -> String {
        guard let c = name?.first else { return "?" }
        return String(c).uppercased()
    }

    /// Minutes the device is behind UTC, as the server's statistics want the listener's day
    /// (JavaScript's `getTimezoneOffset`: 420 in Denver in winter, -60 in Berlin).
    static func tzOffset(_ zone: TimeZone = .current, at date: Date = Date()) -> Int {
        -zone.secondsFromGMT(for: date) / 60
    }
}

import Foundation
import UIKit

// NEXT: (player step) `Player/StreamPolicy.swift` has its own string forms of quality, profile and
// normalize read from the prefs dictionary: use `StreamQuality` and the typed `Prefs` there.

/// The streaming quality a person picks in Settings.
enum StreamQuality: String, Sendable, CaseIterable {
    case original, high, normal, low

    /// The most the adaptive stream may climb to.
    var profile: StreamProfile {
        switch self {
        case .original: .alac
        case .high: .aac320
        case .normal: .aac160
        case .low: .aac96
        }
    }
}

/// The account's settings (theme, quality, language...). They follow the account to every
/// device: kept on the server as one JSON object, and here for a quick start. Keys this app
/// does not know are kept as they are.
///
///     prefs.normalize                               // typed, with the default
///     try await prefs.update(["gapless": false])    // shown at once, then saved
@MainActor @Observable
final class Prefs {
    private(set) var values: [String: JSONValue] = [:]

    @ObservationIgnored private weak var api: APIClient?
    @ObservationIgnored private var userId: String?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let tablet: Bool

    init(defaults: UserDefaults = .standard, tablet: Bool = UIDevice.current.userInterfaceIdiom == .pad) {
        self.defaults = defaults
        self.tablet = tablet
    }

    /// Signed in: this account's settings, starting from the copy kept on the device.
    func attach(api: APIClient, userId: String) {
        self.api = api
        guard userId != self.userId else { return }
        self.userId = userId
        values = defaults.data(forKey: Self.key(userId)).flatMap { try? JSONDecoder().decode([String: JSONValue].self, from: $0) } ?? [:]
    }

    /// Signed out: nothing of the last account stays in memory (its kept copy stays for next time).
    func reset() { api = nil; userId = nil; values = [:] }

    /// Reads them again: at start, and when the socket says "prefs" changed elsewhere.
    func load() async {
        guard let api, let userId else { return }
        guard let got = try? await api.call(Routes.prefs), userId == self.userId else { return }
        took(got)
    }

    /// Changes some settings: shown at once, then saved. A key set to `.null` is removed.
    /// Top-level keys replace; a nested object is passed whole. When the server says no the
    /// local value stays and the error comes back (the screen says "Could not save settings").
    func update(_ patch: [String: JSONValue]) async throws {
        guard let api, let userId else { throw APIError.offline }
        var next = values
        // `removeValue`, not `= nil`: JSONValue takes a nil literal as its own `.null`.
        for (k, v) in patch { if v == .null { next.removeValue(forKey: k) } else { next[k] = v } }
        took(next)
        let saved = try await api.call(Routes.setPrefs, body: patch)
        if userId == self.userId { took(saved) }
    }

    subscript(key: String) -> JSONValue? { values[key] }

    private func took(_ next: [String: JSONValue]) {
        if next != values { values = next }
        if let userId, let data = try? JSONEncoder().encode(next) { defaults.set(data, forKey: Self.key(userId)) }
    }

    private static func key(_ userId: String) -> String { "slopify.prefs." + userId }

    // MARK: Typed

    /// The four theme colours, as the theme store reads them.
    var theme: JSONValue? { values["theme"] }
    /// The person's language pick; nil or "auto" follows the device.
    var language: String? { values["language"]?.string }
    /// Phones read `phoneQuality` (default high), tablets `quality` (default original).
    var quality: StreamQuality { Self.quality(values, tablet: tablet) }
    var normalize: Bool { Self.normalize(values) }
    /// Seconds, 0 to 12.
    var crossfade: Double { min(12, max(0, values["crossfade"]?.double ?? 0)) }
    var gapless: Bool { values["gapless"]?.bool != false }

    nonisolated static func quality(_ values: [String: JSONValue], tablet: Bool) -> StreamQuality {
        let fallback: StreamQuality = tablet ? .original : .high
        return (values[tablet ? "quality" : "phoneQuality"]?.string).flatMap(StreamQuality.init(rawValue:)) ?? fallback
    }

    nonisolated static func normalize(_ values: [String: JSONValue]) -> Bool { values["normalize"]?.bool != false }
}

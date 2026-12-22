import Foundation
import CoreGraphics

/// One shown lyric line. `start` in seconds; `gap` = an inserted "♪".
/// `end` and `words`: the line is timed word by word, and fills in as it is sung.
struct NowPlayingLyricLine: Hashable, Sendable {
    var text: String
    var start: Double?
    var gap = false
    var end: Double?
    var words: NowPlayingKaraoke.Placed?
    /// When each of a break's three dots lights.
    var dots: [Double] = []
}

/// Lyric rules.
enum NowPlayingLyrics {
    static let gapSeconds = 5.0
    /// Lyrics appear slightly early (`LEAD_SECONDS`).
    static let lead = 0.25

    /// Server lines (`startMs`) to seconds. Timed word by word when the server has that and
    /// `wordByWord` (off for Reduce Motion: lines then light as a whole).
    static func lines(_ l: Lyrics, wordByWord: Bool = true) -> [NowPlayingLyricLine] {
        guard wordByWord, let timing = l.timing else {
            return l.lines.map { NowPlayingLyricLine(text: $0.text, start: $0.startMs.map { Double($0) / 1000 }) }
        }
        func s(_ ms: Int) -> Double { Double(ms) / 1000 }
        return timing.lines.map { line in
            let words = line.words.map { w in
                KaraokeWord(text: w.text, start: s(w.startMs), end: s(w.endMs),
                            chars: w.chars?.map { KaraokeChar(char: $0.char, start: s($0.startMs), end: s($0.endMs)) })
            }
            return NowPlayingLyricLine(text: line.text, start: s(line.startMs), end: s(line.endMs), words: NowPlayingKaraoke.place(line.text, words))
        }
    }

    /// How a line timed word by word is drawn: the lit line fills in, and the one before it
    /// keeps filling until its last word is over (the next line lights a moment early).
    static func stage(line i: Int, active: Int) -> NowPlayingKaraokeLine.Stage {
        if i > active { return .upcoming }
        return i >= active - 1 ? .singing : .sung
    }

    /// When each dot of a break from `from` to `to` lights: on the last three bars before the next
    /// line (a bar within 0.4 s of it is the one it is sung on). A break with fewer bars starts with
    /// the missing dots lit. Without the song's bars the dots share the break evenly.
    static func dotTimes(from: Double, to: Double, bars: [Double]) -> [Double] {
        let inside = bars.filter { $0 >= from && $0 <= to - 0.4 }.suffix(3)
        if inside.isEmpty { return (0..<3).map { from + (to - from) * Double($0) / 3 } }
        return Array(repeating: from, count: 3 - inside.count) + inside
    }

    static func bars(_ l: Lyrics) -> [Double] { (l.timing?.bars ?? []).map { Double($0) / 1000 } }

    /// `phoneLines`: blanks dropped; synced gaps longer than `max(5, 2.5 x median spacing)` get a "♪"
    /// (drawn as three dots). A line that says when it ends (timed word by word, or the lyrics mark
    /// its end) is exact about it: the break starts there, when 5 s or more follow before the next
    /// line, or 10 s before the end of the song (`duration`).
    static func phoneLines(_ lines: [NowPlayingLyricLine], duration: Double? = nil, bars: [Double] = []) -> [NowPlayingLyricLine] {
        let kept = lines.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard kept.contains(where: { $0.start != nil }) else { return kept }
        var spacings: [Double] = []
        for i in kept.indices.dropFirst() {
            if let a = kept[i - 1].start, let b = kept[i].start, b - a > 0 { spacings.append(b - a) }
        }
        spacings.sort()
        let median = spacings.isEmpty ? gapSeconds : spacings[spacings.count / 2]
        let threshold = max(gapSeconds, 2.5 * median)
        /// When the line is over, if that is known and it is before the next thing.
        func over(_ l: NowPlayingLyricLine, before: Double) -> Double? {
            guard let s = l.start, let e = l.end, e > s, e < before else { return nil }
            return e
        }
        func gap(at t: Double, to: Double) -> NowPlayingLyricLine {
            NowPlayingLyricLine(text: "♪", start: t, gap: true, dots: dotTimes(from: t, to: to, bars: bars))
        }
        var out: [NowPlayingLyricLine] = []
        if let first = kept.first?.start, first > threshold { out.append(gap(at: 0, to: first)) }
        for (i, l) in kept.enumerated() {
            out.append(l)
            guard i + 1 < kept.count else {
                if let duration, let end = over(l, before: duration), duration - end >= 2 * gapSeconds { out.append(gap(at: end, to: duration)) }
                continue
            }
            guard let a = l.start, let b = kept[i + 1].start else { continue }
            if let end = over(l, before: b) {
                if b - end >= gapSeconds { out.append(gap(at: end, to: b)) }
            } else if b - a > threshold {
                out.append(gap(at: a + min(5, (b - a) / 2), to: b))
            }
        }
        return out
    }

    /// Top edge fade only when scrolled down (> 1 pt) or past the first line (owner rule, web too).
    static func showsTopFade(scrollOffset: CGFloat, activeIndex: Int) -> Bool { scrollOffset > 1 || activeIndex > 0 }

    static func isSynced(_ lines: [NowPlayingLyricLine]) -> Bool { lines.contains { $0.start != nil } }

    /// The time used to pick the line: what is heard (`outputLag`: Bluetooth), a little early.
    /// A lyric a hair early reads as in time; the same error late reads as lagging.
    static func lookupTime(playhead: Double, outputLag: Double = 0) -> Double { playhead - outputLag + lead }

    /// The last line with `start <= at`; -1 before the first.
    static func activeIndex(_ lines: [NowPlayingLyricLine], at: Double) -> Int {
        var idx = -1
        for (i, l) in lines.enumerated() { if let s = l.start, at >= s { idx = i } }
        return idx
    }

    /// Retry delays after a failed fetch: 2, 4, 8 s, then "none".
    static func retryDelay(attempt: Int) -> Double? { attempt < 3 ? 2 * pow(2, Double(attempt)) : nil }
}

/// A new song's lyrics start at the top, always (owner 11-13: also when joining mid-song;
/// following picks up from there as lines light). Once per song: a reload of the same song
/// (sync finished, retry) never moves a list the user has scrolled.
struct NowPlayingLyricsReset: Equatable {
    private(set) var lastTrackId: String?

    /// Call when a song's lyrics have loaded (or failed to). True when the list goes to its top.
    mutating func loaded(trackId: String) -> Bool {
        guard trackId != lastTrackId else { return false }
        lastTrackId = trackId
        return true
    }
}

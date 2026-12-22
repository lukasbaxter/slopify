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
    /// A backing voice sings these same words along with the lead.
    var harmony = false
    /// What a backing voice sings (an echo, an answer) from while this is the line being sung.
    var backing: [NowPlayingBackingLine] = []
}

/// A backing voice's line: shown under a lead line, filling in by its own time.
struct NowPlayingBackingLine: Hashable, Sendable {
    var text: String
    var start: Double
    var end: Double
    var words: NowPlayingKaraoke.Placed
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
        // The lead's lines, each with the backing lines that start while it is the line being
        // sung (before the first lead line: with the first). The same rule as the web's.
        var out: [NowPlayingLyricLine] = []
        var early: [NowPlayingBackingLine] = []
        for line in timing.lines.sorted(by: { $0.startMs < $1.startMs }) {
            let words = line.words.map { w in
                KaraokeWord(text: w.text, start: s(w.startMs), end: s(w.endMs),
                            chars: w.chars?.map { KaraokeChar(char: $0.char, start: s($0.startMs), end: s($0.endMs)) })
            }
            guard line.voice == .backing else {
                out.append(NowPlayingLyricLine(text: line.text, start: s(line.startMs), end: s(line.endMs),
                                               words: NowPlayingKaraoke.place(line.text, words), harmony: line.harmony == true))
                continue
            }
            // Without words of its own, the whole line is one word: it fills evenly from its start to its end.
            let whole = KaraokeWord(text: line.text, start: s(line.startMs), end: s(line.endMs), chars: nil)
            let placed = NowPlayingKaraoke.place(line.text, words) ?? NowPlayingKaraoke.Placed(
                pieces: [.init(before: "", word: whole, whole: NowPlayingKaraoke.isRightToLeft(line.text))], tail: "")
            let backing = NowPlayingBackingLine(text: line.text, start: s(line.startMs), end: s(line.endMs), words: placed)
            if out.isEmpty { early.append(backing) } else { out[out.count - 1].backing.append(backing) }
        }
        if !early.isEmpty, !out.isEmpty { out[0].backing = early + out[0].backing }
        return out
    }

    /// How a line timed word by word is drawn: the lit line fills in, and the one before it
    /// keeps filling until its last word is over (the next line lights a moment early).
    static func stage(line i: Int, active: Int) -> NowPlayingKaraokeLine.Stage {
        if i > active { return .upcoming }
        return i >= active - 1 ? .singing : .sung
    }

    /// `phoneLines`: blanks dropped; synced gaps longer than `max(5, 2.5 x median spacing)` get a "♪".
    static func phoneLines(_ lines: [NowPlayingLyricLine]) -> [NowPlayingLyricLine] {
        let kept = lines.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard kept.contains(where: { $0.start != nil }) else { return kept }
        var spacings: [Double] = []
        for i in kept.indices.dropFirst() {
            if let a = kept[i - 1].start, let b = kept[i].start, b - a > 0 { spacings.append(b - a) }
        }
        spacings.sort()
        let median = spacings.isEmpty ? gapSeconds : spacings[spacings.count / 2]
        let threshold = max(gapSeconds, 2.5 * median)
        var out: [NowPlayingLyricLine] = []
        if let first = kept.first?.start, first > threshold { out.append(NowPlayingLyricLine(text: "♪", start: 0, gap: true)) }
        for (i, l) in kept.enumerated() {
            out.append(l)
            if i + 1 < kept.count, let a = l.start, let b = kept[i + 1].start, b - a > threshold {
                out.append(NowPlayingLyricLine(text: "♪", start: a + min(5, (b - a) / 2), gap: true))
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

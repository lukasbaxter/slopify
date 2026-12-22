import Foundation

/// A word of a line timed word by word. Times in seconds.
struct KaraokeWord: Hashable, Sendable {
    var text: String
    var start: Double
    var end: Double
    /// Every character with its own time, when the source has that.
    var chars: [KaraokeChar]?
}

struct KaraokeChar: Hashable, Sendable {
    var char: String
    var start: Double
    var end: Double
}

/// Lyrics timed word by word: how much of each word is lit at a moment of the song, so the
/// line being sung fills in from the left. The same rules as the web's `karaoke.ts`.
enum NowPlayingKaraoke {
    /// A word and the text between it and the word before (the spaces).
    struct Piece: Hashable, Sendable {
        var before: String
        var word: KaraokeWord
        /// The word lights all at once when it starts: text written right to left is not
        /// filled from the left.
        var whole: Bool
    }

    /// A line cut into its words. Joined (`before` + word, then `tail`) it is the line's text.
    struct Placed: Hashable, Sendable {
        var pieces: [Piece]
        var tail: String
    }

    /// Hebrew, Arabic, Syriac, Thaana, N'Ko and their presentation forms.
    static func isRightToLeft(_ text: String) -> Bool {
        text.unicodeScalars.contains { (0x0590...0x08FF).contains($0.value) || (0xFB1D...0xFDFF).contains($0.value) || (0xFE70...0xFEFC).contains($0.value) }
    }

    /// Where each word is in the line, in order. Nil when the words are not the line's (one is
    /// missing, or there are none): the line then lights as a whole, as lyrics timed by the line do.
    static func place(_ text: String, _ words: [KaraokeWord]) -> Placed? {
        guard !words.isEmpty else { return nil }
        let whole = isRightToLeft(text)
        var pieces: [Piece] = []
        var at = text.startIndex
        for word in words {
            guard !word.text.isEmpty, let found = text.range(of: word.text, options: .literal, range: at..<text.endIndex) else { return nil }
            pieces.append(Piece(before: String(text[at..<found.lowerBound]), word: word, whole: whole))
            at = found.upperBound
        }
        return Placed(pieces: pieces, tail: String(text[at...]))
    }

    private static func within(_ t: Double, _ start: Double, _ end: Double) -> Double {
        end > start ? min(1, max(0, (t - start) / (end - start))) : (t >= start ? 1 : 0)
    }

    /// A word that is drawn out: one of its sounds is held ("awaaay"), so a single letter has
    /// most of the word's time. Filled letter by letter it races to that letter and then seems
    /// stuck on it; such a word is filled evenly instead. The same rule as the web's.
    static func held(_ word: KaraokeWord) -> Bool {
        let length = word.end - word.start
        guard length >= 0.6, let chars = word.chars else { return false }
        return chars.contains { $0.end - $0.start >= 0.4 * length }
    }

    /// How much of a word is lit at `t`, from 0 (nothing) to 1 (all of it). By its characters
    /// where they have times, else evenly over the word. Between two characters it holds.
    /// `cuts`: where each character ends across the word's width (0...1), as drawn; without,
    /// all are equally wide.
    static func lit(_ piece: Piece, at t: Double, cuts: [Double]? = nil) -> Double {
        let word = piece.word
        if t < word.start { return 0 }
        if piece.whole || t >= word.end { return 1 }
        // Characters count only when they spell the word.
        guard let chars = word.chars, !chars.isEmpty, chars.map(\.char).joined() == word.text else { return within(t, word.start, word.end) }
        if held(word) { return within(t, word.start, word.end) }
        func edge(_ i: Int) -> Double {
            if i < 0 { return 0 }
            if let cuts, cuts.count == chars.count { return cuts[i] }
            return Double(i + 1) / Double(chars.count)
        }
        // The furthest any character has got: times that overlap or run backwards never make
        // the fill go back.
        var far = 0.0
        for (i, c) in chars.enumerated() where t > c.start || (t >= c.start && c.end <= c.start) {
            far = max(far, edge(i - 1) + within(t, c.start, c.end) * (edge(i) - edge(i - 1)))
        }
        return far
    }
}

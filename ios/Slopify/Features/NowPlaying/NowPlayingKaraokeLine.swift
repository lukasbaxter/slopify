import SwiftUI

/// Marks a word's glyphs in a laid-out line: which word of the line they are.
private struct KaraokeWordMark: TextAttribute {
    let index: Int
}

/// Draws a line with each word lit up to where the song is and dim from there, with a soft
/// edge. Only the drawing changes with the time: the text is laid out once.
private struct KaraokeRenderer: TextRenderer {
    let pieces: [NowPlayingKaraoke.Piece]
    /// The moment of the song, seconds. Infinite: all lit. Minus infinite: all dim.
    let time: Double
    /// How strong the words still to come are drawn.
    let dim: Double
    /// Width of the soft edge, pt.
    private static let edge: CGFloat = 7

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        // A word is one run, or several when it is broken over two rows.
        var runs: [Int: [Text.Layout.Run]] = [:]
        for line in layout { for run in line { if let mark = run[KaraokeWordMark.self] { runs[mark.index, default: []].append(run) } } }
        for line in layout {
            for run in line {
                guard let mark = run[KaraokeWordMark.self], pieces.indices.contains(mark.index), let mine = runs[mark.index] else {
                    ctx.draw(run)
                    continue
                }
                let piece = pieces[mark.index]
                let f = NowPlayingKaraoke.lit(piece, at: time, cuts: Self.cuts(mine, piece))
                let rect = run.typographicBounds.rect
                // How much of this run is lit: the word's fill, counted along all of its runs.
                let total = mine.reduce(0) { $0 + $1.typographicBounds.width }
                let before = mine.prefix { $0 != run }.reduce(0) { $0 + $1.typographicBounds.width }
                let part = rect.width > 0 ? (f * total - before) / rect.width : f
                if part >= 1 {
                    ctx.draw(run)
                } else if part <= 0 || run.layoutDirection == .rightToLeft {
                    var c = ctx
                    c.opacity = dim
                    c.draw(run)
                } else {
                    // One pass through a mask: full strength up to the edge, `dim` after it.
                    // The edge starts left of the word and ends right of it, so the fill
                    // neither jumps in nor jumps out.
                    var c = ctx
                    let x = rect.minX + part * (rect.width + Self.edge)
                    c.clipToLayer { mask in
                        mask.fill(Path(rect.insetBy(dx: -24, dy: -24)), with: .linearGradient(
                            Gradient(stops: [.init(color: .white, location: 0), .init(color: .white.opacity(dim), location: 1)]),
                            startPoint: CGPoint(x: x - Self.edge, y: 0), endPoint: CGPoint(x: x, y: 0)))
                    }
                    c.draw(run)
                }
            }
        }
    }

    /// Where each character ends across the word as drawn: by its glyphs, when there is one
    /// glyph for every character.
    private static func cuts(_ runs: [Text.Layout.Run], _ piece: NowPlayingKaraoke.Piece) -> [Double]? {
        guard runs.count == 1, let run = runs.first, let chars = piece.word.chars, run.count == chars.count else { return nil }
        let width = run.typographicBounds.width
        guard width > 0 else { return nil }
        var at: CGFloat = 0
        return run.map { glyph in
            at += glyph.typographicBounds.width
            return min(1, Double(at / width))
        }
    }
}

/// One lyric line timed word by word. While it is being sung it redraws on every frame from
/// the player's position, filling in from the left; the line itself is never laid out again
/// for that, so the list around it stays still. Sung: all lit. Still to come: all dim.
struct NowPlayingKaraokeLine: View {
    enum Stage: Equatable { case upcoming, singing, sung }

    let placed: NowPlayingKaraoke.Placed
    let stage: Stage
    /// How strong the words still to come are drawn (the upcoming lines' 50 %).
    var dim = 0.5

    @Environment(Player.self) private var player

    private var text: Text {
        var out = Text(verbatim: "")
        for (i, p) in placed.pieces.enumerated() {
            out = out + Text(verbatim: p.before) + Text(verbatim: p.word.text).customAttribute(KaraokeWordMark(index: i))
        }
        return out + Text(verbatim: placed.tail)
    }

    var body: some View {
        // Paused: a few times a second is enough to follow a seek.
        TimelineView(.animation(minimumInterval: player.isPlaying ? nil : 0.25, paused: stage != .singing)) { _ in
            text.textRenderer(KaraokeRenderer(pieces: placed.pieces, time: time, dim: dim))
        }
    }

    /// What is heard, not what the engine has played.
    private var time: Double {
        switch stage {
        case .upcoming: -.infinity
        case .sung: .infinity
        case .singing: player.positionNow() - player.outputLag()
        }
    }
}

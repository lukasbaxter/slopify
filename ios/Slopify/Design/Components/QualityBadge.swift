import SwiftUI

/// What reaches the listener, as the quality tag says it (UI.md 3.5, 4.3.7).
enum DeliveredFormat {
    /// How this device plays: the file as it is, or the server's adaptive stream.
    enum Mode: Hashable, Sendable { case file, hls }

    /// The format that arrives. Another device of the session is sent the original file; this
    /// one gets it too in `file` mode, else the stream at `profile` (already capped by the
    /// link watch): lossless stays lossless as ALAC, anything else is AAC at that rate.
    static func delivered(_ f: AudioFormat?, onThisDevice: Bool, mode: Mode = .hls, profile: StreamProfile = .aac320) -> AudioFormat? {
        guard let f else { return nil }
        if !onThisDevice || mode == .file { return f }
        if profile == .alac {
            if isLossless(f.codec) { var g = f; g.codec = "ALAC"; return g }
            return f
        }
        let bitrate: Int = switch profile { case .aac160: 160_000; case .aac96: 96_000; default: 320_000 }
        return AudioFormat(codec: "AAC", bitrate: bitrate, sampleRate: nil, bitDepth: nil, channels: f.channels)
    }

    /// The short name of a codec as the tag reader spells it ("MPEG 1 Layer 3" is MP3).
    static func codecName(_ codec: String) -> String {
        let c = codec.lowercased()
        if c.contains("layer 3") || c.contains("mp3") { return "MP3" }
        if c.contains("aac") { return "AAC" }
        if c.contains("vorbis") { return "Vorbis" }
        if c.contains("pcm") { return "WAV" }
        return codec
    }

    static func isLossless(_ codec: String?) -> Bool {
        guard let codec, !codec.isEmpty else { return false }
        return codec.range(of: "flac|alac|pcm|wav|aiff|ape|monkey|wavpack|dsd|dsf", options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// "FLAC 24-bit 96kHz", "FLAC 44.1kHz", "AAC 320kbps", or the bare codec. Nil without a codec.
    static func label(_ f: AudioFormat?) -> String? {
        guard let f, let raw = f.codec, !raw.isEmpty else { return nil }
        let codec = codecName(raw)
        if isLossless(raw) {
            var parts = [codec]
            if let b = f.bitDepth, b > 16 { parts.append("\(b)-bit") }
            if let sr = f.sampleRate, sr > 0 {
                let k = Double(sr) / 1000
                parts.append(k == k.rounded() ? "\(Int(k))kHz" : String(format: "%.1fkHz", k))
            }
            return parts.joined(separator: " ")
        }
        if let br = f.bitrate, br > 0 { return "\(codec) \(ColorMath.jsRound(Double(br) / 1000))kbps" }
        return codec
    }
}

/// The quality tag under the artist in now playing and in the device sheet (UI.md 3.5):
/// 12/500 (11 in the sheet: `small`), line height 14, letter-spacing .02em, one line;
/// `--accent-ink` when lossless, `--fg-dim` otherwise. Hidden when the label is nil.
struct QualityBadge: View {
    var format: AudioFormat?
    var small = false
    @Environment(\.theme) private var theme

    var body: some View {
        if let text = DeliveredFormat.label(format) {
            let lossless = DeliveredFormat.isLossless(format?.codec)
            Text(text)
                .font(.system(size: small ? 11 : 12, weight: .medium))
                .tracking((small ? 11 : 12) * 0.02)
                .lineLimit(1)
                .frame(height: 14)
                .foregroundStyle(lossless ? theme.accentInk : theme.fgDim)
                .accessibilityLabel("\(text), \(lossless ? L("Lossless") : L("Compressed"))")
        }
    }
}

#Preview {
    let flac = AudioFormat(codec: "FLAC", bitrate: nil, sampleRate: 96000, bitDepth: 24, channels: 2)
    VStack(alignment: .leading) {
        QualityBadge(format: flac)
        QualityBadge(format: DeliveredFormat.delivered(flac, onThisDevice: true))
    }
    .padding().background(Theme.default.page)
}

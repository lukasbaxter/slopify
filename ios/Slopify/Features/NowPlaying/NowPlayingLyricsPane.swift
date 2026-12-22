import SwiftUI

/// The now playing Lyrics tab body: the lines follow the song (also when another device plays
/// it), stop following the moment the list is scrolled by hand, and pick up again from the
/// Sync button, a tapped line or the next song.
struct NowPlayingLyricsPane: View {
    let track: Track?
    /// The cover's colour: what a backing voice is written in.
    var tint: RGB?

    @Environment(Player.self) private var player
    @Environment(Connectivity.self) private var connectivity
    @Environment(\.theme) private var theme
    @Environment(\.apiClient) private var api
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    enum LoadState: Equatable { case idle, loading, none, ok }
    @State private var state: LoadState = .idle
    @State private var lines: [NowPlayingLyricLine] = []
    @State private var activeIndex = -1
    @State private var manual = false
    /// How far the list is scrolled down, pt (for the top fade).
    @State private var scrolled: CGFloat = 0
    @State private var reset = NowPlayingLyricsReset()
    /// A one-off jump to the top for the ScrollViewReader (a new song).
    @State private var jump: Jump?
    private struct Jump: Equatable { let id = UUID() }
    /// The line lit when this song's lyrics loaded: following starts from the next one.
    @State private var loadIndex: Int?

    /// The top fade dims the first line, so it only shows once there is something above.
    private var topFade: Bool { NowPlayingLyrics.showsTopFade(scrollOffset: scrolled, activeIndex: activeIndex) }

    private var loadKey: String { track?.id ?? "" }

    private static let topAnchor = "lyrics-top"

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    GeometryReader { g in
                        Color.clear.preference(key: LyricsScrollKey.self, value: -g.frame(in: .named("lyricsScroll")).minY)
                    }
                    .frame(height: 0)
                    content(proxy)
                }
                .padding(.top, 16)
                .padding(.horizontal, 24)
                .padding(.bottom, 48)
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                // On the padded block, not on its first row: a jump "to the top" has to end
                // at offset 0, or the swipe down that closes the lyrics never sees the top.
                .id(Self.topAnchor)
            }
            .coordinateSpace(name: "lyricsScroll")
            .scrollIndicators(.hidden)
            .onPreferenceChange(LyricsScrollKey.self) { y in scrolled = y }
            .simultaneousGesture(DragGesture(minimumDistance: 4).onChanged { _ in if state == .ok { manual = true } })
            .mask(LinearGradient(stops: [.init(color: topFade ? .clear : .black, location: 0), .init(color: .black, location: 0.06),
                                         .init(color: .black, location: 0.92), .init(color: .clear, location: 1)],
                                 startPoint: .top, endPoint: .bottom))
            .overlay(alignment: .bottom) {
                if manual && state == .ok && NowPlayingLyrics.isSynced(lines) {
                    Button {
                        manual = false
                        withAnimation { proxy.scrollTo(activeIndex, anchor: .center) }
                    } label: {
                        Text(L("Sync")).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.onFg)
                            .padding(.vertical, 10).padding(.horizontal, 24)
                            .background(theme.fg, in: Capsule())
                    }
                    .buttonStyle(.pressFade)
                    .accessibilityIdentifier("lyrics-sync")
                    .padding(.bottom, 16)
                    .transition(.opacity.combined(with: .offset(y: 6)))
                }
            }
            .animation(.easeOut(duration: 0.2), value: manual)
            .onChange(of: jump) { _, j in
                guard j != nil else { return }
                proxy.scrollTo(Self.topAnchor, anchor: .top)
            }
            .onChange(of: activeIndex) { _, i in
                // The line lit by the load itself stays put: the list is at its top.
                if let held = loadIndex { loadIndex = nil; if i == held { return } }
                guard !manual, i >= 0 else { return }
                withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo(i, anchor: .center) }
            }
        }
        .task(id: loadKey) { await load() }
        .task(id: "\(loadKey)-tick") { await follow() }
        .onChange(of: track?.id) { _, _ in manual = false }
    }

    @ViewBuilder
    private func content(_ proxy: ScrollViewProxy) -> some View {
        switch state {
        case .loading:
            note(L("Loading lyrics..."))
        case .idle:
            note(L("Play something to see lyrics."))
        case .none:
            if connectivity.offline { note(L("Lyrics aren’t available offline for this song.")) }
            else { note(L("Looks like we don’t have the lyrics for this song.")) }
        case .ok:
            let synced = NowPlayingLyrics.isSynced(lines)
            VStack(alignment: .leading, spacing: 22) {
                if !synced {
                    Text(L("These lyrics aren’t synced to the song yet.")).font(.system(size: 13)).foregroundStyle(theme.fgSub)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 12 - 22)
                }
                ForEach(Array(lines.enumerated()), id: \.offset) { i, l in
                    lineText(l, index: i, synced: synced)
                        .font(.system(size: 24, weight: .bold))
                        .tracking(l.gap ? 2.4 : -0.2)
                        .lineSpacing(24 * 0.3 - 4)
                        .animation(.easeOut(duration: 0.1), value: activeIndex)
                        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            guard let s = l.start else { return }
                            player.seek(to: s)
                            manual = false
                            withAnimation { proxy.scrollTo(i, anchor: .center) }
                        }
                        .id(i)
                        .accessibilityAddTraits(l.start != nil ? .isButton : [])
                        .accessibilityIdentifier("lyric-\(i)")
                        // Which line is lit, for VoiceOver and the UI tests.
                        .accessibilityValue(synced && i == activeIndex ? "now" : "")
                }
            }
            .padding(.bottom, 32)
        }
    }

    /// A line timed word by word fills in as it is sung; any other is lit or dim as a whole.
    @ViewBuilder
    private func lineText(_ l: NowPlayingLyricLine, index i: Int, synced: Bool) -> some View {
        if l.backing.isEmpty {
            leadText(l, index: i, synced: synced)
        } else {
            // A backing voice (an echo, an answer): smaller lines of its own under the lead
            // line, in the cover's colour, each filling in by its own time.
            VStack(alignment: .leading, spacing: 5) {
                leadText(l, index: i, synced: synced)
                ForEach(Array(l.backing.enumerated()), id: \.offset) { _, b in
                    NowPlayingKaraokeLine(placed: b.words, stage: NowPlayingLyrics.stage(line: i, active: activeIndex))
                        .foregroundStyle(backingColor)
                        .font(.system(size: 17, weight: .bold))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("lyric-backing")
                }
            }
        }
    }

    @ViewBuilder
    private func leadText(_ l: NowPlayingLyricLine, index i: Int, synced: Bool) -> some View {
        if let words = l.words {
            NowPlayingKaraokeLine(placed: words, stage: NowPlayingLyrics.stage(line: i, active: activeIndex))
                .foregroundStyle(theme.fg)
                // Sung in harmony: the line glows in the backing voice's colour while it is sung.
                .shadow(color: backingColor.opacity(l.harmony && i == activeIndex ? 0.9 : 0), radius: 3)
        } else {
            Text(l.text).foregroundStyle(!synced || i <= activeIndex ? theme.fg : theme.fg(0.4))
        }
    }

    /// The cover's colour, light enough to read on the dark player.
    private var backingColor: Color { tint.map { ColorMath.clampLightness($0, lo: 0.62, hi: 0.75).color } ?? theme.accent }

    private func note(_ s: String) -> some View {
        Text(s).font(.system(size: 16)).foregroundStyle(theme.fgSub).padding(.vertical, 8)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// A failed ask (timeout, no connection) is not "no lyrics": asked again 2, 4, 8 s later.
    /// Only the server saying it has none (404) ends it at once.
    private func load() async {
        guard let id = track?.id, let api else { state = .idle; lines = []; return }
        state = .loading
        var attempt = 0
        while !Task.isCancelled {
            do {
                let l = try await api.call(Routes.lyrics, params: .init(id: id))
                guard !Task.isCancelled else { return }
                lines = NowPlayingLyrics.phoneLines(NowPlayingLyrics.lines(l, wordByWord: !reduceMotion))
                state = lines.isEmpty ? .none : .ok
                let lit = pick()
                if reset.loaded(trackId: id) { loadIndex = lit; jump = Jump() }
                activeIndex = lit
                return
            } catch {
                guard !Task.isCancelled else { return }
                let gone = (error as? APIError)?.status == 404
                guard !gone, !connectivity.offline, let d = NowPlayingLyrics.retryDelay(attempt: attempt) else {
                    lines = []
                    state = .none
                    if reset.loaded(trackId: id) { jump = Jump() }
                    return
                }
                attempt += 1
                try? await Task.sleep(nanoseconds: UInt64(d * 1_000_000_000))
            }
        }
    }

    /// The active line from the live playhead, ten times a second.
    private func follow() async {
        while !Task.isCancelled {
            let i = pick()
            if i != activeIndex { activeIndex = i }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    private func pick() -> Int {
        guard state == .ok else { return -1 }
        // What is heard, not what the engine has played.
        let at = NowPlayingLyrics.lookupTime(playhead: player.positionNow(), outputLag: player.outputLag())
        return NowPlayingLyrics.activeIndex(lines, at: at)
    }
}

private struct LyricsScrollKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

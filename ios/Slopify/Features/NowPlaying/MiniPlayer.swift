import SwiftUI

/// The floating mini player card. Tap or swipe up opens now playing; swipe left/right skips.
struct MiniPlayer: View {
    @Environment(Player.self) private var player
    @Environment(Navigator.self) private var nav
    @Environment(\.theme) private var theme
    /// The card sits on the cover's colour and keeps the dark tokens on a light theme.
    /// `.darkIsland()` only reaches child views; what this view draws on the card reads them here.
    private var ink: Theme { theme.darkIsland }
    @Environment(\.apiClient) private var api

    @State private var tint: RGB?
    @State private var showDevices = false
    // Swipe to skip: only the art + text follow the finger.
    @State private var skip = SkipSwipeState()
    @State private var nowWidth: CGFloat = 320

    var body: some View {
        VStack(spacing: 0) {
            if let e = player.error { errorBar(e) }
            card.darkIsland()
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("miniplayer")
                .padding(.bottom, Shell.miniPlayerGap)
        }
        .padding(.top, Shell.miniPlayerFade)
        .padding(.horizontal, 8)
        .background(
            LinearGradient(stops: [.init(color: theme.page(0), location: 0),
                                   .init(color: theme.page(0.92), location: 0.27),
                                   .init(color: theme.page, location: 1)],
                           startPoint: .top, endPoint: .bottom)
                .allowsHitTesting(false)
        )
        .bottomSheet(isPresented: $showDevices) { DeviceSheet() }
    }

    // MARK: Card

    private var card: some View {
        let track = player.current
        let ps = NowPlayingSession(player: player)
        return HStack(spacing: 0) {
            now(track, elsewhere: ps.elsewhere)
                .offset(x: skip.dx)
                .opacity(skip.opacity)
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .background(GeometryReader { g in
                    Color.clear.onAppear { nowWidth = g.size.width }.onChange(of: g.size.width) { _, w in nowWidth = w }
                })
            NowPlayingDeviceButton(casting: ps.casting, label: NowPlayingDevices.name(ps.active)) { showDevices = true }
            Button { player.togglePlay() } label: {
                IconView(player.isPlaying ? .pause : .play, size: 20)
                    .foregroundStyle(ink.fg)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.pressPlain)
            .disabled(track == nil)
            .opacity(track == nil ? 0.3 : 1)
            .padding(.trailing, -8)
            .accessibilityLabel(player.isPlaying ? L("Pause") : L("Play"))
            .accessibilityIdentifier("miniplayer.toggle")
        }
        .padding(.horizontal, 8)
        .frame(height: Shell.miniPlayer)
        .background((tint ?? ink.rgb.chip).colorMix(0.55, .black).color)
        .animation(.linear(duration: 0.3), value: tint)
        .overlay(alignment: .bottom) { progressLine.padding(.horizontal, 8) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.row))
        .contentShape(RoundedRectangle(cornerRadius: Radius.row))
        .onTapGesture { nav.nowPlayingOpen = true }
        .swipeToSkip($skip, width: nowWidth, enabled: track != nil, onSwipeUp: { nav.nowPlayingOpen = true }) { s in
            if s == .next { player.next() } else { player.previous() }
        }
        .task(id: tintURL) { tint = await ArtworkColor.shared.mini(tintURL) }
    }

    private var tintURL: URL? { player.current.map { CoverSource($0).url(api, size: 128) } ?? nil }

    private func now(_ track: Track?, elsewhere: String?) -> some View {
        HStack(spacing: 8) {
            Group {
                if let track {
                    CoverImage(.init(track), size: 40, shape: .rounded(Radius.art), placeholder: .cardHover)
                } else {
                    RoundedRectangle(cornerRadius: Radius.art).fill(ink.cardHover)
                }
            }
            .frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 1) {
                Text(track?.title ?? L("Nothing playing"))
                    .textStyle(.miniTitle).foregroundStyle(ink.fg).lineLimit(1)
                    .accessibilityIdentifier("mini-title")
                if let elsewhere {
                    HStack(spacing: 6) {
                        IconView(.cast, size: 13)
                        Marquee(L("Playing on {name}", ["name": elsewhere])).textStyle(.miniArtist)
                    }
                    .foregroundStyle(ink.accentInk)
                    .accessibilityIdentifier("mini-elsewhere")
                } else if let track {
                    Text(track.artistLine).textStyle(.miniArtist).foregroundStyle(ink.fg(0.7)).lineLimit(1)
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        }
    }

    /// 2 pt line, `--fg` over `rgba(fg,.25)`, read from the live playhead.
    private var progressLine: some View {
        // Every frame while it plays: the line glides instead of stepping twice a second.
        TimelineView(.animation(minimumInterval: nil, paused: !player.isPlaying)) { _ in
            // Read the tick so a seek while paused redraws.
            let _ = player.progressTick
            let f = NowPlayingMath.fraction(player.isPlaying ? player.positionNow() : player.position, duration: player.duration)
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Rectangle().fill(ink.fg(0.25))
                    Rectangle().fill(ink.fg).frame(width: g.size.width * f)
                }
            }
            .frame(height: 2)
            .clipShape(RoundedRectangle(cornerRadius: 1))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func errorBar(_ e: String) -> some View {
        Text(e)
            .font(.system(size: 14)).foregroundStyle(theme.danger)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 8).padding(.horizontal, 16)
            .background(theme.dangerBg, in: RoundedRectangle(cornerRadius: 4))
            .padding(.bottom, 8)
            .onTapGesture { player.clearError() }
            .accessibilityAddTraits(.isButton)
            .accessibilityHint(L("Dismiss"))
    }
}

/// The Connect glyph, green while another device plays. With `showName` (now playing) the
/// name follows the glyph then.
struct NowPlayingDeviceButton: View {
    var casting: Bool
    var label: String
    var showName = false
    var action: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                IconView(.connect, size: 24)
                if showName && casting {
                    Marquee(label).font(.system(size: 12, weight: .semibold))
                }
            }
            .foregroundStyle(casting ? theme.accentInk : theme.fg)
            .padding(.horizontal, showName ? 10 : 0)
            .frame(minWidth: 44, minHeight: 44, maxHeight: 44, alignment: showName ? .leading : .center)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressFade)
        .accessibilityLabel(L("Playing on {name}", ["name": label]))
    }
}

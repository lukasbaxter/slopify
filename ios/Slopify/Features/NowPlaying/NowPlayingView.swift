import SwiftUI

/// Full-screen now playing. Always opens on the Album tab; swipe down or the chevron closes it,
/// swipe the art to skip. Everything it does is an intent to the player, so it steers another
/// device the same way it plays here.
struct NowPlayingView: View {
    @Environment(AppModel.self) private var app
    @Environment(Player.self) private var player
    @Environment(SessionClient.self) private var session
    @Environment(Navigator.self) private var nav
    @Environment(Likes.self) private var likes
    @Environment(Prefs.self) private var prefs
    @Environment(OfflineStore.self) private var offline
    @Environment(\.theme) private var pageTheme
    /// Now playing sits on the cover's colour and keeps the dark tokens on a light theme.
    /// `.darkIsland()` only reaches child views; what this view draws itself reads them here.
    private var theme: Theme { pageTheme.darkIsland }
    @Environment(\.apiClient) private var api
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    enum Tab { case album, lyrics }
    @State private var tab: Tab = .album
    @State private var npColor: RGB?
    @State private var backdropScrim: Double = 0
    @State private var from: NowPlayingFrom = .fallback
    // Swipe down to close, swipe the art to skip.
    @State private var drag: CGFloat = 0
    @State private var skip = SkipSwipeState()
    @State private var artWidth: CGFloat = 320
    // Scrub.
    @State private var scrub: Double?
    @State private var scrubbing = false
    @State private var scrubRelease: Task<Void, Never>?
    // Sheets.
    @State private var menu: MenuSheet?
    @State private var showDevices = false
    @State private var dialog: NameDialog?

    private var ps: NowPlayingSession { NowPlayingSession(player: player) }

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .top) {
                background(g)
                    .frame(width: g.size.width, height: g.size.height)
                VStack(spacing: 0) {
                    topRow
                    if tab == .album {
                        stage
                        bottomBlock
                    } else {
                        NowPlayingLyricsPane(track: player.current, tint: npColor)
                            .frame(maxHeight: .infinity)
                    }
                }
            }
            // Nothing inside may widen the page past the screen.
            .frame(width: g.size.width, height: g.size.height)
            .offset(y: drag)
            // The lyric lines' scroll view holds it back until they are at their top.
            .swipeToDismiss(offset: $drag, distance: Gestures.nowPlayingDismissDistance, rubberBand: false, canBegin: { _ in
                !scrubbing && menu == nil && !showDevices
            }) {
                switch NowPlayingMath.swipeDown(lyricsShowing: tab == .lyrics) {
                case .close: SwipeDismiss.slideOut($drag, to: g.size.height + g.safeAreaInsets.top + g.safeAreaInsets.bottom) { close() }
                case .showCover: withAnimation(Motion.snapBack) { drag = 0; tab = .album }
                }
            }
        }
        // The web unmounts now playing as the queue opens: hide it under the queue so the queue's
        // swipe-down shows the page behind, not this.
        .opacity(nav.queueOpen ? 0 : 1)
        .darkIsland()
        .presentationBackground(.clear)
        .contextMenuSheet($menu)
        .nameDialog($dialog)
        .bottomSheet(isPresented: $showDevices) { DeviceSheet() }
        .onChange(of: player.context, initial: true) { _, ctx in from = NowPlayingFrom.resolve(ctx, previous: from) }
        .task(id: colorURL) {
            let c = await ArtworkColor.shared.vibrant(colorURL)
            withAnimation(.linear(duration: 0.3)) { npColor = c }
            await loadBackdropScrim()
        }
        // A new song: the thumb is the new song's, not where the last one was dragged to.
        .onChange(of: player.currentEntry?.id) { _, _ in
            guard !scrubbing else { return }
            scrubRelease?.cancel(); scrub = nil
        }
    }

    // MARK: Background

    @ViewBuilder
    private func background(_ g: GeometryProxy) -> some View {
        if tab == .album {
            let np = npColor ?? Theme.Fixed.nowPlayingFallback
            LinearGradient(stops: [.init(color: np.color, location: 0),
                                   .init(color: np.colorMix(0.55, theme.rgb.page).color, location: 0.45),
                                   .init(color: theme.page, location: 1)],
                           startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
        } else {
            ZStack {
                theme.page
                if let t = player.current {
                    CoverImage(.init(t), size: 320, shape: .rounded(0), placeholder: .none)
                        .scaleEffect(1.1)
                        .blur(radius: 60)
                        // CSS brightness() multiplies; SwiftUI .brightness() adds and crushed it to black.
                        .colorMultiply(Color(white: NowPlayingMath.lyricsBackdropBrightness))
                        .saturation(NowPlayingMath.lyricsBackdropSaturation)
                        .padding(-60)
                        .overlay { Color.black.opacity(backdropScrim).animation(.easeInOut(duration: 0.3), value: backdropScrim) }
                        .id(t.id)
                        .transition(.opacity.animation(reduceMotion ? nil : .easeInOut(duration: 0.9)))
                }
            }
            .clipped()
            .ignoresSafeArea()
        }
    }

    /// Average cover colour -> scrim that keeps light covers readable under white lyrics.
    private func loadBackdropScrim() async {
        guard let u = colorURL, let data = await ImageLoader.shared.data(u), !Task.isCancelled,
              let px = ArtworkColor.pixels(data, side: 8), let avg = NowPlayingMath.averageColor(px) else { backdropScrim = 0; return }
        backdropScrim = NowPlayingMath.lyricsScrimOpacity(average: avg)
    }

    private var colorURL: URL? { player.current.map { CoverSource($0).url(api, size: 320) } ?? nil }

    // MARK: Top row (.fs-top)

    private var topRow: some View {
        HStack(spacing: 0) {
            Button {
                if tab == .lyrics { tab = .album } else { close() }
            } label: {
                IconView(.chevronDown, size: 24).foregroundStyle(theme.fg).frame(width: 44, height: 44)
            }
            .buttonStyle(.pressFade)
            .accessibilityLabel(L("Close"))
            VStack(spacing: 0) {
                if tab == .album {
                    Text(from.kind.uppercased())
                        .font(.system(size: 11, weight: .medium)).tracking(0.88)
                        .foregroundStyle(theme.fg(0.7))
                    Text(from.name).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                } else {
                    Text(player.current?.title ?? "").font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                    Text(player.current?.artistLine ?? "").font(.system(size: 13)).foregroundStyle(theme.fgSub)
                }
            }
            .lineLimit(1)
            .padding(.horizontal, 4)
            .frame(minWidth: 0, maxWidth: .infinity)
            Button { openMenu() } label: {
                IconView(.dots24, size: 24).foregroundStyle(theme.fg).frame(width: 44, height: 44)
            }
            .buttonStyle(.pressFade)
            .disabled(player.current == nil)
            .opacity(player.current == nil ? 0.35 : 1)
            .accessibilityLabel(L("More"))
        }
        .padding(.top, 4)
        .padding(.horizontal, 16)
        .frame(minHeight: 56)
    }

    // MARK: Stage (.fs-stage)

    private var stage: some View {
        GeometryReader { g in
            let side = max(0, min(g.size.width - 48, g.size.height - 24))
            SteadyArt(track: player.current, api: api)
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: Radius.panel))
                .offset(x: skip.dx)
                .opacity(skip.opacity)
                .padding(.top, 24)
                .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .contentShape(Rectangle())
                .onAppear { artWidth = g.size.width }
                .onChange(of: g.size.width) { _, w in artWidth = w }
        }
        .frame(maxHeight: .infinity)
        .swipeToSkip($skip, width: artWidth, enabled: player.current != nil) { s in
            if s == .next { player.next() } else { player.previous() }
        }
    }

    // MARK: Bottom block (.fs-bottom)

    private var bottomBlock: some View {
        VStack(spacing: 0) {
            meta.padding(.bottom, 16)
            seek.padding(.top, -20).padding(.bottom, 8)
            controls.padding(.bottom, 24)
            phoneRow
        }
        .padding(.top, 24)
        .padding(.horizontal, 24)
        .padding(.bottom, 16)
    }

    private var meta: some View {
        let t = player.current
        return HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                Marquee(t?.title ?? L("Nothing playing"))
                    .font(.system(size: 24, weight: .bold)).tracking(-0.3)
                    .foregroundStyle(theme.fg)
                    .accessibilityIdentifier("np-title")
                if let t {
                    NowPlayingArtistLinks(track: t) { id in nav.open(.artist(id: id)) }
                        .font(.system(size: 16)).foregroundStyle(theme.fgSub)
                        .padding(.top, 2)
                    QualityBadge(format: ps.deliveredFormat(t, planned: NowPlayingQuality.planned(t, prefs: prefs, offline: offline)))
                        .padding(.top, 6)
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            if let t {
                let liked = likes.isLiked(t.id)
                Button { TrackMenuBuilder(app: app) { dialog = $0 }.like(t) } label: {
                    IconView(.heart, filled: liked, size: 24).foregroundStyle(theme.fg).frame(width: 44, height: 44)
                }
                .buttonStyle(.pressFade)
                .padding(.trailing, -10)
                .accessibilityLabel(liked ? L("Remove from Liked Songs") : L("Save to Liked Songs"))
                .accessibilityIdentifier("np-like")
            }
        }
    }

    // MARK: Seek bar (.fs-seek)

    private var seek: some View {
        // Every frame while it plays: the bar glides instead of stepping twice a second. The
        // position is the player's: this phone's own sound, or the other device's on the
        // server's clock.
        TimelineView(.animation(minimumInterval: nil, paused: !(player.isPlaying && scrub == nil))) { _ in
            // Read the tick so a paused seek redraws, but never `.id` it: a new identity every
            // 0.5 s cancels the drag in progress (owner, 11-11: the handle let go mid-drag).
            let _ = player.progressTick
            let duration = player.duration
            let shown = scrub ?? min(player.isPlaying ? player.positionNow() : player.position, duration)
            let f = NowPlayingMath.fraction(shown, duration: max(1, duration))
            VStack(spacing: 0) {
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Rectangle().fill(theme.fg(0.3)).frame(height: 4)
                        Rectangle().fill(theme.fg).frame(width: g.size.width * f, height: 4)
                        Circle().fill(theme.fg).frame(width: 12, height: 12)
                            .scaleEffect(scrubbing ? 1.34 : 1)
                            .animation(.easeOut(duration: 0.12), value: scrubbing)
                            .offset(x: g.size.width * f - 6)
                    }
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .gesture(scrubGesture(width: g.size.width, duration: duration))
                }
                .frame(height: 44)
                .padding(.bottom, -14)
                HStack {
                    Text(NowPlayingMath.time(shown))
                    Spacer()
                    Text(NowPlayingMath.remaining(shown, duration: duration))
                }
                .font(.system(size: 11).monospacedDigit())
                .foregroundStyle(theme.fgSub)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("Seek"))
        .accessibilityValue(NowPlayingMath.time(player.position))
        .accessibilityAdjustableAction { dir in
            let step: Double = dir == .increment ? 15 : -15
            player.seek(to: max(0, min(player.duration, player.positionNow() + step)))
        }
    }

    private func scrubGesture(width: CGFloat, duration: Double) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .local)
            .onChanged { v in
                if !scrubbing {
                    scrubbing = true
                    scrubRelease?.cancel()
                }
                scrub = NowPlayingMath.scrubValue(x: v.location.x, width: width, duration: duration)
            }
            .onEnded { v in
                let value = NowPlayingMath.scrubValue(x: v.location.x, width: width, duration: duration)
                scrub = value
                scrubbing = false
                player.seek(to: value)
                scrubRelease?.cancel()
                scrubRelease = Task {
                    // The thumb stays where it was let go until the player is there too.
                    let started = Date()
                    while !Task.isCancelled, Date().timeIntervalSince(started) < NowPlayingMath.scrubHoldMax {
                        try? await Task.sleep(nanoseconds: 50_000_000)
                        if NowPlayingMath.scrubSettled(position: player.positionNow(), target: value) { break }
                    }
                    guard !Task.isCancelled else { return }
                    scrub = nil
                }
            }
    }

    // MARK: Transport (.fs-controls)

    private var controls: some View {
        HStack(spacing: 0) {
            Button { player.setShuffle(player.shuffle.nowPlayingNext) } label: {
                ShuffleGlyph(mode: player.shuffle.nowPlayingGlyph, size: 24)
                    .foregroundStyle(player.shuffle == .off ? theme.fg : theme.accentInk)
                    .frame(width: 44, height: 44)
            }
            .padding(.leading, -6)
            .accessibilityLabel(L("Shuffle"))
            .accessibilityValue(player.shuffle.rawValue)
            Spacer(minLength: 0)
            Button { player.previous() } label: {
                IconView(.previous, size: 32).foregroundStyle(theme.fg).frame(width: 44, height: 44)
            }
            .accessibilityLabel(L("Previous"))
            Spacer(minLength: 0)
            Button { player.togglePlay() } label: {
                IconView(player.isPlaying ? .pause : .play, size: 28)
                    .foregroundStyle(theme.onFg)
                    .frame(width: 64, height: 64)
                    .background(theme.fg, in: Circle())
            }
            .accessibilityLabel(player.isPlaying ? L("Pause") : L("Play"))
            Spacer(minLength: 0)
            Button { player.next() } label: {
                IconView(.next, size: 32).foregroundStyle(theme.fg).frame(width: 44, height: 44)
            }
            .accessibilityLabel(L("Next"))
            Spacer(minLength: 0)
            Button { player.setRepeat(player.repeatMode.nowPlayingNext) } label: {
                RepeatGlyph(mode: player.repeatMode.nowPlayingGlyph, size: 24)
                    .foregroundStyle(player.repeatMode == .off ? theme.fg : theme.accentInk)
                    .frame(width: 44, height: 44)
            }
            .padding(.trailing, -6)
            .accessibilityLabel(L("Repeat"))
            .accessibilityValue(player.repeatMode.rawValue)
        }
        .buttonStyle(.pressFade)
    }

    // MARK: Bottom row (.fs-phone-row)

    private var phoneRow: some View {
        let ps = ps
        return HStack(spacing: 0) {
            NowPlayingDeviceButton(casting: ps.casting, label: NowPlayingDevices.name(ps.active), showName: true) { showDevices = true }
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .padding(.leading, -10)
            Button { tab = .lyrics } label: {
                IconView(.lyrics24, size: 24).foregroundStyle(tab == .lyrics ? theme.accentInk : theme.fg).frame(width: 44, height: 44)
            }
            .accessibilityLabel(L("Lyrics"))
            Button { nav.queueOpen = true } label: {
                IconView(.queue24, size: 24).foregroundStyle(theme.fg).frame(width: 44, height: 44)
            }
            .padding(.trailing, -10)
            .accessibilityLabel(L("Queue"))
        }
        .buttonStyle(.pressFade)
    }

    // MARK: Closing

    private func close() { nav.nowPlayingOpen = false }

    // MARK: Menu

    private func openMenu() {
        guard let t = player.current else { return }
        let menus = NowPlayingMenus(menus: TrackMenuBuilder(app: app) { dialog = $0 }, now: session.serverNow())
        menu = menus.nowPlaying(t)
    }
}

/// The big cover: keeps the previous song's art until the new one has loaded, paints the 320
/// copy then swaps in the 640 one, and fades each new song in (0.45 s: opacity .4 -> 1,
/// scale .985 -> 1).
private struct SteadyArt: View {
    let track: Track?
    let api: APIClient?
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var image: UIImage?
    @State private var shownId: String?
    @State private var fadeIn = true

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                theme.fg(0.08)
            }
        }
        .opacity(fadeIn ? 1 : 0.4)
        .scaleEffect(fadeIn ? 1 : 0.985)
        .task(id: track?.id) { await load() }
        .accessibilityHidden(true)
    }

    private func load() async {
        guard let track else { image = nil; shownId = nil; return }
        let src = CoverSource(track)
        let lo = src.url(api, size: 320), hi = src.url(api, size: 640)
        var first = true
        for u in [lo, hi].compactMap({ $0 }) {
            let img: UIImage?
            if let c = ImageLoader.shared.cached(u) { img = c } else { img = await ImageLoader.shared.image(u) }
            guard !Task.isCancelled else { return }
            guard let img else { continue }
            if first && shownId != track.id {
                // A new song: run the fade once; the hi swap does not re-run it.
                image = img
                shownId = track.id
                if !reduceMotion {
                    fadeIn = false
                    withAnimation(.easeOut(duration: 0.45)) { fadeIn = true }
                }
            } else {
                image = img
            }
            first = false
        }
        if shownId != track.id { image = nil; shownId = track.id }
    }
}

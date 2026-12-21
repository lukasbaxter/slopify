import SwiftUI
import UIKit

/// Detail-page chrome (UI.md 2.6, 6.0.14): a scroll view under a floating top bar whose colour
/// and centred title fade in with scroll. Wrap a pushed page in it; put a `HeroHeader` (or any
/// view marked `.reportsHeroHeight()`) first so the fade span follows the hero.
///
///     DetailScaffold(title: album.name, heroColor: hero) {
///         HeroHeader(color: hero) { ... }
///         ActionRow(heroColor: hero) { ... } trailing: { ... }
///         tracks
///     }
///
/// - `progress = clamp((scrollTop - 40) / span, 0, 1)`, `span = max(120, heroHeight - 60)`,
///   160 without a hero. Bar = `color-mix(hero 55%, page)` at `progress`; title at `2p - 1`.
/// - `.artist`: the back disc (black 50 % + blur) until fully scrolled. `.liked`: never a bar
///   or title. `.solid`: Settings, bar `--bg-base` and title always on. `.hidden`: no bar.
/// - The system navigation bar is hidden; Back uses `dismiss` unless `onBack` is given.
///   Swipe right anywhere goes back (`SwipeBack`; the edge swipe: extension below).
/// - `onRefresh`: pull to refresh (pages whose content comes from the server).
struct DetailScaffold<Content: View>: View {
    enum BarStyle: Sendable { case standard, artist, liked, solid, hidden }

    var title: String
    /// The page's `--hero` (already tinted). Nil: the page has no hero.
    var heroColor: RGB?
    var barStyle: BarStyle = .standard
    var onBack: (() -> Void)? = nil
    var onRefresh: (() async -> Void)? = nil
    @ViewBuilder var content: () -> Content

    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @State private var scrollTop: CGFloat = 0
    @State private var heroHeight: CGFloat = 0

    init(title: String, heroColor: RGB? = nil, barStyle: BarStyle = .standard, onBack: (() -> Void)? = nil,
         onRefresh: (() async -> Void)? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.title = title; self.heroColor = heroColor; self.barStyle = barStyle; self.onBack = onBack
        self.onRefresh = onRefresh; self.content = content
    }

    /// The fade math, exposed for tests.
    static func progress(scrollTop: CGFloat, heroHeight: CGFloat?) -> CGFloat {
        let span = heroHeight.map { max(120, $0 - 60) } ?? 160
        return min(1, max(0, (scrollTop - 40) / span))
    }

    static func titleOpacity(_ p: CGFloat) -> CGFloat { min(1, max(0, p * 2 - 1)) }

    var body: some View {
        GeometryReader { outer in
            let topInset = outer.safeAreaInsets.top
            let hasHero = heroColor != nil && heroHeight > 0
            let p = barStyle == .solid ? 1 : Self.progress(scrollTop: scrollTop, heroHeight: hasHero ? heroHeight : nil)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if heroColor == nil { Color.clear.frame(height: Shell.topBar + topInset) }
                    content()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, Shell.contentBottom)
            }
            .scrollIndicators(.hidden)
            .modifier(PullToRefresh(action: onRefresh))
            .ignoresSafeArea(edges: .top)
            .environment(\.detailTopInset, topInset)
            // Asked of the scroll view itself: a frame read through a preference no longer
            // follows the scroll on iOS 27, and the bar then never fades in.
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y + $0.contentInsets.top } action: { _, top in scrollTop = top }
            .onPreferenceChange(HeroHeightKey.self) { heroHeight = $0 }
            .overlay(alignment: .top) {
                if barStyle != .hidden { topBar(progress: p, topInset: topInset, hasHero: hasHero) }
            }
        }
        .background(theme.page.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    @ViewBuilder
    private func topBar(progress p: CGFloat, topInset: CGFloat, hasHero: Bool) -> some View {
        // Over a hero the bar keeps the dark tokens on a light theme. `BarIsland` below only
        // reaches child views, so what is drawn here takes them by hand.
        let theme = hasHero ? theme.heroIsland : theme
        let barColor: Color = {
            if barStyle == .solid { return theme.bgBase }
            if let h = heroColor { return h.colorMix(0.55, theme.rgb.page).color }
            return theme.page
        }()
        let showBar = barStyle != .liked
        ZStack {
            if showBar { barColor.opacity(p) }
            HStack(spacing: 0) {
                Button { (onBack ?? { dismiss() })() } label: {
                    IconView(.backChevron, size: 18).foregroundStyle(theme.fg)
                        .frame(width: 32, height: 32)
                        .background {
                            if barStyle == .artist {
                                Circle().fill(.black.opacity(p >= 1 ? 0 : 0.5)).background(.ultraThinMaterial.opacity(p >= 1 ? 0 : 1), in: Circle())
                            }
                        }
                        .animation(.linear(duration: 0.15), value: p >= 1)
                        .frame(width: 48, height: Shell.topBar)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressFade)
                .padding(.leading, Spacing.gutter - 8)
                .accessibilityLabel(L("Go back"))
                // The title is the bar's heading for VoiceOver whether it has faded in or not. That
                // also keeps the bar from being one element: alone in it, the chevron answered
                // with the whole bar as its frame, and a tap by assistive tech landed mid-bar.
                Color.clear.frame(maxWidth: .infinity)
                    .overlay {
                        Text(title).textStyle(.barTitle).foregroundStyle(theme.fg).lineLimit(1)
                            .opacity(showBar ? (barStyle == .solid ? 1 : Self.titleOpacity(p)) : 0)
                    }
                    .allowsHitTesting(false)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(title)
                    .accessibilityAddTraits(.isHeader)
                Color.clear.frame(width: 48 + Spacing.gutter - 8, height: 1)
            }
            .frame(height: Shell.topBar)
            .padding(.top, topInset)
        }
        .frame(height: Shell.topBar + topInset)
        .frame(maxWidth: .infinity)
        // The bar is never a row: a swipe on it goes back instead of queueing what scrolled under it.
        .contentShape(Rectangle())
        .ignoresSafeArea(edges: .top)
        .modifier(BarIsland(hero: hasHero))
    }
}

/// `.refreshable` only when there is something to refresh.
struct PullToRefresh: ViewModifier {
    var action: (() async -> Void)?
    func body(content: Content) -> some View {
        if let action { content.refreshable { await action() } } else { content }
    }
}

/// Over a hero the bar keeps the dark tokens; without one on a light theme it is a plain page bar.
private struct BarIsland: ViewModifier {
    let hero: Bool
    func body(content: Content) -> some View { if hero { content.heroIsland() } else { content } }
}

struct HeroHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

private struct TopInsetKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }

extension EnvironmentValues {
    /// Inside a `DetailScaffold`: the top safe-area inset (heroes pad by `56 + inset`).
    var detailTopInset: CGFloat {
        get { self[TopInsetKey.self] }
        set { self[TopInsetKey.self] = newValue }
    }
}

extension View {
    /// Mark the page's hero so the top bar's fade span follows its height.
    func reportsHeroHeight() -> some View {
        background(GeometryReader { g in Color.clear.preference(key: HeroHeightKey.self, value: g.size.height) })
    }

    /// Bottom padding of root scroll views so the last row clears the mini player and tab bar.
    func shellContentPadding() -> some View { padding(.bottom, Shell.contentBottom) }
}

#Preview("Detail scaffold") {
    NavigationStack {
        DetailScaffold(title: "OK Computer", heroColor: ColorMath.phoneHero("#1e3264")) {
            HeroHeader(color: ColorMath.phoneHero("#1e3264")!, title: "OK Computer") {
                LikedCover()
            } meta: {
                Text("Album • 1997")
            }
            ActionRow(heroColor: ColorMath.phoneHero("#1e3264")!) {
                IconButton(.heart, label: "Save") {}
                IconButton(.dots24, label: "More") {}
            } trailing: {
                IconButton(label: "Shuffle", action: {}) { ShuffleGlyph(mode: .off, size: 24) }
                BigPlayButton(playing: false) {}
            }
            ForEach(0..<20, id: \.self) { i in TrackRow(track: .preview("Track \(i)"), onMore: {}) }
        }
    }
}

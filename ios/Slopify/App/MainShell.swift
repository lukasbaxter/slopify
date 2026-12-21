import SwiftUI

/// Phone shell (UI.md 2.3): three tab stacks, floating mini player above a custom tab bar,
/// now playing / queue as full-screen layers and the account drawer.
struct MainShell: View {
    @Environment(Navigator.self) private var nav
    @Namespace private var homeZoom

    var body: some View {
        @Bindable var nav = nav
        ZStack(alignment: .bottom) {
            ZStack {
                tabStack(.home) { HomeView() }
                tabStack(.search) { SearchView() }
                tabStack(.library) { LibraryView() }
            }
            VStack(spacing: 0) {
                MiniPlayer()
                ShellTabBar()
            }
        }
        .ignoresSafeArea(.keyboard)
        .fullScreenCover(isPresented: $nav.nowPlayingOpen) {
            NowPlayingView()
                .fullScreenCover(isPresented: $nav.queueOpen) { QueueView() }
        }
        .overlay { if nav.drawerOpen { AccountDrawer().transition(.identity) } }
        .onChange(of: nav.nowPlayingOpen, initial: true) { _, open in
            ToastCenter.shared.layout = open ? .nowPlaying : .shell(miniPlayer: true)
        }
        // A tap on a home screen widget.
        .onOpenURL { url in
            guard let link = WidgetLink(url) else { return }
            if let route = WidgetFeed.route(link) { nav.open(route) } else { nav.nowPlayingOpen = true }
        }
    }

    @ViewBuilder
    private func tabStack<Root: View>(_ t: Navigator.Tab, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack(path: nav.binding(t)) {
            page(t) { root() }
                .navigationDestination(for: AppRoute.self) { r in page(t) { RouteDestination(route: r) } }
                .navigationDestination(for: HomeRoute.self) { r in
                    page(t) { RouteDestination(route: r.route) }.navigationTransition(.zoom(sourceID: r, in: homeZoom))
                }
        }
        .environment(\.homeZoom, t == .home ? homeZoom : nil)
        .opacity(nav.tab == t ? 1 : 0)
        .allowsHitTesting(nav.tab == t)
    }

    /// What every page of a tab's stack gets, root or pushed.
    /// - The swipe-back pans are installed from whichever page is on screen first: after a cold
    ///   start into a pushed page (a widget tap) the root has not loaded yet.
    /// - The stacks of the other tabs stay alive under the one on screen. Their pages are hidden
    ///   from accessibility here, page by page: on the `NavigationStack` itself the modifier does
    ///   not reach the pages (each sits in a view controller of its own).
    private func page<P: View>(_ t: Navigator.Tab, @ViewBuilder _ content: () -> P) -> some View {
        content()
            .background { swipeBack(t) }
            .accessibilityHidden(nav.tab != t)
    }

    private func swipeBack(_ t: Navigator.Tab) -> some View {
        SwipeBackInstaller(isActiveTab: { [weak nav] in nav?.tab == t },
                           isCovered: { [weak nav] in nav.map { $0.drawerOpen || $0.nowPlayingOpen } ?? true },
                           openDrawer: { [weak nav] in nav?.drawerOpen = true },
                           goBack: { [weak nav] in nav?.pop(t) })
    }
}

/// UI.md 2.4: three equal columns, 24 pt glyph (outline off, filled on), 10/500 label,
/// `--fg-sub` off / `--fg` on, pressed 0.6, solid `--page` background.
struct ShellTabBar: View {
    @Environment(Navigator.self) private var nav
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            item(.home, "Home", .homeTab, .homeTabFilled)
            item(.search, "Search", .searchTab, .searchTabFilled)
            item(.library, "Your Library", .libraryTab, .libraryTabFilled)
        }
        .frame(height: Shell.tabBar, alignment: .top)
        .padding(.top, 6).padding(.bottom, 4)
        .background(theme.page.ignoresSafeArea(edges: .bottom))
    }

    private func item(_ t: Navigator.Tab, _ key: String, _ off: Icon, _ on: Icon) -> some View {
        let lit = nav.tab == t
        return Button { nav.select(t) } label: {
            VStack(spacing: 2) {
                IconView(lit ? on : off, size: 24)
                Text(L(key)).textStyle(.tabLabel)
            }
            .padding(.vertical, 2)
            .foregroundStyle(lit ? theme.fg : theme.fgSub)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressFade)
    }
}

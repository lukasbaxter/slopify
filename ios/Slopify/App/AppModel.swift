import SwiftUI

/// The one place the long-lived objects are built and wired together. Everything else gets
/// them from the environment (see `SlopifyApp`); nothing reaches for a shared instance.
@MainActor @Observable
final class AppModel {
    let connectivity = Connectivity()
    let account: Account
    /// The account's settings, likes, hidden songs and playlists, kept whole for every screen.
    let prefs = Prefs()
    let likes = Likes()
    let hidden = HiddenTracks()
    let playlists = Playlists()
    /// What Home shows, kept between visits; the mix pages read their header from it.
    let home = HomeStore()
    /// Your Library: the arrangement and its folders, liked rows, playlist pages.
    let library = LibraryStore()
    /// Songs kept on this device ("Download for offline").
    let offline: OfflineStore
    let themeStore: ThemeStore
    /// The live connection to the play session.
    let session: SessionClient
    let player: Player
    let nav = Navigator()
    /// What the app noted on this device (Settings › Logs, problem reports).
    let log = AppLog()
    /// Feeds the home screen widgets (Home hands it the recent shortcuts).
    @ObservationIgnored private(set) var widgets: WidgetFeed!

    @ObservationIgnored private let lockScreen: NowPlayingCenter
    /// The `start` under way: a second caller waits for it instead of running another.
    @ObservationIgnored private var starting: Task<Void, Never>?
    /// The sign-in the first loads were made for.
    @ObservationIgnored private var loadedFor: String?

    init(downloads: OfflineBackgroundTransport) {
        let connectivity = connectivity
        account = Account(connectivity: connectivity)
        let api = account.api
        offline = OfflineStore(transport: { downloads })
        themeStore = ThemeStore(prefs: prefs)
        session = SessionClient(device: DeviceInfo(account.device))

        // The player: one engine behind the output, the session's intents in front.
        let offline = offline
        let source = StreamSource(api: api, prefs: prefs, localFile: { [weak offline] id in offline?.localFile(id) }, linkWatch: LinkWatch())
        let output = LocalOutput(makeEngine: { AVAudioOutput() }, audioSession: AudioSessionController(), source: source, prefs: prefs)
        player = Player(api: api, link: session, output: output, offline: .init(
            isOffline: { [weak connectivity] in connectivity?.offline == true },
            has: { [weak offline] id in offline?.has(id) == true },
            recordPlay: { [weak offline] id, at in offline?.recordPlay(id, at: at) }))
        lockScreen = NowPlayingCenter(handlers: player.remoteCommandHandlers(), artwork: { await ImageLoader.shared.data($0) })
        player.likes = likes
        player.lockScreen = lockScreen
        let log = log
        player.onNotice = { log.add("player: " + $0); ToastCenter.shared.show($0) }

        // Offline: the pill, the downloads, the plays made without a connection.
        offline.isOffline = { [weak connectivity] in connectivity?.offline == true }
        offline.noteUnreachable = { [weak connectivity] in connectivity?.note(reachable: false) }
        offline.onFinished = {
            log.add("download finished: \($0.done) of \($0.total), \($0.failed) failed")
            ToastCenter.shared.show(OfflineRules.finishedText($0), seconds: 5)
        }
        connectivity.onChange = { [weak self] off in
            log.add(off ? "offline" : "online")
            ToastCenter.shared.offline = off
            if !off { self?.backOnline() }
        }
        ToastCenter.shared.themeStore = themeStore
        Localizer.shared.follow(prefs)

        // The account's stores and the live connection.
        likes.attach(api)
        hidden.attach(api)
        playlists.attach(api)
        playlists.askDuplicate = { song, playlist, showAll in
            await DuplicateDialog.shared.ask(song: song.title, playlist: playlist.name, showAll: showAll)
        }
        library.attach(api, playlists: playlists, likes: likes)
        account.onBaseChanged = { [weak self] base in self?.session.move(to: base) }
        session.isOwnChange = { [weak api] id in api?.isOwnChange(id) ?? false }
        // The server closed the connection on this sign-in: an ordinary request finds out
        // whether it is dead (the account then signs out) or the password has to be changed.
        session.onUnauthorized = { [weak self] in
            log.add("the session connection was refused")
            Task { await self?.account.refreshAfterSignIn() }
        }
        follow("likes") { [weak self] in await self?.likes.refresh(); self?.player.updateLockScreen() }
        follow("hidden") { [weak self] in await self?.hidden.refresh() }
        follow("playlists") { [weak self] in await self?.playlists.refresh(); await self?.library.playlistsChangedElsewhere() }
        for topic in ["library", "likes", "your-library"] { follow(topic) { [weak self] in await self?.library.refresh() } }
        follow("prefs") { [weak self] in await self?.prefs.load() }
        follow("profile") { [weak self] in await self?.account.refreshAfterSignIn() }

        widgets = WidgetFeed(player: player, account: account) { [weak self] in
            // Started in the background for this tap: sign-in state and the session come first.
            await self?.start()
            guard let player = self?.player else { return }
            if player.current == nil { await player.load() }
            await player.togglePlay().value
        }
    }

    /// Something of the account's changed on another device: read it again.
    private func follow(_ topic: String, _ reload: @escaping () async -> Void) {
        session.onChange(topic) { Task { await reload() } }
    }

    /// Call whenever the app is signed in and active (launch, after sign-in, foreground). Safe
    /// to call from several places at once: the calls share one run.
    func start() async {
        if let starting { await starting.value; return }
        let run = Task { await self.run() }
        starting = run
        await run.value
        starting = nil
    }

    private func run() async {
        guard account.state == .signedIn, let user = account.user, let main = account.saved?.main,
              let token = account.api.token, let base = account.activeBase else { return }
        prefs.attach(api: account.api, userId: user.id)
        library.use(userId: user.id)
        let prefs = prefs
        offline.attach(api: account.api, server: OfflineStore.serverKey(main), userId: user.id, prefs: { prefs.values })
        session.connect(base: base, token: token)
        // Checks the token and picks home or main (the connection follows a move by itself).
        await account.refreshAfterSignIn()
        guard account.state == .signedIn, account.api.token == token else { return }
        if loadedFor != token {
            log.add("started: app \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"), \(account.onHome ? "home" : "main") address")
            // Once per sign-in. Later changes arrive over the live connection, which also has
            // everything read again after it was down.
            loadedFor = token
            async let a: Void = prefs.load()
            async let b: Void = likes.refresh()
            async let c: Void = hidden.refresh()
            async let d: Void = playlists.refresh()
            async let e: Void = player.load()
            async let f: Void = library.refresh()
            _ = await (a, b, c, d, e, f)
            // After the first answers, so a launch with no network does not count songs as failed.
            offline.resume()
        }
        await offline.flushPlays()
    }

    /// Signed out: nothing of the last account stays in memory.
    func stop() {
        log.add("signed out")
        loadedFor = nil
        session.disconnect()
        player.reset()
        nav.reset()
        likes.reset()
        hidden.reset()
        playlists.reset()
        home.reset()
        library.reset()
        prefs.reset()
        offline.detach()
        connectivity.reset()
    }

    private func backOnline() {
        offline.wentOnline()
        if account.state == .signedIn, let base = account.activeBase, let token = account.api.token {
            session.connect(base: base, token: token)
        }
        Task { await offline.flushPlays() }
    }

    #if DEBUG
    /// For scripted runs of a debug build (a simulator test against a local server): signs in
    /// with the account named in the environment, when nobody is signed in.
    ///   SLOPIFY_DEBUG_SERVER, SLOPIFY_DEBUG_USER, SLOPIFY_DEBUG_PASSWORD
    /// and opens a page once signed in:
    ///   SLOPIFY_DEBUG_ROUTE=album:<id> | artist:<id>
    func debugSignInIfAsked() async {
        let env = ProcessInfo.processInfo.environment
        if account.state == .signedOut, let address = env["SLOPIFY_DEBUG_SERVER"], let base = URL(string: address),
           let user = env["SLOPIFY_DEBUG_USER"], let password = env["SLOPIFY_DEBUG_PASSWORD"] {
            try? await account.signIn(base: base, username: user, password: password)
        }
        guard account.state == .signedIn, let route = env["SLOPIFY_DEBUG_ROUTE"]?.split(separator: ":", maxSplits: 1).map(String.init), route.count == 2 else { return }
        // After the shell's first frame: a page pushed before the tab's root is on screen
        // leaves the root unloaded, and the swipe-back pans are installed from there.
        try? await Task.sleep(for: .milliseconds(600))
        switch route[0] {
        case "album": nav.push(.album(id: route[1]))
        case "artist": nav.push(.artist(id: route[1]))
        default: break
        }
    }
    #endif
}

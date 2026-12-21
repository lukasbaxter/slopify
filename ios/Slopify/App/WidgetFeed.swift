import CryptoKit
import Foundation
import WidgetKit

/// Keeps the home screen widgets up to date: writes what is playing and the recent shortcuts
/// (with their covers) where the widget extension reads them, and has WidgetKit redraw when that changes.
@MainActor
final class WidgetFeed {
    private let player: Player
    private let account: Account
    private var last: WidgetSnapshot
    private var nowTask: Task<Void, Never>?
    private var tilesTask: Task<Void, Never>?
    private var tileKey: [String] = []

    /// `toggle`: what the widget's play / pause button does (the app, started for the tap if need be).
    init(player: Player, account: Account, toggle: @escaping () async -> Void) {
        self.player = player
        self.account = account
        last = WidgetStore.read() ?? WidgetSnapshot()
        WidgetBridge.toggle = toggle
        if !UserDefaults.standard.bool(forKey: Self.purgedKey) {
            WidgetStore.removeLegacyKeychainItems()
            UserDefaults.standard.set(true, forKey: Self.purgedKey)
        }
        watchPlayer()
    }

    private static let purgedKey = "slopify.widget.keychainPurged"

    // MARK: - Pure

    static func coverName(_ url: URL) -> String {
        SHA256.hash(data: Data(url.absoluteString.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined() + ".img"
    }

    static func route(_ link: WidgetLink) -> AppRoute? {
        switch link {
        case .nowPlaying: nil
        case .album(let id): .album(id: id)
        case .playlist(let id): .playlist(id: id)
        case .artist(let id): .artist(id: id)
        // The song radio widget links to the radio of what was playing.
        case .radio(let id, let name): .radio(seed: RadioSeed(kind: .track, id: id), name: name)
        }
    }

    // MARK: - Now playing

    /// Observation fires once per registration: look, then register again.
    private func watchPlayer() {
        withObservationTracking {
            _ = (player.current?.id, player.isPlaying, player.isLoading, player.duration, player.progressTick, account.state)
        } onChange: { [weak self] in
            Task { @MainActor in self?.playerChanged(); self?.watchPlayer() }
        }
    }

    private func playerChanged() {
        guard account.state == .signedIn else {
            nowTask?.cancel(); tilesTask?.cancel(); tileKey = []
            commit(WidgetSnapshot())
            return
        }
        guard let t = player.current else { return } // nothing loaded yet: keep what was last shown
        var now = WidgetSnapshot.Now(
            id: t.id, title: t.title, artist: t.artistLine, cover: nil, tint: nil,
            playing: player.isPlaying && !player.isLoading, position: player.positionNow(),
            duration: player.duration > 0 ? player.duration : t.duration, at: Date())
        if let old = last.now, old.id == t.id {
            now.cover = old.cover; now.tint = old.tint
            guard WidgetLogic.differs(old, now) else { return }
            var s = last; s.now = now
            commit(s)
            if now.cover != nil { return }
        }
        // A new song (or its picture never arrived): fetch the cover, then show it all at once.
        guard let url = CoverSource(t).url(account.api, size: 300) else { var s = last; s.now = now; commit(s); return }
        nowTask?.cancel()
        nowTask = Task { [weak self] in
            let name = await Self.saveCover(url)
            let tint = await ArtworkColor.shared.mini(url)
            guard let self, !Task.isCancelled, self.player.current?.id == now.id else { return }
            var fresh = now
            fresh.cover = name; fresh.tint = tint.map { [Int($0.r.rounded()), Int($0.g.rounded()), Int($0.b.rounded())] }
            fresh.playing = self.player.isPlaying && !self.player.isLoading
            fresh.position = self.player.positionNow(); fresh.at = Date()
            var s = self.last; s.now = fresh
            self.commit(s)
        }
    }

    // MARK: - Recents

    /// One of the listener's recent shortcuts as the medium widget shows it.
    struct Recent {
        var link: WidgetLink
        var title: String
        var cover: CoverSource
        /// Artists are circles, everywhere.
        var round = false
    }

    /// Home hands in its shortcuts whenever they change (Liked Songs left out: it has no cover
    /// of its own). The first `WidgetLogic.tileCount` are shown.
    func showRecents(_ recents: [Recent]) {
        guard account.state == .signedIn else { return }
        let picked = Array(recents.prefix(WidgetLogic.tileCount))
        let api = account.api
        let urls = picked.map { $0.cover.url(api, size: 240) }
        let key = zip(picked, urls).map { $0.0.link.url.absoluteString + "|" + ($0.1?.absoluteString ?? "") }
        guard key != tileKey, !picked.isEmpty else { return }
        tileKey = key
        tilesTask?.cancel()
        tilesTask = Task { [weak self] in
            var tiles: [WidgetSnapshot.Tile] = []
            for (p, url) in zip(picked, urls) {
                var t = WidgetSnapshot.Tile(link: p.link.url.absoluteString, title: p.title, cover: nil, round: p.round)
                if let url { t.cover = await Self.saveCover(url) }
                tiles.append(t)
            }
            guard let self, !Task.isCancelled else { return }
            var s = self.last; s.recents = tiles
            self.commit(s)
        }
    }

    // MARK: - Shared store

    private func commit(_ s: WidgetSnapshot) {
        guard s != last else { return }
        last = s
        guard WidgetStore.write(s) else { return }
        WidgetCenter.shared.reloadAllTimelines()
        WidgetStore.sweep(keeping: Set(([s.now?.cover] + s.recents.map(\.cover)).compactMap { $0 }))
    }

    /// The picture, stored for the widgets; its name, or nil when it could not be fetched.
    private static func saveCover(_ url: URL) async -> String? {
        guard WidgetStore.group != nil else { return nil }
        let name = coverName(url)
        if WidgetStore.hasCover(name) { return name }
        guard let data = await ImageLoader.shared.data(url) else { return nil }
        return WidgetStore.saveCover(name, data) ? name : nil
    }
}

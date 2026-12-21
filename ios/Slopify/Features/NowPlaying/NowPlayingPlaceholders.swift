import SwiftUI

// Placeholders: the types and initialisers the app shell uses, until this folder's real files
// (in Old/, excluded in project.yml) are ported. Replace each with the real view of the same
// name and initialiser, then delete this file and the folder's exclude line.

/// The shell's slot above the tab bar: the floating mini player. It takes no space while
/// nothing is current. (This stand-in shows the song and a play / pause button, enough to see
/// the player work.)
struct MiniPlayer: View {
    @Environment(Player.self) private var player
    @Environment(Navigator.self) private var nav
    @Environment(\.theme) private var theme

    var body: some View {
        if let track = player.current {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: track.title).textStyle(.rowTitle).foregroundStyle(theme.fg).lineLimit(1)
                    Text(verbatim: player.isRemote ? (player.output?.name ?? "") : track.artistLine)
                        .textStyle(.subLine).foregroundStyle(theme.fgSub).lineLimit(1)
                }
                Spacer(minLength: 0)
                Button { player.togglePlay() } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill").foregroundStyle(theme.fg).frame(width: 44, height: 44)
                }
                .accessibilityIdentifier("miniplayer.toggle")
            }
            .padding(.horizontal, 12)
            .frame(height: Shell.miniPlayer)
            .background(theme.page.opacity(0.92))
            .contentShape(Rectangle())
            .onTapGesture { nav.nowPlayingOpen = true }
            .padding(.horizontal, 8)
            .padding(.bottom, Shell.miniPlayerGap)
            .accessibilityIdentifier("miniplayer")
        }
    }
}

/// The full player: a full-screen cover while `Navigator.nowPlayingOpen`.
struct NowPlayingView: View {
    @Environment(Navigator.self) private var nav
    var body: some View {
        PlaceholderScreen(name: "NowPlayingView").onTapGesture { nav.nowPlayingOpen = false }
    }
}

/// The queue: a full-screen cover over now playing while `Navigator.queueOpen`.
struct QueueView: View {
    @Environment(Navigator.self) private var nav
    var body: some View {
        PlaceholderScreen(name: "QueueView").onTapGesture { nav.queueOpen = false }
    }
}

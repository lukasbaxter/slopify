import SwiftUI

/// "Connect to a device". Present inside a bottom sheet:
/// `.bottomSheet(isPresented:) { DeviceSheet() }`. The sheet frame swallows taps, so nothing
/// reaches the page behind. Lists this phone and the account's other devices that can play;
/// picking one moves the sound there and it carries on from the same place.
struct DeviceSheet: View {
    @Environment(Player.self) private var player
    @Environment(Prefs.self) private var prefs
    @Environment(OfflineStore.self) private var offline
    @Environment(\.theme) private var theme
    @Environment(\.closeSheet) private var closeSheet

    var body: some View {
        let ps = NowPlayingSession(player: player)
        let active = ps.active
        let others = ps.others
        let remoteCount = NowPlayingDevices.others(player.devices, output: player.output, me: player.device.id).count
        VStack(alignment: .leading, spacing: 0) {
            // A. Header
            VStack(alignment: .leading, spacing: 2) {
                Text(L("Connect to a device")).font(.system(size: 20, weight: .bold)).tracking(-0.3).foregroundStyle(theme.fg)
                if remoteCount > 0 {
                    Text(L("{n} on your network", ["n": remoteCount])).font(.system(size: 13)).foregroundStyle(theme.fgSub)
                }
            }
            .padding(.top, 12).padding(.bottom, 16)

            // B. Current device
            HStack(spacing: 16) {
                IconView(NowPlayingDevices.icon(active), size: 32).foregroundStyle(theme.accentInk)
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("Current device")).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                    Text(NowPlayingDevices.name(active)).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.accentInk).lineLimit(1)
                    Text(NowPlayingDevices.subline(active)).font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(1)
                    QualityBadge(format: ps.deliveredFormat(player.current, planned: NowPlayingQuality.planned(player.current, prefs: prefs, offline: offline)), small: true)
                        .padding(.top, 2)
                }
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            }
            .padding(.top, 12).padding(.bottom, 16)
            .overlay(alignment: .bottom) { Rectangle().fill(theme.fg(0.1)).frame(height: 1) }
            .padding(.bottom, 8)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("device-current")

            // C. Other devices
            if !others.isEmpty {
                Text(L("Select another device")).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.fg)
                    .padding(.top, 12).padding(.bottom, 4)
                ForEach(others) { d in
                    Button { pick(d) } label: {
                        HStack(spacing: 16) {
                            IconView(NowPlayingDevices.icon(d), size: 24).foregroundStyle(theme.fg)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(NowPlayingDevices.name(d)).font(.system(size: 16)).foregroundStyle(theme.fg).lineLimit(1)
                                Text(NowPlayingDevices.subline(d)).font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(1)
                            }
                            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.vertical, 10)
                        .frame(minHeight: 56)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.pressPlain)
                }
            }
        }
        .padding(.horizontal, 8)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    }

    /// The transfer starts at once, the sheet slides out.
    private func pick(_ d: NowPlayingDevice) {
        player.transferPlayback(to: d.id)
        closeSheet()
    }
}

@MainActor
enum NowPlayingQuality {
    /// How this phone would get a song it is not playing yet: its download, else the stream at
    /// the quality chosen in Settings.
    static func planned(_ track: Track?, prefs: Prefs, offline: OfflineStore) -> Delivered {
        if let track, offline.has(track.id) { return .file }
        return .hls(profile: prefs.quality.profile)
    }
}

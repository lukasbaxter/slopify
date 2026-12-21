import SwiftUI
import UIKit

/// Drawer › Downloads: what is kept on this phone for offline. The albums, playlists and
/// Liked Songs saved with "Download for offline", how far each one is, how much room they
/// take and the quality they were saved at; any of them, or all, can be removed.
struct DownloadsView: View {
    @Environment(OfflineStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(Navigator.self) private var nav
    @Environment(\.theme) private var theme
    @State private var confirm: ConfirmDialog?

    var body: some View {
        let rows = AccountDownloadsLogic.rows(store.index, active: store.active, working: store.working)
        DetailScaffold(title: L("Downloads")) {
            VStack(alignment: .leading, spacing: 0) {
                Text(L("Downloads")).textStyle(.pageTitle).foregroundStyle(theme.fg)
                    .padding(.top, 8).accessibilityAddTraits(.isHeader)
                if rows.isEmpty {
                    Text(L("Nothing downloaded")).font(.system(size: 18, weight: .bold)).foregroundStyle(theme.fg)
                        .padding(.vertical, 32)
                } else {
                    head(rows)
                    section(L("Downloading"), rows.filter(AccountDownloadsLogic.downloading))
                    section(L("Downloaded"), rows.filter { !AccountDownloadsLogic.downloading($0) })
                }
                quality
            }
            .padding(.horizontal, Spacing.gutter)
        }
        .confirmDialog($confirm)
    }

    private func head(_ rows: [AccountDownloadsLogic.Row]) -> some View {
        HStack(alignment: .center, spacing: 12) {
            Text(AccountDownloadsLogic.summary(songs: store.downloaded.count, bytes: store.index.bytes, free: store.freeSpace(),
                                               device: UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"))
                .font(.system(size: 14)).foregroundStyle(theme.fgDim)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("downloads.summary")
            AccountDownloadsPill(title: L("Remove all")) {
                confirm = ConfirmDialog(message: L("Remove every download from this device?"), confirm: L("Remove"), destructive: true) {
                    for r in rows { store.remove(r.id) }
                    ToastCenter.shared.show(L("Downloads removed"))
                }
            }
        }
        .padding(.top, 4).padding(.bottom, 8)
    }

    /// What the next download is saved as: the streaming quality of this device.
    private var quality: some View {
        let q = AccountSettingsLogic.quality(UIDevice.current.userInterfaceIdiom == .pad ? .quality : .phoneQuality, prefs: prefs.values)
        return VStack(alignment: .leading, spacing: 0) {
            Text(L("Download quality")).font(.system(size: 20, weight: .bold)).foregroundStyle(theme.fg)
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 8)
            Button { nav.push(.settings) } label: {
                HStack(spacing: 12) {
                    Text(L(q.label)).font(.system(size: 16)).foregroundStyle(theme.fg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    IconView(.chevronRight, size: 16).foregroundStyle(theme.fgSub)
                }
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("downloads.quality")
        }
        .padding(.top, 24).padding(.bottom, 8)
    }

    @ViewBuilder
    private func section(_ title: String, _ list: [AccountDownloadsLogic.Row]) -> some View {
        if !list.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title).font(.system(size: 20, weight: .bold)).foregroundStyle(theme.fg)
                    Text("\(list.count)").font(.system(size: 14)).foregroundStyle(theme.fgDim)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 8)
                ForEach(list) { r in
                    AccountDownloadsRow(row: r, onOpen: { open(r) }, onRetry: { retry(r) }, onRemove: { remove(r) })
                }
            }
            .padding(.top, 24).padding(.bottom, 8)
        }
    }

    private func open(_ r: AccountDownloadsLogic.Row) {
        switch r.kind {
        case .album: nav.push(.album(id: r.id))
        case .playlist: nav.push(.playlist(id: r.id))
        case .liked: nav.push(.likedSongs)
        }
    }

    /// The same question and toast as the download button on the collection's own page.
    private func remove(_ r: AccountDownloadsLogic.Row) {
        confirm = ConfirmDialog(message: L("Remove the downloaded songs of \"{name}\" from this device?", ["name": r.name]),
                                confirm: L("Remove"), destructive: true) {
            store.remove(r.id)
            ToastCenter.shared.show(L("Download removed"))
        }
    }

    /// Asks again for the songs that are not here yet.
    private func retry(_ r: AccountDownloadsLogic.Row) {
        guard let c = store.index.collection(r.id) else { return }
        let tracks = c.trackIds.compactMap { store.index.tracks[$0]?.track }
        do {
            let when = try store.save(id: c.id, name: c.name, kind: c.kind, tracks: tracks)
            ToastCenter.shared.show(when == .later ? L("You’re offline. It downloads when you’re back online.") : L("Downloading the rest"), seconds: 4)
        } catch {
            ToastCenter.shared.show(error.localizedDescription, seconds: 5)
        }
    }
}

private struct AccountDownloadsRow: View {
    let row: AccountDownloadsLogic.Row
    var onOpen: () -> Void
    var onRetry: () -> Void
    var onRemove: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        let status = AccountDownloadsLogic.status(row)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 12) {
                Group {
                    if row.kind == .liked { LikedCover(heart: 0.45, radius: Radius.art) }
                    else { CoverImage(.art(row.art), size: 48, shape: .rounded(Radius.art), placeholder: .chip) }
                }
                .frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.name).font(.system(size: 16, weight: .medium)).foregroundStyle(theme.fg).lineLimit(1)
                    Text(AccountDownloadsLogic.meta(row)).font(.system(size: 14)).foregroundStyle(theme.fgDim).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .contentShape(Rectangle())
            .onTapGesture(perform: onOpen)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            if let p = AccountDownloadsLogic.progress(row) {
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(theme.fg(0.14))
                        Capsule().fill(row.state == .partial ? theme.danger : theme.green)
                            .frame(width: g.size.width * p)
                            .animation(.timingCurve(0.3, 0, 0, 1, duration: 0.6), value: p)
                    }
                }
                .frame(height: 4)
                .padding(.top, 8)
                .accessibilityHidden(true)
            }
            HStack(spacing: 10) {
                Text(status.text).font(.system(size: 13)).foregroundStyle(status.warn ? theme.danger : theme.fgDim)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                if row.state == .partial { AccountDownloadsPill(title: L("Retry"), action: onRetry) }
                AccountDownloadsPill(title: L("Remove"), action: onRemove)
            }
            .frame(minHeight: 28)
            .padding(.top, 6)
        }
        .padding(8)
    }
}

/// The page's small outlined pill: 13/700, padding 5/14, 1 pt `--fg-dim` border.
private struct AccountDownloadsPill: View {
    var title: String
    var action: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: action) {
            Text(title).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                .padding(.vertical, 5).padding(.horizontal, 14)
                .overlay(Capsule().strokeBorder(theme.fgDim, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.pressFade)
    }
}

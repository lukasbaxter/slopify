import SwiftUI

/// A Your Library folder as its own page (`AppRoute.folder`). The library opens folders in
/// place (UI.md 5.2.9), so nothing there pushes this; it lists what the folder holds, with the
/// library's rows, for any link that does. A folder in it opens as a page of its own.
struct FolderView: View {
    let id: String

    @Environment(Navigator.self) private var nav
    @Environment(Prefs.self) private var prefs
    @Environment(LibraryStore.self) private var store
    @Environment(\.theme) private var theme

    var body: some View {
        let pinned = Set(prefs["libraryPinned"]?.array?.compactMap(\.string) ?? [])
        let folder = LibraryArrangement.find(store.items, id)
        DetailScaffold(title: folder?.name ?? L("Folder"), onRefresh: { await store.refresh() }) {
            Text(folder?.name ?? L("Folder")).textStyle(.pageTitle).foregroundStyle(theme.fg)
                .padding(.horizontal, Spacing.gutter).padding(.bottom, 8)
            LazyVStack(spacing: 0) {
                ForEach(folder?.items ?? []) { e in
                    LibraryListRow(model: LibraryRowModel(entry: e, subtitle: LibraryText.subtitle(e), pinned: e.kind != .folder && pinned.contains(e.id)))
                        .pressable(.row, onTap: { open(e) })
                }
            }
            .padding(.horizontal, Spacing.gutter)
        }
        .task { await store.refresh() }
    }

    private func open(_ e: LibraryEntry) {
        switch e.kind {
        case .playlist: nav.push(.playlist(id: e.id))
        case .album: nav.push(.album(id: e.id))
        case .artist: nav.push(.artist(id: e.id))
        case .folder: nav.push(.folder(id: e.id))
        }
    }
}

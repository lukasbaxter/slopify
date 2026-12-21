import SwiftUI

/// The phone queue page. Uses the theme's own tokens (no dark island). Just the list (no
/// pinned transport). Reorder by the drag handle; remove by swiping a row left or from the
/// long-press sheet, with Undo; swipe down closes it (from the header, or the list at its top).
/// The queue is the session's, so the page is the same whichever device plays.
struct QueueView: View {
    @Environment(AppModel.self) private var app
    @Environment(Player.self) private var player
    @Environment(Navigator.self) private var nav
    @Environment(\.theme) private var theme

    @State private var model = QueueModel()
    @State private var from: NowPlayingFrom = .fallback
    @State private var menu: MenuSheet?
    @State private var dialog: NameDialog?
    // Drag to reorder: the row lifted, finger travel, target slot (places in the whole queue).
    @State private var dragging: QueuePlaced?
    @State private var dragDY: CGFloat = 0
    @State private var dragTo: Int?

    private let rowHeight: CGFloat = 64

    // Swipe down to close: from the header, or the list at its top.
    @State private var drag: CGFloat = 0

    var body: some View {
        GeometryReader { g in
            VStack(spacing: 0) {
                header
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) { sections }
                    // The list is the whole page: no space kept for a transport.
                    .padding(.top, 8)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                }
                .scrollDisabled(dragging != nil)
            }
            .frame(width: g.size.width, height: g.size.height)
            .overlay(alignment: .bottom) { undoBar }
            .background(theme.page.ignoresSafeArea())
            .offset(y: drag)
            // A reorder drag has lifted its row by the time this may begin (its gesture starts at 0 pt).
            .swipeToDismiss(offset: $drag, distance: Gestures.nowPlayingDismissDistance, rubberBand: false,
                            canBegin: { _ in menu == nil && dragging == nil }) {
                SwipeDismiss.slideOut($drag, to: g.size.height + g.safeAreaInsets.top + g.safeAreaInsets.bottom) { close() }
            }
        }
        .presentationBackground(.clear)
        .contextMenuSheet($menu)
        .nameDialog($dialog)
        .onChange(of: player.context, initial: true) { _, ctx in from = NowPlayingFrom.resolve(ctx, previous: from) }
        // The session's own few entries changed (another device, the song moved on, an edit):
        // the list is read again in place.
        .task(id: QueueRules.shape(index: player.queueIndex, length: player.queueLength, shuffle: player.shuffle,
                                   currentId: player.currentEntry?.id, upNext: player.upNext)) {
            await model.reload(player)
        }
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 0) {
            Button { close() } label: {
                IconView(.chevronDown, size: 24).foregroundStyle(theme.fg).frame(width: 44, height: 44)
            }
            .buttonStyle(.pressFade)
            .accessibilityLabel(L("Close panel"))
            VStack(spacing: 0) {
                Text(from.kind.uppercased()).font(.system(size: 11, weight: .medium)).tracking(0.88).foregroundStyle(theme.fg(0.7))
                Text(from.name).font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
            }
            .lineLimit(1)
            .frame(minWidth: 0, maxWidth: .infinity)
            Color.clear.frame(width: 44, height: 44)
        }
        .padding(.top, 4)
        .padding(.horizontal, 16)
        .frame(minHeight: 56)
    }

    /// Now playing is hidden under the queue, so closing the queue lands on the page.
    private func close() {
        nav.queueOpen = false
        nav.nowPlayingOpen = false
    }

    // MARK: Sections

    @ViewBuilder
    private var sections: some View {
        let rows = model.rows(player)
        let s = QueueRules.sections(rows, index: player.queueIndex)
        // Reordering stays within the rows shown.
        let last = player.queueIndex + rows.count
        if player.currentEntry == nil && rows.isEmpty {
            VStack(spacing: 8) {
                Text(L("Add to your queue")).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.fg)
                Text(L("Play an album or playlist, or use “Add to queue” on any song.")).font(.system(size: 13)).foregroundStyle(theme.fgSub)
                    .multilineTextAlignment(.center)
            }
            .frame(minWidth: 0, maxWidth: .infinity)
            .padding(.vertical, 32)
        } else {
            if let cur = player.currentEntry {
                sectionHead(L("Now playing"), first: true)
                row(QueuePlaced(entry: cur, pos: player.queueIndex), current: true, last: last)
            }
            if !s.queued.isEmpty {
                sectionHead(L("Next in queue"), first: player.currentEntry == nil, action: (L("Clear queue"), { model.clearQueued(player) }))
                ForEach(s.queued) { p in row(p, current: false, last: last) }
            }
            if !s.fromContext.isEmpty {
                sectionHead(player.context != nil ? L("Next from: {name}", ["name": from.name]) : L("Next up"),
                            first: player.currentEntry == nil && s.queued.isEmpty)
                ForEach(s.fromContext) { p in row(p, current: false, last: last) }
                // The end of the rows read so far: ask for the next page.
                Color.clear.frame(height: 1)
                    .onAppear { Task { await model.loadMore(player) } }
                    .id(rows.count)
            }
            if s.isEmpty {
                Text(L("End of the queue.")).font(.system(size: 13)).foregroundStyle(theme.fgSub).padding(.vertical, 12)
                    .padding(.top, 24)
            }
        }
    }

    /// 24 pt between sections.
    private func sectionHead(_ title: String, first: Bool, action: (String, () -> Void)? = nil) -> some View {
        HStack {
            Text(title).font(.system(size: 16, weight: .bold)).foregroundStyle(theme.fg).lineLimit(1)
            Spacer()
            if let action {
                Button(action.0, action: action.1)
                    .font(.system(size: 13, weight: .bold)).foregroundStyle(theme.fg)
                    .padding(.vertical, 8)
                    .buttonStyle(.pressFade)
            }
        }
        .frame(minHeight: 32)
        .padding(.bottom, 4)
        .padding(.top, first ? 0 : 24)
    }

    // MARK: Row

    private func row(_ p: QueuePlaced, current: Bool, last: Int) -> some View {
        let t = p.entry.track
        let lifted = dragging?.id == p.id
        let shift: CGFloat = {
            guard let f = dragging, let to = dragTo, !lifted, !current else { return 0 }
            return NowPlayingMath.reorderShift(row: p.pos, from: f.pos, to: to, rowHeight: rowHeight)
        }()
        return HStack(spacing: 12) {
            Button { player.playQueueEntry(p.id) } label: {
                CoverImage(.init(t), size: 48, shape: .rounded(Radius.art), placeholder: .cardHover)
                    .frame(width: 48, height: 48)
            }
            .buttonStyle(.pressPlain)
            .accessibilityLabel(L("Play"))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    // A smart shuffle pick.
                    if p.entry.origin == .recommended { IconView(.smartPick, size: 12).foregroundStyle(theme.accentInk) }
                    Text(t.title).font(.system(size: 16)).foregroundStyle(current ? theme.accentInk : theme.fg).lineLimit(1)
                        .accessibilityIdentifier(current ? "queue-current-title" : "queue-title")
                }
                .contentShape(Rectangle())
                .onTapGesture { if !t.album.id.isEmpty { nav.open(.album(id: t.album.id)) } }
                NowPlayingArtistLinks(track: t) { id in nav.open(.artist(id: id)) }
                    .font(.system(size: 13)).foregroundStyle(theme.fgSub)
            }
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            if !current {
                IconView(.handle, size: 24).foregroundStyle(theme.fgSub)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .padding(.trailing, -12)
                    .gesture(reorderGesture(p, last: last))
                    .accessibilityLabel(L("Drag to reorder"))
            }
        }
        .frame(minHeight: rowHeight)
        .padding(.horizontal, lifted ? 8 : 0)
        .background {
            if lifted {
                RoundedRectangle(cornerRadius: Radius.row).fill(theme.sheet)
                    .shadow(color: .black.opacity(0.5), radius: 12, y: 8)
            }
        }
        .padding(.horizontal, lifted ? -8 : 0)
        .offset(y: lifted ? dragDY : shift)
        .animation(lifted ? nil : .easeOut(duration: 0.15), value: shift)
        .zIndex(lifted ? 3 : 0)
        .pressable(.row, onLongPress: dragging == nil ? { openMenu(p, current: current) } : nil)
        .queueSwipeRemove(enabled: { !current && dragging == nil && menu == nil }) { model.remove(p, player: player) }
    }

    private func reorderGesture(_ p: QueuePlaced, last: Int) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { v in
                if dragging == nil { dragging = p; dragTo = p.pos }
                dragDY = v.translation.height
                dragTo = NowPlayingMath.reorderTarget(from: p.pos, dy: v.translation.height, rowHeight: rowHeight,
                                                     current: player.queueIndex, count: last + 1)
            }
            .onEnded { _ in
                if let f = dragging, let to = dragTo, f.pos != to { model.move(f, to: to, player: player) }
                var t = Transaction(); t.disablesAnimations = true
                withTransaction(t) { dragging = nil; dragTo = nil; dragDY = 0 }
            }
    }

    private func openMenu(_ p: QueuePlaced, current: Bool) {
        let menus = NowPlayingMenus(menus: TrackMenuBuilder(app: app) { dialog = $0 })
        menu = menus.queueRow(p.entry.track, remove: current ? nil : { model.remove(p, player: player) })
    }

    // MARK: Undo

    /// "Removed from queue · Undo", in the toast's colours, for a few seconds after a row is taken out.
    @ViewBuilder
    private var undoBar: some View {
        if model.removed != nil {
            HStack(spacing: 16) {
                Text(L("Removed from queue")).textStyle(.toast).foregroundStyle(theme.onAccent)
                Button { model.undoRemove(player) } label: {
                    Text(L("Undo")).font(.system(size: 14, weight: .bold)).foregroundStyle(theme.onAccent)
                        .padding(.vertical, 12)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressFade)
                .accessibilityIdentifier("queue-undo")
            }
            .padding(.horizontal, 16)
            .background(theme.accent, in: RoundedRectangle(cornerRadius: Radius.dialog))
            .shadow(color: .black.opacity(0.5), radius: 6, y: 4)
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
        }
    }
}

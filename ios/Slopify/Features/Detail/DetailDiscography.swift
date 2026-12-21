import SwiftUI

/// "Popular releases" row (`.releases .release`): 76 pt art radius 4, name 16 pt, "{year} • {type}"
/// 13 pt 3 pt below.
struct DetailReleaseRow: View {
    let entry: DetailLogic.Entry
    var onOpen: (String) -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 12) {
            art
                .frame(width: 76, height: 76)
                .clipShape(RoundedRectangle(cornerRadius: Radius.art))
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.title).font(.system(size: 16)).foregroundStyle(theme.fg).lineLimit(1)
                Text(entry.subtitle).font(.system(size: 13)).foregroundStyle(theme.fgSub).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .onTapGesture { onOpen(entry.id) }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    @ViewBuilder private var art: some View {
        if entry.album.art != nil {
            CoverImage(.init(entry.album), size: 76, placeholder: .chip)
        } else {
            ZStack {
                theme.chip
                IconView(.musicNote, size: 28).foregroundStyle(theme.fgFaint)
            }
        }
    }
}

/// "Discography" after "See discography" (UI.md 6.3.7 §3): the release-type filters in one
/// sideways line, a 2-column grid. Keeps its tallest height so filtering never moves the page.
struct DetailDiscographySection: View {
    let entries: [DetailLogic.Entry]
    var onOpen: (String) -> Void
    @State private var type: DetailLogic.TypeFilter = .all
    @State private var minHeight: CGFloat = 0

    var body: some View {
        let shown = DetailLogic.filtered(entries, type: type)
        let types = DetailLogic.typeFilters(entries)
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(L("Discography"), style: .artist)
            if types.count > 2 {
                ChipRow {
                    ForEach(types, id: \.self) { f in Chip(L(f.key), on: type == f) { type = f } }
                }
                .padding(.bottom, 12)
            }
            CardGrid(items: shown) { e in
                MediaCard(.init(e.album), title: e.title, subtitle: e.subtitle) { onOpen(e.id) }
            }
        }
        .background(GeometryReader { g in
            Color.clear.onAppear { grow(g.size.height) }.onChange(of: g.size.height) { _, h in grow(h) }
        })
        .frame(minHeight: minHeight, alignment: .top)
    }

    private func grow(_ h: CGFloat) { if h > minHeight { minHeight = h } }
}

import SwiftUI

/// Stands where a feature screen will be until its folder is ported: shows the screen's name.
/// Each `Features/<Name>/<Name>Placeholders.swift` uses it; delete this file with the last of them.
struct PlaceholderScreen: View {
    let name: String
    var detail: String? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: 8) {
            Text(verbatim: name).textStyle(.rowTitle).foregroundStyle(theme.fg)
            if let detail { Text(verbatim: detail).textStyle(.subLine).foregroundStyle(theme.fgSub) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.page)
        .accessibilityIdentifier("placeholder." + name)
    }
}

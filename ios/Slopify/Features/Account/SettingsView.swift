import SwiftUI
import UIKit

/// Settings (UI.md 7.2): the account's own things, as a list of rows. A row flips its setting,
/// opens a sheet of options, or opens a page of its own. Changes save to the account at once
/// (shown first, then sent; the other devices follow). Nothing for administrators is here:
/// that is the web app's dashboard.
struct SettingsView: View {
    @Environment(Account.self) private var account
    @Environment(Prefs.self) private var prefs
    @Environment(Navigator.self) private var nav
    @Environment(ThemeStore.self) private var themeStore
    @Environment(\.theme) private var theme
    @State private var sheet: AccountSettingsSheet?
    @State private var languagePick = Localizer.shared.userPick
    @State private var showIcons = false
    @State private var appIcon = AccountAppIcon.current
    @State private var scrobbling: Scrobbling?
    @State private var nameDialog: NameDialog?
    @State private var confirm: ConfirmDialog?
    /// The colour row whose picker is open; it shows its hex until the page is left.
    @State private var colorOpen: AccountSettingsLogic.ThemeKey?
    @State private var picking: AccountSettingsLogic.ThemeKey?
    @State private var colorSave: Task<Void, Never>?

    var body: some View {
        let values = prefs.values
        AccountSettingsScaffold(title: L("Settings")) {
            profileRow

            AccountSettingsHeading(L("Playback"))
            AccountSettingsRow(title: L("Streaming quality on phones"), subtitle: L(AccountSettingsLogic.quality(.phoneQuality, prefs: values).label)) {
                sheet = qualitySheet(.phoneQuality, prefs: values)
            }
            AccountSettingsRow(title: L("Streaming quality elsewhere"), subtitle: L(AccountSettingsLogic.quality(.quality, prefs: values).label)) {
                sheet = qualitySheet(.quality, prefs: values)
            }
            AccountSettingsRow(title: L("Normalize volume"), subtitle: AccountSettingsLogic.normalizeOn(values) ? L("On") : L("Off"), chevron: false) {
                save(AccountSettingsLogic.togglePatch("normalize", prefs: values))
            }
            AccountSettingsRow(title: L("Crossfade"), subtitle: AccountSettingsLogic.crossfadeLabel(AccountSettingsLogic.crossfade(values))) {
                sheet = crossfadeSheet(prefs: values)
            }
            AccountSettingsRow(title: L("Gapless playback"), subtitle: AccountSettingsLogic.gaplessOn(values) ? L("On") : L("Off"), chevron: false) {
                save(AccountSettingsLogic.togglePatch("gapless", prefs: values))
            }

            AccountSettingsHeading(L("Scrobbling"))
            AccountSettingsRow(title: L("Scrobbling"), subtitle: AccountSettingsLogic.scrobblingSubtitle(scrobbling)) {
                nav.push(.scrobbling)
            }

            AccountSettingsHeading(L("Language"))
            AccountSettingsRow(title: L("Language"), subtitle: AccountSettingsLogic.languageLabel(pick: languagePick)) {
                sheet = languageSheet()
            }

            AccountSettingsHeading(L("Appearance"))
            AccountSettingsRow(title: L("Theme"), subtitle: AccountSettingsLogic.themeLabel(colors)) {
                sheet = themeSheet()
            }
            ForEach(AccountSettingsLogic.ThemeKey.allCases) { key in colorRow(key) }
            AccountSettingsRow(title: L("App icon"), subtitle: appIcon.label) {
                showIcons = true
            }
            AccountSettingsRow(title: L("Reset to default"), subtitle: nil, chevron: false) {
                setTheme(.default)
            }
            .disabled(!AccountSettingsLogic.canReset(colors))

            AccountSettingsHeading(L("Account"))
            AccountSettingsRow(title: L("Name"), subtitle: account.user?.name) {
                nameDialog = AccountProfileActions.renameDialog(account: account)
            }
            AccountSettingsRow(title: L("Email and password"), subtitle: account.user?.email) {
                nav.push(.settingsPage(.account))
            }
            AccountSettingsRow(title: L("Sign-in and security"),
                               subtitle: account.user?.twoStep == true ? L("Two-step sign-in is on") : L("Two-step sign-in is off")) {
                nav.push(.settingsPage(.security))
            }
            AccountSettingsRow(title: L("Shared links"), subtitle: nil) {
                nav.push(.settingsPage(.shares))
            }

            AccountSettingsHeading(L("Server"))
            AccountSettingsRow(title: L("Server address"), subtitle: AccountSettingsLogic.host(account.saved?.main)) {
                nav.push(.settingsPage(.server))
            }

            AccountSettingsHeading(L("Help"))
            AccountSettingsRow(title: L("Logs"), subtitle: nil) {
                nav.push(.settingsPage(.logs))
            }
            AccountSettingsRow(title: L("Log out"), subtitle: nil, chevron: false) {
                confirm = ConfirmDialog(message: L("Log out of Slopify on this device?"), confirm: L("Log out")) {
                    Task { await account.signOut() }
                }
            }

            AccountAboutBlock()
        }
        .accountSettingsSheet($sheet)
        .bottomSheet(isPresented: $showIcons, onDismiss: { appIcon = AccountAppIcon.current }) { AccountAppIconPicker() }
        .nameDialog($nameDialog)
        .confirmDialog($confirm)
        .sheet(item: $picking) { key in
            AccountColorPicker(title: L(key.title), hex: colors[keyPath: key.path]) { hex in pickColor(key, hex) }
                .ignoresSafeArea()
        }
        .onAppear { languagePick = Localizer.shared.userPick }
        .onChange(of: prefs.language) { _, _ in languagePick = Localizer.shared.userPick }
        .task { scrobbling = try? await account.api.call(Routes.scrobbling) }
    }

    private var colors: ThemeColors { themeStore.colors }

    private var profileRow: some View {
        AccountSettingsRow(title: account.user?.name ?? "", subtitle: L("View profile"), bold: true,
                    verticalPadding: (12, 16), action: { nav.push(.profile) }) {
            AccountAvatar(art: account.user?.avatar, name: account.user?.name, size: 56,
                          background: Theme.Fixed.drawerAvatarFallback, initialSize: 22, initialColor: .white)
        }
    }

    /// A colour of the theme: a 32 pt swatch, its name and what it paints. Tapped, it opens
    /// the system colour picker and from then on shows its value instead.
    private func colorRow(_ key: AccountSettingsLogic.ThemeKey) -> some View {
        let hex = colors[keyPath: key.path]
        let open = colorOpen == key
        return AccountSettingsRow(title: L(key.title), subtitle: open ? hex : L(key.paints), mono: open, action: {
            colorOpen = key
            picking = key
        }) {
            Circle().fill(RGB(hex: hex)?.color ?? .clear)
                .overlay(Circle().strokeBorder(theme.fg(0.25), lineWidth: 1))
                .frame(width: 32, height: 32)
        }
        .accessibilityIdentifier("settings.color." + key.rawValue)
    }

    // MARK: sheets

    private func qualitySheet(_ key: AccountSettingsLogic.QualityKey, prefs: [String: JSONValue]) -> AccountSettingsSheet {
        let cur = AccountSettingsLogic.quality(key, prefs: prefs)
        return AccountSettingsSheet(
            icon: .play,
            title: key == .phoneQuality ? L("Streaming quality on phones") : L("Streaming quality elsewhere"),
            options: AccountSettingsLogic.qualities.map { q in
                AccountSettingsOption(label: L(q.label), mark: q.id == cur.id ? .check : .none) { save([key.rawValue: .string(q.id)]) }
            })
    }

    private func crossfadeSheet(prefs: [String: JSONValue]) -> AccountSettingsSheet {
        let cur = AccountSettingsLogic.crossfade(prefs)
        return AccountSettingsSheet(
            icon: .play, title: L("Crossfade"),
            options: AccountSettingsLogic.crossfades.map { s in
                AccountSettingsOption(label: AccountSettingsLogic.crossfadeLabel(s), mark: s == cur ? .check : .none) { save(["crossfade": .number(Double(s))]) }
            })
    }

    private func languageSheet() -> AccountSettingsSheet {
        let all = [(code: "", name: L("Automatic"))] + Localizer.languages
        return AccountSettingsSheet(
            icon: .gear, title: L("Language"),
            options: all.map { l in
                AccountSettingsOption(label: l.name, mark: l.code == languagePick ? .check : .none) { pickLanguage(l.code) }
            })
    }

    private func themeSheet() -> AccountSettingsSheet {
        let current = ThemePreset.matching(colors)
        return AccountSettingsSheet(
            icon: .photo, title: L("Theme"),
            options: ThemePreset.all.map { p in
                AccountSettingsOption(label: p.label, mark: current?.name == p.name ? .check : .dot(RGB(hex: p.colors.accent)?.color ?? theme.accent)) {
                    setTheme(p.colors)
                }
            })
    }

    // MARK: saving

    /// A refused save toasts; the setting stays as picked.
    private func save(_ patch: [String: JSONValue]) {
        Task {
            do { try await prefs.update(patch) }
            catch { ToastCenter.shared.show(L("Could not save settings: {error}", ["error": error.localizedDescription])) }
        }
    }

    private func setTheme(_ c: ThemeColors) { save(["theme": c.prefValue]) }

    /// The picker reports every step of a drag; the colour is saved (and shown) once the finger
    /// has rested for a moment, not on every step.
    private func pickColor(_ key: AccountSettingsLogic.ThemeKey, _ hex: String) {
        var next = colors
        guard next[keyPath: key.path] != hex else { return }
        next[keyPath: key.path] = hex
        colorSave?.cancel()
        colorSave = Task {
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard !Task.isCancelled else { return }
            setTheme(next)
        }
    }

    /// The pick switches strings live here (no reload), then saves to the account.
    private func pickLanguage(_ code: String) {
        Localizer.shared.setUserPick(code)
        languagePick = code
        save(["language": .string(code)])
    }
}

/// The system colour picker, without alpha. `onPick` gets lowercase `#rrggbb` on every change.
private struct AccountColorPicker: UIViewControllerRepresentable {
    var title: String
    var hex: String
    var onPick: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onPick: onPick) }

    func makeUIViewController(context: Context) -> UIColorPickerViewController {
        let c = UIColorPickerViewController()
        c.supportsAlpha = false
        c.title = title
        if let rgb = RGB(hex: hex) { c.selectedColor = UIColor(rgb.color) }
        c.delegate = context.coordinator
        return c
    }

    func updateUIViewController(_ c: UIColorPickerViewController, context: Context) {
        context.coordinator.onPick = onPick
    }

    final class Coordinator: NSObject, UIColorPickerViewControllerDelegate {
        var onPick: (String) -> Void
        init(onPick: @escaping (String) -> Void) { self.onPick = onPick }

        func colorPickerViewController(_ c: UIColorPickerViewController, didSelect color: UIColor, continuously: Bool) {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            // sRGB components, whatever colour space the picker worked in.
            guard let srgb = color.cgColor.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil),
                  UIColor(cgColor: srgb).getRed(&r, green: &g, blue: &b, alpha: &a) else { return }
            onPick(AccountSettingsLogic.hex(red: r, green: g, blue: b))
        }
    }
}

/// About: the version, the licence, where the source is.
private struct AccountAboutBlock: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @State private var info: GetServerResponse?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(AccountAboutText.paragraph(version: info?.version, source: info?.source, fg: theme.fg))
                .padding(.top, 6)
            Text(AccountAboutText.app()).padding(.top, 14)
            Text(L("Not affiliated with Spotify.")).padding(.top, 14)
        }
        .font(.system(size: 14))
        .foregroundStyle(theme.fgDim)
        .tint(theme.fg)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 24)
        .task { info = try? await account.api.call(Routes.server) }
    }
}

enum AccountAboutText {
    /// `{app} is free software under the <a>GNU AGPL v3</a>.` and, when the server names where
    /// its source is, ` Source code · What leaves your server`. `version` is the server's.
    static func paragraph(version: String?, source: String?, fg: Color) -> AttributedString {
        let app = "Slopify" + (version.map { $0.isEmpty ? "" : " " + $0 } ?? "")
        var out = linked(L("{app} is free software under the <a>GNU AGPL v3</a>.", ["app": app]),
                         url: URL(string: "https://www.gnu.org/licenses/agpl-3.0.html"), fg: fg)
        guard var src = source, !src.isEmpty else { return out }
        while src.hasSuffix("/") { src.removeLast() }
        out += AttributedString(" ")
        out += link(L("Source code"), URL(string: src), fg: fg)
        out += AttributedString(" · ")
        out += link(L("What leaves your server"), URL(string: src + "/blob/main/docs/PRIVACY.md"), fg: fg)
        return out
    }

    /// "This app: 0.1.218 (1218)".
    static func app(_ bundle: Bundle = .main) -> String {
        let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        return L("This app: {version}", ["version": build.isEmpty ? version : "\(version) (\(build))"])
    }

    /// `<a>x</a>` in a translated string becomes a link.
    static func linked(_ s: String, url: URL?, fg: Color) -> AttributedString {
        guard let open = s.range(of: "<a>"), let close = s.range(of: "</a>", range: open.upperBound..<s.endIndex) else {
            return AttributedString(s)
        }
        var out = AttributedString(String(s[..<open.lowerBound]))
        out += link(String(s[open.upperBound..<close.lowerBound]), url, fg: fg)
        out += AttributedString(String(s[close.upperBound...]))
        return out
    }

    private static func link(_ text: String, _ url: URL?, fg: Color) -> AttributedString {
        var a = AttributedString(text)
        a.link = url
        a.underlineStyle = .single
        a.foregroundColor = fg
        return a
    }
}

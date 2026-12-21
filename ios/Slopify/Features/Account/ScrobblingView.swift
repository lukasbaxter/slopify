import SwiftUI

/// Settings › Scrobbling (UI.md 7.2.3): sending what is played to ListenBrainz (or anything
/// that speaks its API) with a token, and to Last.fm by allowing it there. The token goes to
/// the server and stays there; the app only ever learns whose it is.
struct ScrobblingView: View {
    @Environment(Account.self) private var account
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL
    @State private var runner = AccountRunner()
    @State private var state: Scrobbling?
    @State private var token = ""
    @State private var savedFlash = false
    @State private var flashTask: Task<Void, Never>?
    /// The Last.fm page was opened: the person allows Slopify there, then says so here.
    @State private var lastfmAsked = false
    @FocusState private var focused: Bool

    var body: some View {
        let lb = state?.listenbrainz
        AccountSettingsScaffold(title: L("Scrobbling"), chevron: 22, topPadding: 8) {
            if lb?.available == false {
                AccountSettingsCaption(L("This server has no ListenBrainz address set."))
            } else {
                AccountSettingsCaption(L("Get the token from listenbrainz.org, under Settings."))
                AccountField(label: L("ListenBrainz user token"), focused: focused) {
                    SecureField("", text: $token, prompt: Text(verbatim: "xxxxxxxx-xxxx-…").foregroundColor(theme.fgFaint))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit { if canSave { link() } }
                        .accessibilityIdentifier("scrobbling.token")
                }
                AccountSaveButton(title: savedFlash ? L("Saved") : L("Save"), enabled: canSave) { link() }
                AccountSettingsCaption(AccountSettingsLogic.scrobblingStatus(state))
            }

            if lb?.connected == true {
                AccountTextButton(title: L("Disconnect")) {
                    focused = false
                    let api = account.api
                    runner.run(L("Could not disconnect")) { state = try await api.call(Routes.listenbrainzUnlink) }
                }
                .disabled(runner.busy)
            }

            if let fm = state?.lastfm, fm.available { lastfm(fm) }
        }
        .task { state = try? await account.api.call(Routes.scrobbling) }
        .onDisappear { flashTask?.cancel() }
    }

    private var canSave: Bool {
        !runner.busy && state?.listenbrainz.available != false && !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    @ViewBuilder
    private func lastfm(_ fm: Scrobbling.Lastfm) -> some View {
        AccountSettingsHeading("Last.fm").padding(.bottom, 4)
        if let user = fm.username {
            AccountSettingsCaption(L("Scrobbling to Last.fm as {user}.", ["user": user]))
            AccountPill(L("Disconnect Last.fm")) {
                let api = account.api
                runner.run(L("Could not disconnect")) { state = try await api.call(Routes.lastfmUnlink) }
            }
            .disabled(runner.busy)
        } else {
            AccountSettingsCaption(lastfmAsked ? L("Allow Slopify on the Last.fm page that opened, then come back here.") : L("Last.fm is not linked."))
            HStack(spacing: 8) {
                AccountPill(L("Connect Last.fm")) {
                    let api = account.api
                    runner.run(L("Could not reach Last.fm")) {
                        let start = try await api.call(Routes.lastfmStart)
                        guard let url = URL(string: start.url) else { return }
                        openURL(url)
                        lastfmAsked = true
                    }
                }
                if lastfmAsked {
                    PrimaryButton(L("I have allowed it")) {
                        let api = account.api
                        runner.run(L("Could not link Last.fm"), done: L("Last.fm linked")) {
                            state = try await api.call(Routes.lastfmFinish)
                            lastfmAsked = false
                        }
                    }
                }
            }
            .disabled(runner.busy)
        }
    }

    private func link() {
        focused = false
        let api = account.api, typed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        runner.run(L("Could not save the token")) {
            state = try await api.call(Routes.listenbrainzLink, body: LinkListenbrainzBody(token: typed))
            token = ""
            savedFlash = true
            flashTask?.cancel()
            flashTask = Task {
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if !Task.isCancelled { savedFlash = false }
            }
        }
    }
}

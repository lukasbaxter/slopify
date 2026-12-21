import SwiftUI
import UIKit

/// What the app noted on this device, newest last: the last 500 lines, kept between launches.
/// Settings › Logs shows them, and a problem report sends the last 300 along.
@MainActor @Observable
final class AppLog {
    private(set) var lines: [String]

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let now: () -> Date
    static let key = "slopify.log"
    static let kept = 500

    init(defaults: UserDefaults = .standard, now: @escaping () -> Date = Date.init) {
        self.defaults = defaults
        self.now = now
        lines = defaults.stringArray(forKey: Self.key) ?? []
    }

    func add(_ text: String) {
        lines.append(Self.line(text, at: now()))
        if lines.count > Self.kept { lines.removeFirst(lines.count - Self.kept) }
        defaults.set(lines, forKey: Self.key)
    }

    /// "2026-12-21 14:03:07 text", in UTC so lines from two devices can be laid side by side.
    nonisolated static func line(_ text: String, at date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return f.string(from: date) + " " + text
    }

    /// What a report carries: the last 300 lines, each cut to 1000 characters.
    nonisolated static func forReport(_ lines: [String]) -> [String] {
        lines.suffix(300).map { String($0.prefix(1000)) }
    }
}

/// Settings › Logs: what this device logged, and a problem report that sends what the person
/// wrote with those lines to their server.
struct AccountLogsSection: View {
    @Environment(AppModel.self) private var app
    @Environment(Account.self) private var account
    @Environment(Connectivity.self) private var connectivity
    @Environment(\.theme) private var theme
    @State private var text = ""
    @State private var state: SendState = .idle
    @State private var copied = false
    @FocusState private var focused: Bool

    enum SendState: Equatable { case idle, sending, sent, failed(String) }

    var body: some View {
        let lines = app.log.lines
        HStack {
            Text(L("Logs")).font(.system(size: 20, weight: .bold)).foregroundStyle(theme.fg)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            SecondaryButton(copied ? L("Copied") : L("Copy")) {
                UIPasteboard.general.string = lines.joined(separator: "\n")
                copied = true
                Task { try? await Task.sleep(nanoseconds: 2_000_000_000); copied = false }
            }
            .disabled(lines.isEmpty)
        }
        .padding(.bottom, 12)

        // Starts at the newest line, like a terminal.
        ScrollView {
            Text(lines.isEmpty ? L("Nothing logged on this device yet.") : lines.joined(separator: "\n"))
                .font(.system(size: 12, design: .monospaced)).lineSpacing(3)
                .foregroundStyle(theme.fgDim)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10).padding(.horizontal, 12)
        }
        .defaultScrollAnchor(.bottom)
        .frame(minHeight: 120, maxHeight: 300)
        .background(theme.page, in: RoundedRectangle(cornerRadius: 4))
        .accessibilityIdentifier("logs.view")
        .padding(.bottom, 12)

        Text(L("Report a problem")).font(.system(size: 20, weight: .bold)).foregroundStyle(theme.fg)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 12).padding(.bottom, 12)
        ZStack(alignment: .topLeading) {
            if text.isEmpty {
                Text(L("What happened, and what were you doing?")).font(.system(size: 15)).foregroundStyle(theme.fgFaint)
                    .padding(.vertical, 12).padding(.horizontal, 14)
                    .allowsHitTesting(false)
            }
            TextEditor(text: $text)
                .font(.system(size: 15)).foregroundStyle(theme.fg)
                .scrollContentBackground(.hidden)
                .focused($focused)
                .padding(.vertical, 4).padding(.horizontal, 9)
                .frame(height: 104)
                .accessibilityIdentifier("logs.report")
        }
        .background(theme.field, in: RoundedRectangle(cornerRadius: Radius.art))
        .overlay(RoundedRectangle(cornerRadius: Radius.art).strokeBorder(focused ? theme.fg : Theme.Fixed.textFieldBorder, lineWidth: 1))
        .onChange(of: text) { _, new in
            if new.count > 4000 { text = String(new.prefix(4000)) }
            if state != .sending { state = .idle }
        }
        switch state {
        case .sent: Text(L("Sent. Thanks.")).font(.system(size: 14)).foregroundStyle(theme.accentInk).padding(.top, 12)
        case .failed(let why): Text(why).font(.system(size: 14)).foregroundStyle(theme.danger).padding(.top, 12)
        case .idle, .sending: EmptyView()
        }
        HStack {
            Spacer(minLength: 0)
            PrimaryButton(state == .sending ? L("Sending…") : L("Send report")) { send(lines) }
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || state == .sending)
        }
        .padding(.top, 12)
    }

    private func send(_ lines: [String]) {
        focused = false
        state = .sending
        let body = SendReportBody(message: text.trimmingCharacters(in: .whitespacesAndNewlines),
                                  logs: AppLog.forReport(lines), info: info())
        Task {
            do {
                _ = try await account.api.call(Routes.sendReport, body: body)
                state = .sent; text = ""
            } catch {
                let why = error.localizedDescription
                state = .failed(why.isEmpty ? L("Could not send") : why)
            }
        }
    }

    /// The device's type, as the report says it: nothing that names the person or the place.
    private func info() -> [String: JSONValue] {
        let screen = UIScreen.main.bounds.size
        let bundle = Bundle.main
        return [
            "device": .string(UIDevice.current.model),
            "system": .string(UIDevice.current.systemName + " " + UIDevice.current.systemVersion),
            "app": .string(bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""),
            "build": .string(bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""),
            "installed": .bool(true),
            "online": .bool(!connectivity.offline),
            "screen": .array([.number(Double(screen.width)), .number(Double(screen.height))]),
            "language": .string(Localizer.shared.language),
        ]
    }
}

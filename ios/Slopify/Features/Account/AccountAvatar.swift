import SwiftUI
import UIKit

/// A round user picture over its initial: the initial shows through while loading and when
/// there is no picture. The picture is aspect-filled into the circle (no zoom). The header's
/// small `Avatar` (Design) has two fixed looks; this one takes the disc and initial of the
/// drawer row (56), the Settings row (56) and the Profile and History heroes (128).
struct AccountAvatar: View {
    /// The user's picture (`User.avatar`), nil for the initial alone.
    var art: String?
    var name: String?
    var size: CGFloat
    var background: Color
    var initialSize: CGFloat
    var initialWeight: Font.Weight = .bold
    var initialColor: Color

    var body: some View {
        ZStack {
            Circle().fill(background)
            Text(AccountProfileLogic.initial(name))
                .font(.system(size: initialSize, weight: initialWeight))
                .foregroundStyle(initialColor)
            if art != nil { CoverImage(.art(art), size: size, shape: .circle, placeholder: .none) }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}

/// Photo bytes for the avatar upload: any picked image re-encoded as JPEG, at most 1024 px
/// on its long side (the server keeps its own renditions; HEIC is not among its types).
enum AccountProfilePhoto {
    static func jpeg(_ data: Data, maxSide: CGFloat = 1024) -> Data? {
        guard let img = UIImage(data: data), img.size.width > 0, img.size.height > 0 else { return nil }
        let scale = min(1, maxSide / max(img.size.width * img.scale, img.size.height * img.scale))
        let target = CGSize(width: (img.size.width * img.scale * scale).rounded(), height: (img.size.height * img.scale * scale).rounded())
        let fmt = UIGraphicsImageRendererFormat.default(); fmt.scale = 1
        let out = UIGraphicsImageRenderer(size: target, format: fmt).image { _ in img.draw(in: CGRect(origin: .zero, size: target)) }
        return out.jpegData(compressionQuality: 0.9)
    }
}

/// Changing the account's own picture and name, from Profile and from Settings.
@MainActor
enum AccountProfileActions {
    /// Sends a picked photo as the new picture. The server answers with the account, whose
    /// `avatar` is a new id, so every place that shows it reloads by itself.
    static func upload(_ raw: Data?, account: Account) async {
        guard let raw, let jpeg = AccountProfilePhoto.jpeg(raw) else {
            ToastCenter.shared.show(L("Could not upload: {error}", ["error": L("not an image")]))
            return
        }
        do {
            account.took(try await account.api.upload(Routes.setAvatar, data: jpeg, contentType: "image/jpeg"))
            ToastCenter.shared.show(L("Profile picture updated"))
        } catch {
            ToastCenter.shared.show(L("Could not upload: {error}", ["error": error.localizedDescription]))
        }
    }

    static func removePhoto(account: Account) async {
        do {
            account.took(try await account.api.call(Routes.removeAvatar))
            ToastCenter.shared.show(L("Profile picture removed"))
        } catch {
            ToastCenter.shared.show("\(L("Could not remove the photo")): \(error.localizedDescription)")
        }
    }

    /// The name prompt. The name is what the account signs in with, so the server may say no
    /// (taken, a character it does not allow): its reason is shown.
    static func renameDialog(account: Account) -> NameDialog {
        NameDialog(title: L("Change name"), initial: account.user?.name ?? "", confirm: L("Save")) { typed in
            guard AccountSettingsLogic.canRename(typed, current: account.user?.name) else { return }
            let name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
            Task {
                do {
                    account.took(try await account.api.call(Routes.rename, body: RenameMeBody(name: name)))
                    ToastCenter.shared.show(L("Name changed"))
                } catch {
                    ToastCenter.shared.show("\(L("Could not change the name")): \(error.localizedDescription)", seconds: 4)
                }
            }
        }
    }
}

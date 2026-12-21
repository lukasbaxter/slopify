import Foundation
import UIKit

/// How this install names itself to the server: the `x-device-id` header of every call, the
/// device in the session's hello, and the name in the account's device list.
struct DeviceIdentity: Sendable, Equatable {
    /// Made up once and kept; the session knows devices by it.
    var id: String
    var name: String
    var kind: LoginBody.Kind

    static let defaultsKey = "slopify.deviceId"

    @MainActor
    static func current(_ defaults: UserDefaults = .standard) -> DeviceIdentity {
        let name = UIDevice.current.name.isEmpty ? UIDevice.current.model : UIDevice.current.name
        // The contract has no kind for tablets; an iPad signs in as a phone.
        return DeviceIdentity(id: storedId(defaults), name: String(name.prefix(80)), kind: .phone)
    }

    static func storedId(_ defaults: UserDefaults = .standard) -> String {
        if let id = defaults.string(forKey: defaultsKey), isValid(id) { return id }
        let id = randomId()
        defaults.set(id, forKey: defaultsKey)
        return id
    }

    static func isValid(_ id: String) -> Bool {
        (8...64).contains(id.count) && id.unicodeScalars.allSatisfy { $0 == "_" || $0 == "-" || ($0.isASCII && CharacterSet.alphanumerics.contains($0)) }
    }

    /// 32 hex digits, like the web app's.
    static func randomId() -> String {
        (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }
}

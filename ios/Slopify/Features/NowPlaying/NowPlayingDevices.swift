import Foundation

/// One row of the "Connect to a device" sheet: this phone, or another device signed in to the
/// same account that can make sound (a browser, another phone, the desktop or TV app).
struct NowPlayingDevice: Hashable, Identifiable, Sendable {
    var id: String
    var name: String
    var kind: DeviceInfo.Kind
    var isThisPhone = false
}

enum NowPlayingDevices {
    static func thisPhone(_ d: DeviceInfo) -> NowPlayingDevice {
        NowPlayingDevice(id: d.id, name: d.name, kind: d.kind, isThisPhone: true)
    }

    /// The other devices that can play, in the server's order. The one the session is on stays
    /// listed even when it has gone offline.
    static func others(_ devices: [ConnectedDevice], output: OutputDevice?, me: String) -> [NowPlayingDevice] {
        var out = devices.filter { $0.id != me && $0.canPlay }.map { NowPlayingDevice(id: $0.id, name: $0.name, kind: $0.kind) }
        if let o = output, o.id != me, !out.contains(where: { $0.id == o.id }) {
            out.append(NowPlayingDevice(id: o.id, name: o.name, kind: o.kind))
        }
        return out
    }

    /// The device the sound is on: another one while this phone is its remote control, else
    /// this phone (also when the session's device is gone: Play starts here).
    static func active(output: OutputDevice?, remote: Bool, me: DeviceInfo) -> NowPlayingDevice {
        guard remote, let o = output else { return thisPhone(me) }
        return NowPlayingDevice(id: o.id, name: o.name, kind: o.kind)
    }

    /// This phone is "This Phone", whatever it told the server.
    static func name(_ d: NowPlayingDevice) -> String { d.isThisPhone ? L("This Phone") : d.name }

    /// The grey line under the name.
    static func subline(_ d: NowPlayingDevice) -> String {
        if d.isThisPhone { return L("Phone playback") }
        switch d.kind {
        case .phone: return L("Phone")
        case .desktop: return L("Desktop")
        case .tv: return "Slopify TV"
        default: return "Slopify"
        }
    }

    static func icon(_ d: NowPlayingDevice) -> Icon {
        switch d.kind {
        case .phone: .devicePhone
        case .desktop: .deviceDesktop
        case .tv: .deviceTV
        case .web: .deviceLaptop
        default: d.isThisPhone ? .devicePhone : .deviceCast
        }
    }
}

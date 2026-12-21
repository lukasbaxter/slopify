import CryptoKit
import Foundation

/// Proves a home (LAN) address is really this server before any token goes to it: the app
/// makes up a number, the address answers with its HMAC under a key only this account and its
/// server know (`GET /server/addresses`), and the server answers only callers on its own network.
enum HomeProof {
    static func nonce() -> String {
        (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }

    static func expected(keyHex: String, nonce: String) -> String? {
        guard let key = Data(hex: keyHex) else { return nil }
        let mac = HMAC<SHA256>.authenticationCode(for: Data(nonce.utf8), using: SymmetricKey(data: key))
        return Data(mac).map { String(format: "%02x", $0) }.joined()
    }

    static func verify(keyHex: String, nonce: String, proof: String) -> Bool {
        guard let want = expected(keyHex: keyHex, nonce: nonce), want.count == proof.count else { return false }
        // constant time
        return zip(want.utf8, proof.lowercased().utf8).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
    }

    /// Asks `home` for a proof. No token is sent. Short timeout: this runs on every network change.
    static func check(home: URL, userId: String, keyHex: String, timeout: TimeInterval, session: URLSession = .shared) async -> Bool {
        let n = nonce()
        guard let url = try? APIClient.url(base: home, Routes.proof, params: NoValue(), query: .init(u: userId, n: n)) else { return false }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.httpMethod = Routes.proof.method.rawValue
        guard let (data, resp) = try? await session.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let r = try? JSONDecoder().decode(GetServerProofResponse.self, from: data) else { return false }
        return verify(keyHex: keyHex, nonce: n, proof: r.proof)
    }
}

extension Data {
    init?(hex: String) {
        guard hex.count % 2 == 0 else { return nil }
        var d = Data(capacity: hex.count / 2)
        var i = hex.startIndex
        while i < hex.endIndex {
            let j = hex.index(i, offsetBy: 2)
            guard let b = UInt8(hex[i..<j], radix: 16) else { return nil }
            d.append(b); i = j
        }
        self = d
    }
}

import Foundation

/// Why a call failed. The server says no with `{ error, message }`: `error` is a fixed word
/// ("not_found", "code_required") to switch on, `message` is for people.
enum APIError: Error, LocalizedError, Equatable {
    /// The server answered, with a status that is not 2xx.
    case server(status: Int, code: String, message: String)
    /// The server could not be reached.
    case offline
    /// The answer was not what the contract says.
    case decoding(String)

    /// The server's fixed word, nil for `offline` and `decoding`.
    var code: String? {
        if case .server(_, let code, _) = self { return code }
        return nil
    }

    var status: Int? {
        if case .server(let status, _, _) = self { return status }
        return nil
    }

    /// 401 on a signed-in route: the token is dead (the client has already told `onUnauthorized`).
    var isUnauthorized: Bool { status == 401 }

    var errorDescription: String? {
        switch self {
        case .server(_, _, let message): return message
        case .offline: return "offline"
        case .decoding(let m): return m
        }
    }

    /// The codes the app acts on. Anything else is shown by its message.
    enum Code {
        static let unauthorized = "unauthorized"
        /// The password was right; the account also wants a code from its authenticator app.
        static let codeRequired = "code_required"
        static let codeWrong = "code_wrong"
        static let passwordChangeRequired = "password_change_required"
        static let notFound = "not_found"
        static let conflict = "conflict"
        static let tooManyRequests = "too_many_requests"
    }
}

/// `try await api.call(...)` failed with this code: `catch let e where e.apiCode == APIError.Code.codeRequired`.
extension Error {
    var apiCode: String? { (self as? APIError)?.code }
}

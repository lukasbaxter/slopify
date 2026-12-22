// Contract.swift
//
// GENERATED from packages/contract/src by ios/tools/generate.mjs. DO NOT EDIT.
// Regenerate:  npm run ios:contract            (from the repository root)
// Check:       node ios/tools/generate.mjs --check   (fails when this file is stale)
//
// Contract: @slopify/contract 0.2.0-dev, API prefix /api/v1. The contract carries no API version number
// of its own; GET /capabilities answers with the running server's `apiVersion`.
// 197 routes, 382 types (340 structs, 29 string enums, 13 unions).
//
// How the contract is read:
// - A schema with a name in the contract keeps it (Track, Session). What a route takes and answers is named
//   after the route's id: GetAlbumParams, SearchQuery, LoginBody, GetHomeResponse; the elements of a list that
//   is answered directly are ...ResponseItem. Unnamed shapes inside a type are nested in it and named after
//   their field (Track.Gain, Session.Repeat; one element of `options` is Option). The same unnamed shape is
//   one Swift type wherever it turns up: the first place owns it.
// - Optional or nullable fields are Swift optionals and decode from a missing key and from null alike.
//   Where a request tells the two apart the field is a double optional: nil leaves it out, .some(nil) sends null.
//   A nullable field that a request must carry is sent as null when nil.
// - A field with a default is optional in what is only sent (leave it out and the server fills it in) and
//   always there in what is received.
// - String enums take values this file does not know: they decode as `.unknown(value)` (see OpenStringEnum).
//   Unions told apart by a field (`type`, `kind`, `mode`) that the app receives have `.unknown(tag)` likewise.
// - Timestamps stay numbers: `Timestamp` is a Double of milliseconds since 1970, rounded to whole ones when sent.
// - `Routes.x` are the contract's `routes.x`. Routes whose answer or body is a file use `Data`.

import Foundation

// MARK: - Support

/// Milliseconds since 1970, UTC. A number on the wire and kept as one here.
/// The server takes whole milliseconds only: the generated types round a timestamp when they send one.
public typealias Timestamp = Double

/// Stands in for params, a query or a body that a route does not have.
public struct NoValue: Codable, Sendable, Hashable {
    public init() {}
}

/// Free-form JSON: what the contract leaves open (preferences, details of an audit event).
public enum JSONValue: Codable, Sendable, Hashable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let value = try? c.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? c.decode(Double.self) {
            self = .number(value)
        } else if let value = try? c.decode(String.self) {
            self = .string(value)
        } else if let value = try? c.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try c.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let value): try c.encode(value)
        case .number(let value): try c.encode(value)
        case .string(let value): try c.encode(value)
        case .array(let value): try c.encode(value)
        case .object(let value): try c.encode(value)
        }
    }

    /// As it is written in a path or a query: text as it is, whole numbers without ".0". Nil for null, lists and objects.
    public var plainText: String? {
        switch self {
        case .string(let value): value
        case .bool(let value): value ? "true" : "false"
        case .number(let value): value == value.rounded() && abs(value) < 1e15 ? String(Int64(value)) : String(value)
        case .null, .array, .object: nil
        }
    }
}

extension JSONValue: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral,
    ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral {
    public init(nilLiteral: ()) { self = .null }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(stringLiteral value: String) { self = .string(value) }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last })) }
}

/// A set of words from the contract ("off", "all", "one") that a newer server may add to.
/// A word this file does not know decodes as `.unknown(word)` instead of failing; `allCases` holds the known ones.
public protocol OpenStringEnum: RawRepresentable, Codable, Sendable, Hashable, CaseIterable where RawValue == String {
    init(rawValue: String)
}

extension OpenStringEnum {
    public init(from decoder: Decoder) throws {
        self.init(rawValue: try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

public enum HTTPMethod: String, Sendable, Hashable {
    case get = "GET"
    case post = "POST"
    case put = "PUT"
    case patch = "PATCH"
    case delete = "DELETE"
}

/// Who may call a route.
public enum RouteAccess: String, Sendable, Hashable {
    /// No sign-in.
    case `public`
    /// Any signed-in account.
    case user
    /// Admins only.
    case admin
}

public enum RouteError: Error, Sendable, Hashable {
    /// The params have no (or an empty) value for a `:name` in the path.
    case missingPathParameter(route: String, name: String)
    /// A query value that is not text, a number, a boolean or a list of those.
    case unsupportedQueryValue(route: String, name: String)
}

/// One route of the API: what to call and the types that go in and come out.
/// `NoValue` stands for params, query or body the route does not have; `Data` for a
/// body or an answer that is a file (see `consumes` and `produces`).
public struct Route<Params: Encodable & Sendable, Query: Encodable & Sendable, Body: Encodable & Sendable, Response: Decodable & Sendable>: Sendable {
    /// The route's name in the contract.
    public let id: String
    public let method: HTTPMethod
    /// The path under `Routes.apiPrefix`, with `:name` where a parameter goes.
    public let path: String
    public let access: RouteAccess
    /// A media address: besides the Authorization header it takes a stream ticket in the query ("?t=...").
    public let ticket: Bool
    /// Still allowed while the account must change its password.
    public let allowedDuringPasswordChange: Bool
    /// What this route changes for the account ("likes", "playlists", ...): the topic of the socket's "change" message.
    public let changes: String?
    /// Set when the body is a file, not JSON: the kind of file ("image/*").
    public let consumes: String?
    /// Set when the answer is a file, not JSON: the kind of file ("audio/*").
    public let produces: String?

    public init(
        id: String,
        method: HTTPMethod,
        path: String,
        access: RouteAccess,
        ticket: Bool = false,
        allowedDuringPasswordChange: Bool = false,
        changes: String? = nil,
        consumes: String? = nil,
        produces: String? = nil
    ) {
        self.id = id
        self.method = method
        self.path = path
        self.access = access
        self.ticket = ticket
        self.allowedDuringPasswordChange = allowedDuringPasswordChange
        self.changes = changes
        self.consumes = consumes
        self.produces = produces
    }

    /// The whole path, `Routes.apiPrefix` included, with each `:name` filled in from `params`.
    /// Already percent-encoded: give it to `URLComponents.percentEncodedPath`.
    public func resolvedPath(_ params: Params) throws -> String {
        let values = try ContractEncoding.fields(of: params)
        var out = Routes.apiPrefix
        var rest = Substring(path)
        while let colon = rest.firstIndex(of: ":") {
            out += rest[..<colon]
            let after = rest[rest.index(after: colon)...]
            let name = after.prefix { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
            guard !name.isEmpty, let text = values[String(name)]?.plainText, !text.isEmpty else {
                throw RouteError.missingPathParameter(route: id, name: String(name))
            }
            out += ContractEncoding.escape(text)
            rest = after.dropFirst(name.count)
        }
        out += rest
        return out
    }

    /// The query as items, sorted by name. Nil values are left out; a list gives one item per element.
    /// Mind that `URLComponents.queryItems` leaves "+" as it is, which the server reads as a space:
    /// `percentEncodedQuery(_:)` does not have that problem.
    public func queryItems(_ query: Query) throws -> [URLQueryItem] {
        let values = try ContractEncoding.fields(of: query)
        var items: [URLQueryItem] = []
        for name in values.keys.sorted() {
            guard let value = values[name] else { continue }
            switch value {
            case .null:
                continue
            case .array(let list):
                for element in list {
                    guard let text = element.plainText else { throw RouteError.unsupportedQueryValue(route: id, name: name) }
                    items.append(URLQueryItem(name: name, value: text))
                }
            default:
                guard let text = value.plainText else { throw RouteError.unsupportedQueryValue(route: id, name: name) }
                items.append(URLQueryItem(name: name, value: text))
            }
        }
        return items
    }

    /// The query as "a=1&b=two", percent-encoded, for `URLComponents.percentEncodedQuery`. Nil when there is nothing to send.
    public func percentEncodedQuery(_ query: Query) throws -> String? {
        let items = try queryItems(query)
        if items.isEmpty { return nil }
        return items.map { "\(ContractEncoding.escape($0.name))=\(ContractEncoding.escape($0.value ?? ""))" }.joined(separator: "&")
    }
}

extension Route where Params == NoValue {
    /// The whole path of a route without parameters, `Routes.apiPrefix` included.
    public func resolvedPath() throws -> String {
        try resolvedPath(NoValue())
    }
}

extension Route where Query == NoValue {
    /// A route without a query has no items.
    public func queryItems() -> [URLQueryItem] {
        []
    }
}

public enum ContractEncoding {
    /// The top-level fields of params or a query, as they would be sent.
    public static func fields<T: Encodable>(of value: T) throws -> [String: JSONValue] {
        let json = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
        if case .object(let fields) = json { return fields }
        return [:]
    }

    /// Percent-encodes everything but letters, digits and "-._~", so the result is safe as one path segment or one query value.
    public static func escape(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? text
    }

    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
}

/// Every route of the API, under the names the contract gives them.
public enum Routes {
    /// What every path starts with.
    public static let apiPrefix = "/api/v1"
    /// The live connection (a WebSocket), under `apiPrefix`. Signed in by the Authorization header.
    public static let sessionSocketPath = "/session/socket"
}

// MARK: - auth.ts

public struct AdminUser: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var role: Role
    public var mustChangePassword: Bool
    /// A picture id for /art, or null
    public var avatar: String?
    /// Signing in takes a code from an authenticator app as well
    public var twoStep: Bool
    /// Optional. Signs in like the name does, and is where codes are mailed. Seen by the account itself and by admins.
    public var email: String?
    public var createdAt: Timestamp
    public var lastSeenAt: Timestamp?

    public init(
        id: String,
        name: String,
        role: Role,
        mustChangePassword: Bool,
        avatar: String?,
        twoStep: Bool,
        email: String?,
        createdAt: Timestamp,
        lastSeenAt: Timestamp?
    ) {
        self.id = id
        self.name = name
        self.role = role
        self.mustChangePassword = mustChangePassword
        self.avatar = avatar
        self.twoStep = twoStep
        self.email = email
        self.createdAt = createdAt
        self.lastSeenAt = lastSeenAt
    }
}

public enum Role: OpenStringEnum {
    case admin
    case user
    /// A value this version of the app does not know, as the server sent it.
    case unknown(String)

    public static let allCases: [Role] = [.admin, .user]

    public init(rawValue: String) {
        switch rawValue {
        case "admin": self = .admin
        case "user": self = .user
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .admin: "admin"
        case .user: "user"
        case .unknown(let value): value
        }
    }
}

public struct Device: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var kind: DeviceKind
    public var createdAt: Timestamp
    public var lastSeenAt: Timestamp
    /// Null: never
    public var expiresAt: Timestamp?
    /// The sign-in this request was made with
    public var current: Bool

    public init(
        id: String,
        name: String,
        kind: DeviceKind,
        createdAt: Timestamp,
        lastSeenAt: Timestamp,
        expiresAt: Timestamp?,
        current: Bool
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.createdAt = createdAt
        self.lastSeenAt = lastSeenAt
        self.expiresAt = expiresAt
        self.current = current
    }
}

public enum DeviceKind: OpenStringEnum {
    case web
    case phone
    case desktop
    case tv
    case service
    case household
    /// A value this version of the app does not know, as the server sent it.
    case unknown(String)

    public static let allCases: [DeviceKind] = [.web, .phone, .desktop, .tv, .service, .household]

    public init(rawValue: String) {
        switch rawValue {
        case "web": self = .web
        case "phone": self = .phone
        case "desktop": self = .desktop
        case "tv": self = .tv
        case "service": self = .service
        case "household": self = .household
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .web: "web"
        case .phone: "phone"
        case .desktop: "desktop"
        case .tv: "tv"
        case .service: "service"
        case .household: "household"
        case .unknown(let value): value
        }
    }
}

public struct User: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var role: Role
    public var mustChangePassword: Bool
    /// A picture id for /art, or null
    public var avatar: String?
    /// Signing in takes a code from an authenticator app as well
    public var twoStep: Bool
    /// Optional. Signs in like the name does, and is where codes are mailed. Seen by the account itself and by admins.
    public var email: String?

    public init(
        id: String,
        name: String,
        role: Role,
        mustChangePassword: Bool,
        avatar: String?,
        twoStep: Bool,
        email: String?
    ) {
        self.id = id
        self.name = name
        self.role = role
        self.mustChangePassword = mustChangePassword
        self.avatar = avatar
        self.twoStep = twoStep
        self.email = email
    }
}

public struct LoginBody: Codable, Sendable, Hashable {
    /// The account's name or its email address
    public var username: String
    public var password: String
    /// From the authenticator app, or a recovery code
    public var code: String?
    /// Name shown in the device list
    /// Default: "".
    public var device: String?
    /// Default: "web".
    public var kind: Kind?

    public init(username: String, password: String, code: String? = nil, device: String? = nil, kind: Kind? = nil) {
        self.username = username
        self.password = password
        self.code = code
        self.device = device
        self.kind = kind
    }

    public enum Kind: OpenStringEnum {
        case web
        case phone
        case desktop
        case tv
        case service
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.web, .phone, .desktop, .tv, .service]

        public init(rawValue: String) {
            switch rawValue {
            case "web": self = .web
            case "phone": self = .phone
            case "desktop": self = .desktop
            case "tv": self = .tv
            case "service": self = .service
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .web: "web"
            case .phone: "phone"
            case .desktop: "desktop"
            case .tv: "tv"
            case .service: "service"
            case .unknown(let value): value
            }
        }
    }
}

public struct SignedIn: Codable, Sendable, Hashable {
    public var token: String
    public var user: User

    public init(token: String, user: User) {
        self.token = token
        self.user = user
    }
}

public struct RenameMeBody: Codable, Sendable, Hashable {
    public var name: String

    public init(name: String) {
        self.name = name
    }
}

public struct ChangePasswordBody: Codable, Sendable, Hashable {
    /// Not needed while a change is required
    public var current: String?
    public var password: String

    public init(current: String? = nil, password: String) {
        self.current = current
        self.password = password
    }
}

public struct RegisterBody: Codable, Sendable, Hashable {
    public var invite: String
    public var username: String
    public var password: String
    /// Default: "".
    public var device: String?
    /// Default: "web".
    public var kind: LoginBody.Kind?

    public init(
        invite: String,
        username: String,
        password: String,
        device: String? = nil,
        kind: LoginBody.Kind? = nil
    ) {
        self.invite = invite
        self.username = username
        self.password = password
        self.device = device
        self.kind = kind
    }
}

public struct GetSignInMethodsResponse: Codable, Sendable, Hashable {
    public var password: Bool
    public var passkeys: Bool
    /// A plugin that sends mail is switched on: a forgotten password can be replaced by a mailed code, and a mailed code signs in
    public var mail: Bool

    public init(password: Bool, passkeys: Bool, mail: Bool) {
        self.password = password
        self.passkeys = passkeys
        self.mail = mail
    }
}

public struct StartQuickConnectBody: Codable, Sendable, Hashable {
    /// Default: "".
    public var device: String?
    /// Default: "tv".
    public var kind: LoginBody.Kind?

    public init(device: String? = nil, kind: LoginBody.Kind? = nil) {
        self.device = device
        self.kind = kind
    }
}

public struct StartQuickConnectResponse: Codable, Sendable, Hashable {
    public var code: String
    public var secret: String
    public var expiresAt: Timestamp

    public init(code: String, secret: String, expiresAt: Timestamp) {
        self.code = code
        self.secret = secret
        self.expiresAt = expiresAt
    }
}

public struct FinishQuickConnectBody: Codable, Sendable, Hashable {
    public var secret: String

    public init(secret: String) {
        self.secret = secret
    }
}

public struct FinishQuickConnectResponse: Codable, Sendable, Hashable {
    public var approved: Bool
    public var token: String?
    public var user: User?

    public init(approved: Bool, token: String? = nil, user: User? = nil) {
        self.approved = approved
        self.token = token
        self.user = user
    }
}

public struct LookQuickConnectParams: Codable, Sendable, Hashable {
    public var code: String

    public init(code: String) {
        self.code = code
    }
}

public struct QuickConnectDevice: Codable, Sendable, Hashable {
    public var device: String
    public var kind: DeviceKind
    public var address: String

    public init(device: String, kind: DeviceKind, address: String) {
        self.device = device
        self.kind = kind
        self.address = address
    }
}

public struct ApproveQuickConnectParams: Codable, Sendable, Hashable {
    public var code: String

    public init(code: String) {
        self.code = code
    }
}

public struct StartPairingResponse: Codable, Sendable, Hashable {
    public var code: String
    public var expiresAt: Timestamp

    public init(code: String, expiresAt: Timestamp) {
        self.code = code
        self.expiresAt = expiresAt
    }
}

public struct FinishPairingBody: Codable, Sendable, Hashable {
    public var code: String
    /// Default: "".
    public var device: String?
    /// Default: "phone".
    public var kind: LoginBody.Kind?

    public init(code: String, device: String? = nil, kind: LoginBody.Kind? = nil) {
        self.code = code
        self.device = device
        self.kind = kind
    }
}

public struct ForgotPasswordBody: Codable, Sendable, Hashable {
    /// The account's name or its email address
    public var username: String

    public init(username: String) {
        self.username = username
    }
}

public struct ResetPasswordBody: Codable, Sendable, Hashable {
    /// The account's name or its email address
    public var username: String
    public var code: String
    public var password: String

    public init(username: String, code: String, password: String) {
        self.username = username
        self.code = code
        self.password = password
    }
}

public struct MailLoginCodeBody: Codable, Sendable, Hashable {
    /// The account's name or its email address
    public var username: String

    public init(username: String) {
        self.username = username
    }
}

public struct MailCodeLoginBody: Codable, Sendable, Hashable {
    /// The account's name or its email address
    public var username: String
    public var code: String
    /// From the authenticator app, or a recovery code
    public var twoStep: String?
    /// Default: "".
    public var device: String?
    /// Default: "web".
    public var kind: LoginBody.Kind?

    public init(
        username: String,
        code: String,
        twoStep: String? = nil,
        device: String? = nil,
        kind: LoginBody.Kind? = nil
    ) {
        self.username = username
        self.code = code
        self.twoStep = twoStep
        self.device = device
        self.kind = kind
    }
}

public struct SetEmailBody: Codable, Sendable, Hashable {
    public var email: String?
    public var password: String

    public init(email: String?, password: String) {
        self.email = email
        self.password = password
    }

    private enum CodingKeys: String, CodingKey { case email, password }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.email, forKey: .email)
        try c.encode(self.password, forKey: .password)
    }
}

public struct SetEmailResponse: Codable, Sendable, Hashable {
    /// The address a code was mailed to
    public var pending: String?

    public init(pending: String?) {
        self.pending = pending
    }
}

public struct ConfirmEmailBody: Codable, Sendable, Hashable {
    public var code: String

    public init(code: String) {
        self.code = code
    }
}

public struct PasskeyLoginOptionsResponse: Codable, Sendable, Hashable {
    public var challenge: String
    public var rpId: String
    public var timeout: Int
    /// Always "preferred".
    public var userVerification: String
    public var allowCredentials: [Never]

    public init(
        challenge: String,
        rpId: String,
        timeout: Int,
        userVerification: String = "preferred",
        allowCredentials: [Never]
    ) {
        self.challenge = challenge
        self.rpId = rpId
        self.timeout = timeout
        self.userVerification = userVerification
        self.allowCredentials = allowCredentials
    }
}

public struct PasskeyLoginBody: Codable, Sendable, Hashable {
    public var credential: Credential
    /// Default: "".
    public var device: String?
    /// Default: "web".
    public var kind: LoginBody.Kind?

    public init(credential: Credential, device: String? = nil, kind: LoginBody.Kind? = nil) {
        self.credential = credential
        self.device = device
        self.kind = kind
    }

    public struct Credential: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var response: Response

        public init(id: String, response: Response) {
            self.id = id
            self.response = response
        }

        public struct Response: Codable, Sendable, Hashable {
            public var clientDataJSON: String
            public var authenticatorData: String
            public var signature: String
            /// Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.
            public var userHandle: String??

            public init(
                clientDataJSON: String,
                authenticatorData: String,
                signature: String,
                userHandle: String?? = nil
            ) {
                self.clientDataJSON = clientDataJSON
                self.authenticatorData = authenticatorData
                self.signature = signature
                self.userHandle = userHandle
            }

            private enum CodingKeys: String, CodingKey { case clientDataJSON, authenticatorData, signature, userHandle }

            public init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                self.clientDataJSON = try c.decode(String.self, forKey: .clientDataJSON)
                self.authenticatorData = try c.decode(String.self, forKey: .authenticatorData)
                self.signature = try c.decode(String.self, forKey: .signature)
                self.userHandle = c.contains(.userHandle) ? .some(try c.decodeIfPresent(String.self, forKey: .userHandle)) : nil
            }

            public func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(self.clientDataJSON, forKey: .clientDataJSON)
                try c.encode(self.authenticatorData, forKey: .authenticatorData)
                try c.encode(self.signature, forKey: .signature)
                if let present = self.userHandle { try c.encode(present, forKey: .userHandle) }
            }
        }
    }
}

public struct Passkey: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var createdAt: Timestamp
    public var lastUsedAt: Timestamp?

    public init(id: String, name: String, createdAt: Timestamp, lastUsedAt: Timestamp?) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.lastUsedAt = lastUsedAt
    }
}

public struct PasskeyRegisterOptionsBody: Codable, Sendable, Hashable {
    public var password: String

    public init(password: String) {
        self.password = password
    }
}

public struct PasskeyRegisterOptionsResponse: Codable, Sendable, Hashable {
    public var rp: Rp
    public var user: PasskeyRegisterOptionsResponseUser
    public var challenge: String
    public var pubKeyCredParams: [PubKeyCredParam]
    public var timeout: Int
    /// Always "none".
    public var attestation: String
    public var authenticatorSelection: AuthenticatorSelection
    public var excludeCredentials: [ExcludeCredential]

    public init(
        rp: Rp,
        user: PasskeyRegisterOptionsResponseUser,
        challenge: String,
        pubKeyCredParams: [PubKeyCredParam],
        timeout: Int,
        attestation: String = "none",
        authenticatorSelection: AuthenticatorSelection,
        excludeCredentials: [ExcludeCredential]
    ) {
        self.rp = rp
        self.user = user
        self.challenge = challenge
        self.pubKeyCredParams = pubKeyCredParams
        self.timeout = timeout
        self.attestation = attestation
        self.authenticatorSelection = authenticatorSelection
        self.excludeCredentials = excludeCredentials
    }

    public struct Rp: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    public struct PasskeyRegisterOptionsResponseUser: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var name: String
        public var displayName: String

        public init(id: String, name: String, displayName: String) {
            self.id = id
            self.name = name
            self.displayName = displayName
        }
    }

    public struct PubKeyCredParam: Codable, Sendable, Hashable {
        /// Always "public-key".
        public var type: String
        public var alg: Int

        public init(type: String = "public-key", alg: Int) {
            self.type = type
            self.alg = alg
        }
    }

    public struct AuthenticatorSelection: Codable, Sendable, Hashable {
        /// Always "required".
        public var residentKey: String
        /// Always true.
        public var requireResidentKey: Bool
        /// Always "preferred".
        public var userVerification: String

        public init(
            residentKey: String = "required",
            requireResidentKey: Bool = true,
            userVerification: String = "preferred"
        ) {
            self.residentKey = residentKey
            self.requireResidentKey = requireResidentKey
            self.userVerification = userVerification
        }
    }

    public struct ExcludeCredential: Codable, Sendable, Hashable, Identifiable {
        /// Always "public-key".
        public var type: String
        public var id: String
        public var transports: [String]

        public init(type: String = "public-key", id: String, transports: [String]) {
            self.type = type
            self.id = id
            self.transports = transports
        }
    }
}

public struct PasskeyRegisterBody: Codable, Sendable, Hashable {
    public var credential: Credential
    public var name: String?

    public init(credential: Credential, name: String? = nil) {
        self.credential = credential
        self.name = name
    }

    public struct Credential: Codable, Sendable, Hashable {
        public var response: Response

        public init(response: Response) {
            self.response = response
        }

        public struct Response: Codable, Sendable, Hashable {
            public var clientDataJSON: String
            public var attestationObject: String
            public var transports: [String]?

            public init(clientDataJSON: String, attestationObject: String, transports: [String]? = nil) {
                self.clientDataJSON = clientDataJSON
                self.attestationObject = attestationObject
                self.transports = transports
            }
        }
    }
}

public struct RenamePasskeyParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RenamePasskeyBody: Codable, Sendable, Hashable {
    public var name: String

    public init(name: String) {
        self.name = name
    }
}

public struct RemovePasskeyParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RemoveUserPasskeysParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RemoveUserPasskeysResponse: Codable, Sendable, Hashable {
    public var removed: Int

    public init(removed: Int) {
        self.removed = removed
    }
}

public struct GetTwoStepResponse: Codable, Sendable, Hashable {
    public var enabled: Bool
    public var recoveryCodesLeft: Int

    public init(enabled: Bool, recoveryCodesLeft: Int) {
        self.enabled = enabled
        self.recoveryCodesLeft = recoveryCodesLeft
    }
}

public struct StartTwoStepBody: Codable, Sendable, Hashable {
    public var password: String

    public init(password: String) {
        self.password = password
    }
}

public struct StartTwoStepResponse: Codable, Sendable, Hashable {
    public var secret: String
    public var uri: String

    public init(secret: String, uri: String) {
        self.secret = secret
        self.uri = uri
    }
}

public struct EnableTwoStepBody: Codable, Sendable, Hashable {
    public var code: String

    public init(code: String) {
        self.code = code
    }
}

public struct RecoveryCodes: Codable, Sendable, Hashable {
    /// Each works once in place of a code. Shown only now.
    public var recoveryCodes: [String]

    public init(recoveryCodes: [String]) {
        self.recoveryCodes = recoveryCodes
    }
}

public struct DisableTwoStepBody: Codable, Sendable, Hashable {
    public var password: String
    public var code: String

    public init(password: String, code: String) {
        self.password = password
        self.code = code
    }
}

public struct NewRecoveryCodesBody: Codable, Sendable, Hashable {
    public var password: String

    public init(password: String) {
        self.password = password
    }
}

public struct ResetUserTwoStepParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetUserEmailParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetUserEmailBody: Codable, Sendable, Hashable {
    public var email: String?

    public init(email: String?) {
        self.email = email
    }

    private enum CodingKeys: String, CodingKey { case email }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.email, forKey: .email)
    }
}

public struct RevokeDeviceParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RevokeOtherDevicesResponse: Codable, Sendable, Hashable {
    public var revoked: Int

    public init(revoked: Int) {
        self.revoked = revoked
    }
}

public struct CreateInviteResponse: Codable, Sendable, Hashable {
    public var invite: String
    public var expiresAt: Timestamp

    public init(invite: String, expiresAt: Timestamp) {
        self.invite = invite
        self.expiresAt = expiresAt
    }
}

public struct CreateHouseholdTokenParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct CreateHouseholdTokenBody: Codable, Sendable, Hashable {
    /// Default "Home Assistant"
    public var device: String?

    public init(device: String? = nil) {
        self.device = device
    }
}

public struct CreateHouseholdTokenResponse: Codable, Sendable, Hashable {
    public var token: String

    public init(token: String) {
        self.token = token
    }
}

public struct ListBlockedAddressesResponseItem: Codable, Sendable, Hashable {
    public var address: String
    public var blockedAt: Timestamp
    public var reason: String

    public init(address: String, blockedAt: Timestamp, reason: String) {
        self.address = address
        self.blockedAt = blockedAt
        self.reason = reason
    }
}

public struct BlockAddressBody: Codable, Sendable, Hashable {
    public var address: String
    /// Default: "".
    public var reason: String?

    public init(address: String, reason: String? = nil) {
        self.address = address
        self.reason = reason
    }
}

public struct BlockAddressResponse: Codable, Sendable, Hashable {
    public var address: String
    public var blockedAt: Timestamp
    public var reason: String

    public init(address: String, blockedAt: Timestamp, reason: String) {
        self.address = address
        self.blockedAt = blockedAt
        self.reason = reason
    }
}

public struct ListAllowedAddressesResponseItem: Codable, Sendable, Hashable {
    public var address: String
    public var addedAt: Timestamp
    public var note: String

    public init(address: String, addedAt: Timestamp, note: String) {
        self.address = address
        self.addedAt = addedAt
        self.note = note
    }
}

public struct AllowAddressBody: Codable, Sendable, Hashable {
    public var address: String
    /// Default: "".
    public var note: String?

    public init(address: String, note: String? = nil) {
        self.address = address
        self.note = note
    }
}

public struct AllowAddressResponse: Codable, Sendable, Hashable {
    public var address: String
    public var addedAt: Timestamp
    public var note: String

    public init(address: String, addedAt: Timestamp, note: String) {
        self.address = address
        self.addedAt = addedAt
        self.note = note
    }
}

public struct DisallowAddressParams: Codable, Sendable, Hashable {
    public var address: String

    public init(address: String) {
        self.address = address
    }
}

public struct BlockingSettings: Codable, Sendable, Hashable {
    /// Off: no address is blocked by itself; blocks made by hand still hold
    public var auto: Bool
    /// Failed sign-ins from one address that get it blocked
    public var attempts: Int
    /// Within how long those failures count together
    public var minutes: Int

    public init(auto: Bool, attempts: Int, minutes: Int) {
        self.auto = auto
        self.attempts = attempts
        self.minutes = minutes
    }
}

public struct SetBlockingBody: Codable, Sendable, Hashable {
    /// Off: no address is blocked by itself; blocks made by hand still hold
    public var auto: Bool?
    /// Failed sign-ins from one address that get it blocked
    public var attempts: Int?
    /// Within how long those failures count together
    public var minutes: Int?

    public init(auto: Bool? = nil, attempts: Int? = nil, minutes: Int? = nil) {
        self.auto = auto
        self.attempts = attempts
        self.minutes = minutes
    }
}

public struct UnblockAddressParams: Codable, Sendable, Hashable {
    public var address: String

    public init(address: String) {
        self.address = address
    }
}

public struct ListAuditEventsQuery: Codable, Sendable, Hashable {
    public var before: Int?
    /// Default: 100.
    public var limit: Int?

    public init(before: Int? = nil, limit: Int? = nil) {
        self.before = before
        self.limit = limit
    }
}

public struct ListAuditEventsResponseItem: Codable, Sendable, Hashable {
    public var id: Int
    public var at: Timestamp
    public var event: String
    public var actor: Actor?
    public var target: String?
    public var address: String?
    public var details: [String: JSONValue]

    public init(
        id: Int,
        at: Timestamp,
        event: String,
        actor: Actor?,
        target: String?,
        address: String?,
        details: [String: JSONValue]
    ) {
        self.id = id
        self.at = at
        self.event = event
        self.actor = actor
        self.target = target
        self.address = address
        self.details = details
    }

    public struct Actor: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }
}

public struct CreateUserBody: Codable, Sendable, Hashable {
    public var name: String
    /// Default: "user".
    public var role: Role?

    public init(name: String, role: Role? = nil) {
        self.name = name
        self.role = role
    }
}

public struct TemporaryPassword: Codable, Sendable, Hashable {
    public var user: User
    public var temporaryPassword: String

    public init(user: User, temporaryPassword: String) {
        self.user = user
        self.temporaryPassword = temporaryPassword
    }
}

public struct SetUserRoleParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetUserRoleBody: Codable, Sendable, Hashable {
    public var role: Role

    public init(role: Role) {
        self.role = role
    }
}

public struct RenameUserParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RenameUserBody: Codable, Sendable, Hashable {
    public var name: String

    public init(name: String) {
        self.name = name
    }
}

public struct ResetUserPasswordParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct DeleteUserParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

extension Routes {
    /// Sign in. The token goes in the Authorization header: "Bearer <token>". An account with two-step sign-in answers 401 `code_required` to the right password: ask for the code and send all three again. A wrong code is 401 `code_wrong`.
    ///
    /// `POST /auth/login`, no sign-in
    public static let login = Route<NoValue, NoValue, LoginBody, SignedIn>(
        id: "login", method: .post, path: "/auth/login", access: .`public`)

    /// End this sign-in
    ///
    /// `POST /auth/logout`, signed in
    public static let logout = Route<NoValue, NoValue, NoValue, Ok>(
        id: "logout", method: .post, path: "/auth/logout", access: .user, allowedDuringPasswordChange: true)

    /// The signed-in account
    ///
    /// `GET /auth/me`, signed in
    public static let me = Route<NoValue, NoValue, NoValue, User>(
        id: "getMe", method: .get, path: "/auth/me", access: .user, allowedDuringPasswordChange: true)

    /// Change the account's name: what it signs in with and what others see
    ///
    /// `PUT /auth/name`, signed in
    public static let rename = Route<NoValue, NoValue, RenameMeBody, User>(
        id: "renameMe", method: .put, path: "/auth/name", access: .user)

    /// Set a new password. Ends every other sign-in of the account.
    ///
    /// `POST /auth/password`, signed in
    public static let changePassword = Route<NoValue, NoValue, ChangePasswordBody, Ok>(
        id: "changePassword", method: .post, path: "/auth/password", access: .user, allowedDuringPasswordChange: true)

    /// Make an account with an invitation from an admin, and sign in. One invitation, one account.
    ///
    /// `POST /auth/register`, no sign-in
    public static let register = Route<NoValue, NoValue, RegisterBody, SignedIn>(
        id: "register", method: .post, path: "/auth/register", access: .`public`)

    /// Upload a profile picture. The body is the image itself.
    ///
    /// `PUT /auth/me/avatar`, signed in
    public static let setAvatar = Route<NoValue, NoValue, Data, User>(
        id: "setAvatar", method: .put, path: "/auth/me/avatar", access: .user, changes: "profile", consumes: "image/*")

    /// Remove the profile picture
    ///
    /// `DELETE /auth/me/avatar`, signed in
    public static let removeAvatar = Route<NoValue, NoValue, NoValue, User>(
        id: "removeAvatar", method: .delete, path: "/auth/me/avatar", access: .user, changes: "profile")

    /// The ways to sign in to this server, for the sign-in page
    ///
    /// `GET /auth/methods`, no sign-in
    public static let signInMethods = Route<NoValue, NoValue, NoValue, GetSignInMethodsResponse>(
        id: "getSignInMethods", method: .get, path: "/auth/methods", access: .`public`)

    /// A new device asks to be let in without a password: it shows the six digits and keeps asking `/auth/quick-connect/finish` with the secret (every few seconds, for up to ten minutes) until someone signed in elsewhere approves the digits.
    ///
    /// `POST /auth/quick-connect`, no sign-in
    public static let quickConnect = Route<NoValue, NoValue, StartQuickConnectBody?, StartQuickConnectResponse>(
        id: "startQuickConnect", method: .post, path: "/auth/quick-connect", access: .`public`)

    /// The waiting device asks whether it was approved. `approved: false`: ask again. 404: it took too long, start again.
    ///
    /// `POST /auth/quick-connect/finish`, no sign-in
    public static let finishQuickConnect = Route<NoValue, NoValue, FinishQuickConnectBody, FinishQuickConnectResponse>(
        id: "finishQuickConnect", method: .post, path: "/auth/quick-connect/finish", access: .`public`)

    /// Which device is showing these digits, and where it is calling from: to show before asking "let it in?"
    ///
    /// `GET /auth/quick-connect/:code`, signed in
    public static let lookQuickConnect = Route<LookQuickConnectParams, NoValue, NoValue, QuickConnectDevice>(
        id: "lookQuickConnect", method: .get, path: "/auth/quick-connect/:code", access: .user)

    /// Let the device showing these digits sign in to this account
    ///
    /// `POST /auth/quick-connect/:code/approve`, signed in
    public static let approveQuickConnect = Route<ApproveQuickConnectParams, NoValue, NoValue, QuickConnectDevice>(
        id: "approveQuickConnect", method: .post, path: "/auth/quick-connect/:code/approve", access: .user)

    /// A code that signs another device in to this account: show it here, type it there. Works once, for five minutes.
    ///
    /// `POST /auth/pair`, signed in
    public static let startPairing = Route<NoValue, NoValue, NoValue, StartPairingResponse>(
        id: "startPairing", method: .post, path: "/auth/pair", access: .user)

    /// Sign in with a code another device of the account is showing
    ///
    /// `POST /auth/pair/finish`, no sign-in
    public static let finishPairing = Route<NoValue, NoValue, FinishPairingBody, SignedIn>(
        id: "finishPairing", method: .post, path: "/auth/pair/finish", access: .`public`)

    /// Mail a code to choose a new password with, to the account's address. Always answers ok: whether the account exists or has an address is not told.
    ///
    /// `POST /auth/password/forgot`, no sign-in
    public static let forgotPassword = Route<NoValue, NoValue, ForgotPasswordBody, Ok>(
        id: "forgotPassword", method: .post, path: "/auth/password/forgot", access: .`public`)

    /// Choose a new password with the mailed code. The account is signed out everywhere. A wrong code is 401 `code_wrong`.
    ///
    /// `POST /auth/password/reset`, no sign-in
    public static let resetPassword = Route<NoValue, NoValue, ResetPasswordBody, Ok>(
        id: "resetPassword", method: .post, path: "/auth/password/reset", access: .`public`)

    /// Mail a code to sign in with, to the account's address. Always answers ok.
    ///
    /// `POST /auth/mail-code`, no sign-in
    public static let mailLoginCode = Route<NoValue, NoValue, MailLoginCodeBody, Ok>(
        id: "mailLoginCode", method: .post, path: "/auth/mail-code", access: .`public`)

    /// Sign in with the mailed code in place of the password. An account with two-step sign-in answers 401 `code_required` to the right mailed code: send it again with `twoStep`.
    ///
    /// `POST /auth/mail-code/login`, no sign-in
    public static let mailCodeLogin = Route<NoValue, NoValue, MailCodeLoginBody, SignedIn>(
        id: "mailCodeLogin", method: .post, path: "/auth/mail-code/login", access: .`public`)

    /// Give the account an address, or null to remove it. Takes the password. A code is mailed to the new address, and it counts once `/auth/me/email/confirm` gets that code; until then the old one stays. 409 when the server cannot send mail (no mail plugin is on).
    ///
    /// `PUT /auth/me/email`, signed in
    public static let setEmail = Route<NoValue, NoValue, SetEmailBody, SetEmailResponse>(
        id: "setEmail", method: .put, path: "/auth/me/email", access: .user, changes: "profile")

    /// Confirm the new address with the code mailed to it
    ///
    /// `POST /auth/me/email/confirm`, signed in
    public static let confirmEmail = Route<NoValue, NoValue, ConfirmEmailBody, User>(
        id: "confirmEmail", method: .post, path: "/auth/me/email/confirm", access: .user, changes: "profile")

    /// Begin signing in with a passkey. The answer is what `navigator.credentials.get({ publicKey })` takes (through `PublicKeyCredential.parseRequestOptionsFromJSON`); send its result to `/auth/passkeys/login` within five minutes.
    ///
    /// `POST /auth/passkeys/options`, no sign-in
    public static let passkeyLoginOptions = Route<NoValue, NoValue, NoValue, PasskeyLoginOptionsResponse>(
        id: "passkeyLoginOptions", method: .post, path: "/auth/passkeys/options", access: .`public`)

    /// Sign in with a passkey: the credential as its `toJSON()` gives it. No password, no two-step code.
    ///
    /// `POST /auth/passkeys/login`, no sign-in
    public static let passkeyLogin = Route<NoValue, NoValue, PasskeyLoginBody, SignedIn>(
        id: "passkeyLogin", method: .post, path: "/auth/passkeys/login", access: .`public`)

    /// The account's passkeys
    ///
    /// `GET /auth/passkeys`, signed in
    public static let passkeys = Route<NoValue, NoValue, NoValue, [Passkey]>(
        id: "listPasskeys", method: .get, path: "/auth/passkeys", access: .user)

    /// Begin adding a passkey to the account; takes the password. The answer is what `navigator.credentials.create({ publicKey })` takes (through `PublicKeyCredential.parseCreationOptionsFromJSON`); send its result to `/auth/passkeys/register` within five minutes.
    ///
    /// `POST /auth/passkeys/register/options`, signed in
    public static let passkeyRegisterOptions = Route<NoValue, NoValue, PasskeyRegisterOptionsBody, PasskeyRegisterOptionsResponse>(
        id: "passkeyRegisterOptions", method: .post, path: "/auth/passkeys/register/options", access: .user)

    /// Add the passkey that was just made: the credential as its `toJSON()` gives it, and a name to know it by
    ///
    /// `POST /auth/passkeys/register`, signed in
    public static let passkeyRegister = Route<NoValue, NoValue, PasskeyRegisterBody, Passkey>(
        id: "passkeyRegister", method: .post, path: "/auth/passkeys/register", access: .user, changes: "profile")

    /// Rename a passkey
    ///
    /// `PUT /auth/passkeys/:id`, signed in
    public static let renamePasskey = Route<RenamePasskeyParams, NoValue, RenamePasskeyBody, Passkey>(
        id: "renamePasskey", method: .put, path: "/auth/passkeys/:id", access: .user, changes: "profile")

    /// Remove a passkey. It no longer signs in.
    ///
    /// `DELETE /auth/passkeys/:id`, signed in
    public static let removePasskey = Route<RemovePasskeyParams, NoValue, NoValue, Ok>(
        id: "removePasskey", method: .delete, path: "/auth/passkeys/:id", access: .user, changes: "profile")

    /// Remove all of an account's passkeys, for a lost or stolen device
    ///
    /// `DELETE /users/:id/passkeys`, admins only
    public static let removeUserPasskeys = Route<RemoveUserPasskeysParams, NoValue, NoValue, RemoveUserPasskeysResponse>(
        id: "removeUserPasskeys", method: .delete, path: "/users/:id/passkeys", access: .admin)

    /// Whether signing in to this account takes a code as well, and how many recovery codes are left
    ///
    /// `GET /auth/two-step`, signed in
    public static let twoStep = Route<NoValue, NoValue, NoValue, GetTwoStepResponse>(
        id: "getTwoStep", method: .get, path: "/auth/two-step", access: .user)

    /// Begin turning two-step sign-in on: a secret for an authenticator app, as text and as the address a QR code holds. Nothing changes until `/auth/two-step/enable` gets a code made from it.
    ///
    /// `POST /auth/two-step/setup`, signed in
    public static let startTwoStep = Route<NoValue, NoValue, StartTwoStepBody, StartTwoStepResponse>(
        id: "startTwoStep", method: .post, path: "/auth/two-step/setup", access: .user)

    /// Turn two-step sign-in on, with a code from the app that was just set up. Answers the recovery codes.
    ///
    /// `POST /auth/two-step/enable`, signed in
    public static let enableTwoStep = Route<NoValue, NoValue, EnableTwoStepBody, RecoveryCodes>(
        id: "enableTwoStep", method: .post, path: "/auth/two-step/enable", access: .user, changes: "profile")

    /// Turn two-step sign-in off. Takes the password and a code (or a recovery code).
    ///
    /// `POST /auth/two-step/disable`, signed in
    public static let disableTwoStep = Route<NoValue, NoValue, DisableTwoStepBody, Ok>(
        id: "disableTwoStep", method: .post, path: "/auth/two-step/disable", access: .user, changes: "profile")

    /// New recovery codes. The old ones stop working.
    ///
    /// `POST /auth/two-step/recovery-codes`, signed in
    public static let newRecoveryCodes = Route<NoValue, NoValue, NewRecoveryCodesBody, RecoveryCodes>(
        id: "newRecoveryCodes", method: .post, path: "/auth/two-step/recovery-codes", access: .user)

    /// Turn two-step sign-in off for someone who lost their phone and their recovery codes. They are signed out everywhere.
    ///
    /// `DELETE /users/:id/two-step`, admins only
    public static let resetUserTwoStep = Route<ResetUserTwoStepParams, NoValue, NoValue, User>(
        id: "resetUserTwoStep", method: .delete, path: "/users/:id/two-step", access: .admin)

    /// Set an account's address without the confirming mail, or null for none
    ///
    /// `PUT /users/:id/email`, admins only
    public static let setUserEmail = Route<SetUserEmailParams, NoValue, SetUserEmailBody, AdminUser>(
        id: "setUserEmail", method: .put, path: "/users/:id/email", access: .admin)

    /// Where this account is signed in
    ///
    /// `GET /auth/devices`, signed in
    public static let devices = Route<NoValue, NoValue, NoValue, [Device]>(
        id: "listDevices", method: .get, path: "/auth/devices", access: .user)

    /// Sign one device out
    ///
    /// `DELETE /auth/devices/:id`, signed in
    public static let revokeDevice = Route<RevokeDeviceParams, NoValue, NoValue, Ok>(
        id: "revokeDevice", method: .delete, path: "/auth/devices/:id", access: .user)

    /// Sign out everywhere except here
    ///
    /// `POST /auth/devices/revoke-others`, signed in
    public static let revokeOtherDevices = Route<NoValue, NoValue, NoValue, RevokeOtherDevicesResponse>(
        id: "revokeOtherDevices", method: .post, path: "/auth/devices/revoke-others", access: .user)

    /// An invitation code, good for one new account within a week
    ///
    /// `POST /invites`, admins only
    public static let createInvite = Route<NoValue, NoValue, NoValue, CreateInviteResponse>(
        id: "createInvite", method: .post, path: "/invites", access: .admin)

    /// A sign-in to someone's account for a home controller (Home Assistant, say), so it can follow and steer their playback. It shows in their device list as "<device> (household)" and they can remove it. Asking again for the same device replaces it.
    ///
    /// `POST /users/:id/household-token`, admins only
    public static let householdToken = Route<CreateHouseholdTokenParams, NoValue, CreateHouseholdTokenBody?, CreateHouseholdTokenResponse>(
        id: "createHouseholdToken", method: .post, path: "/users/:id/household-token", access: .admin)

    /// Addresses that are answered nothing after too many failed sign-ins, newest first
    ///
    /// `GET /admin/blocked`, admins only
    public static let blockedAddresses = Route<NoValue, NoValue, NoValue, [ListBlockedAddressesResponseItem]>(
        id: "listBlockedAddresses", method: .get, path: "/admin/blocked", access: .admin)

    /// Block an address by hand. Refused for the address the request comes from.
    ///
    /// `POST /admin/blocked`, admins only
    public static let blockAddress = Route<NoValue, NoValue, BlockAddressBody, BlockAddressResponse>(
        id: "blockAddress", method: .post, path: "/admin/blocked", access: .admin)

    /// Addresses that are never blocked, newest first
    ///
    /// `GET /admin/allowed`, admins only
    public static let allowedAddresses = Route<NoValue, NoValue, NoValue, [ListAllowedAddressesResponseItem]>(
        id: "listAllowedAddresses", method: .get, path: "/admin/allowed", access: .admin)

    /// Name an address that is never blocked. A block on it is lifted.
    ///
    /// `POST /admin/allowed`, admins only
    public static let allowAddress = Route<NoValue, NoValue, AllowAddressBody, AllowAddressResponse>(
        id: "allowAddress", method: .post, path: "/admin/allowed", access: .admin)

    /// Take an address off the never-blocked list
    ///
    /// `DELETE /admin/allowed/:address`, admins only
    public static let disallowAddress = Route<DisallowAddressParams, NoValue, NoValue, Ok>(
        id: "disallowAddress", method: .delete, path: "/admin/allowed/:address", access: .admin)

    /// Whether addresses are blocked by themselves after failed sign-ins, and after how many within how long
    ///
    /// `GET /admin/blocking`, admins only
    public static let blocking = Route<NoValue, NoValue, NoValue, BlockingSettings>(
        id: "getBlocking", method: .get, path: "/admin/blocking", access: .admin)

    /// Change the automatic blocking
    ///
    /// `PUT /admin/blocking`, admins only
    public static let setBlocking = Route<NoValue, NoValue, SetBlockingBody, BlockingSettings>(
        id: "setBlocking", method: .put, path: "/admin/blocking", access: .admin)

    /// Lift the block on an address
    ///
    /// `DELETE /admin/blocked/:address`, admins only
    public static let unblockAddress = Route<UnblockAddressParams, NoValue, NoValue, Ok>(
        id: "unblockAddress", method: .delete, path: "/admin/blocked/:address", access: .admin)

    /// Changes to accounts and sign-ins, newest first. For the next page pass the last `id` as `before`.
    ///
    /// `GET /audit`, admins only
    public static let audit = Route<NoValue, ListAuditEventsQuery, NoValue, [ListAuditEventsResponseItem]>(
        id: "listAuditEvents", method: .get, path: "/audit", access: .admin)

    /// Every account
    ///
    /// `GET /users`, admins only
    public static let listUsers = Route<NoValue, NoValue, NoValue, [AdminUser]>(
        id: "listUsers", method: .get, path: "/users", access: .admin)

    /// Add an account. It gets a temporary password.
    ///
    /// `POST /users`, admins only
    public static let createUser = Route<NoValue, NoValue, CreateUserBody, TemporaryPassword>(
        id: "createUser", method: .post, path: "/users", access: .admin)

    /// Make an account an admin or a normal user
    ///
    /// `PUT /users/:id/role`, admins only
    public static let setUserRole = Route<SetUserRoleParams, NoValue, SetUserRoleBody, User>(
        id: "setUserRole", method: .put, path: "/users/:id/role", access: .admin)

    /// Change an account's name
    ///
    /// `PUT /users/:id/name`, admins only
    public static let renameUser = Route<RenameUserParams, NoValue, RenameUserBody, User>(
        id: "renameUser", method: .put, path: "/users/:id/name", access: .admin)

    /// Give an account a new temporary password and sign it out everywhere
    ///
    /// `POST /users/:id/reset-password`, admins only
    public static let resetUserPassword = Route<ResetUserPasswordParams, NoValue, NoValue, TemporaryPassword>(
        id: "resetUserPassword", method: .post, path: "/users/:id/reset-password", access: .admin)

    /// Remove an account and everything that belongs to it
    ///
    /// `DELETE /users/:id`, admins only
    public static let deleteUser = Route<DeleteUserParams, NoValue, NoValue, Ok>(
        id: "deleteUser", method: .delete, path: "/users/:id", access: .admin)
}

// MARK: - common.ts

public struct ApiError: Codable, Sendable, Hashable {
    public var error: String
    public var message: String

    public init(error: String, message: String) {
        self.error = error
        self.message = message
    }
}

public struct Ok: Codable, Sendable, Hashable {
    /// Always true.
    public var ok: Bool

    public init(ok: Bool = true) {
        self.ok = ok
    }
}

// MARK: - history.ts

public struct UnmatchedSong: Codable, Sendable, Hashable {
    /// What the listens are matched by; give it back to match them
    public var key: String
    public var title: String
    public var artist: String
    public var album: String?
    public var listens: Int
    public var lastAt: Timestamp

    public init(key: String, title: String, artist: String, album: String?, listens: Int, lastAt: Timestamp) {
        self.key = key
        self.title = title
        self.artist = artist
        self.album = album
        self.listens = listens
        self.lastAt = lastAt
    }
}

public struct ImportHistoryResponse: Codable, Sendable, Hashable {
    public var records: Int
    /// New listens, matched or not
    public var imported: Int
    /// Of those, for songs not in the library
    public var unmatched: Int
    public var duplicates: Int
    public var invalid: Int

    public init(records: Int, imported: Int, unmatched: Int, duplicates: Int, invalid: Int) {
        self.records = records
        self.imported = imported
        self.unmatched = unmatched
        self.duplicates = duplicates
        self.invalid = invalid
    }
}

public struct ExportHistoryQuery: Codable, Sendable, Hashable {
    /// listenbrainz: one listen per line (.jsonl). listenbrainz-zip: as ListenBrainz exports, listens/YYYY/MM.jsonl. koito: Koito's JSON.
    /// Default: "listenbrainz".
    public var format: Format?

    public init(format: Format? = nil) {
        self.format = format
    }

    public enum Format: OpenStringEnum {
        case listenbrainz
        case listenbrainzZip
        case koito
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Format] = [.listenbrainz, .listenbrainzZip, .koito]

        public init(rawValue: String) {
            switch rawValue {
            case "listenbrainz": self = .listenbrainz
            case "listenbrainz-zip": self = .listenbrainzZip
            case "koito": self = .koito
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .listenbrainz: "listenbrainz"
            case .listenbrainzZip: "listenbrainz-zip"
            case .koito: "koito"
            case .unknown(let value): value
            }
        }
    }
}

public struct ListUnmatchedListensQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 100.
    public var limit: Int?

    public init(offset: Int? = nil, limit: Int? = nil) {
        self.offset = offset
        self.limit = limit
    }
}

public struct ListUnmatchedListensResponse: Codable, Sendable, Hashable {
    public var items: [UnmatchedSong]
    public var total: Int
    public var listens: Int

    public init(items: [UnmatchedSong], total: Int, listens: Int) {
        self.items = items
        self.total = total
        self.listens = listens
    }
}

public struct MatchUnmatchedListensBody: Codable, Sendable, Hashable {
    public var key: String
    public var trackId: String

    public init(key: String, trackId: String) {
        self.key = key
        self.trackId = trackId
    }
}

public struct MatchUnmatchedListensResponse: Codable, Sendable, Hashable {
    public var matched: Int

    public init(matched: Int) {
        self.matched = matched
    }
}

public struct MatchUnmatchedCollectionBody: Codable, Sendable, Hashable {
    public var kind: Kind
    public var targetId: String
    /// The album or artist as the history names it
    public var sourceName: String
    /// For an album: its artist in the history, to tell two albums of one name apart
    public var sourceArtist: String?

    public init(kind: Kind, targetId: String, sourceName: String, sourceArtist: String? = nil) {
        self.kind = kind
        self.targetId = targetId
        self.sourceName = sourceName
        self.sourceArtist = sourceArtist
    }

    public enum Kind: OpenStringEnum {
        case album
        case artist
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.album, .artist]

        public init(rawValue: String) {
            switch rawValue {
            case "album": self = .album
            case "artist": self = .artist
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .album: "album"
            case .artist: "artist"
            case .unknown(let value): value
            }
        }
    }
}

public struct MatchUnmatchedCollectionResponse: Codable, Sendable, Hashable {
    public var matched: Int
    public var remaining: Int

    public init(matched: Int, remaining: Int) {
        self.matched = matched
        self.remaining = remaining
    }
}

public struct ResetHistoryResponse: Codable, Sendable, Hashable {
    public var plays: Int
    public var unmatched: Int

    public init(plays: Int, unmatched: Int) {
        self.plays = plays
        self.unmatched = unmatched
    }
}

extension Routes {
    /// Bring in a listening history: a ListenBrainz export (the zip, or a .jsonl file of listens) or a Koito export (JSON). Send the file itself, with content type application/zip, application/x-ndjson, application/vnd.koito+json or application/octet-stream; what it is, is read from the file. Up to 1 GB. Listens of songs that are not in the library are kept aside and become plays when the song arrives. Importing the same file twice adds nothing.
    ///
    /// `POST /history/import`, signed in
    public static let importHistory = Route<NoValue, NoValue, Data, ImportHistoryResponse>(
        id: "importHistory", method: .post, path: "/history/import", access: .user, changes: "history", consumes: "file")

    /// The whole listening history as a file, unmatched listens included
    ///
    /// `GET /history/export`, signed in
    public static let exportHistory = Route<NoValue, ExportHistoryQuery, NoValue, Data>(
        id: "exportHistory", method: .get, path: "/history/export", access: .user, ticket: true, produces: "application/octet-stream")

    /// Songs in the imported history that are not in the library, most listened first
    ///
    /// `GET /history/unmatched`, signed in
    public static let unmatched = Route<NoValue, ListUnmatchedListensQuery, NoValue, ListUnmatchedListensResponse>(
        id: "listUnmatchedListens", method: .get, path: "/history/unmatched", access: .user)

    /// Say which song in the library an unmatched song is: its listens become plays of it
    ///
    /// `POST /history/unmatched/match`, signed in
    public static let matchUnmatched = Route<NoValue, NoValue, MatchUnmatchedListensBody, MatchUnmatchedListensResponse>(
        id: "matchUnmatchedListens", method: .post, path: "/history/unmatched/match", access: .user, changes: "history")

    /// Say which album or artist in the library an unmatched album or artist is. Its listens become plays where a title fits exactly one song there; the rest stay for matching one by one.
    ///
    /// `POST /history/unmatched/match-collection`, signed in
    public static let matchUnmatchedCollection = Route<NoValue, NoValue, MatchUnmatchedCollectionBody, MatchUnmatchedCollectionResponse>(
        id: "matchUnmatchedCollection", method: .post, path: "/history/unmatched/match-collection", access: .user, changes: "history")

    /// Delete the whole listening history of the account. Cannot be undone.
    ///
    /// `DELETE /history`, signed in
    public static let resetHistory = Route<NoValue, NoValue, NoValue, ResetHistoryResponse>(
        id: "resetHistory", method: .delete, path: "/history", access: .user, changes: "history")
}

// MARK: - library.ts

public struct Album: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var artist: ArtistRef
    public var year: Int?
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    public var trackCount: Int
    public var durationMs: Int
    public var addedAt: Timestamp
    public var genres: [String]
    /// In disc and track order
    public var tracks: [Track]

    public init(
        id: String,
        title: String,
        artist: ArtistRef,
        year: Int?,
        art: String?,
        trackCount: Int,
        durationMs: Int,
        addedAt: Timestamp,
        genres: [String],
        tracks: [Track]
    ) {
        self.id = id
        self.title = title
        self.artist = artist
        self.year = year
        self.art = art
        self.trackCount = trackCount
        self.durationMs = durationMs
        self.addedAt = addedAt
        self.genres = genres
        self.tracks = tracks
    }
}

public struct ArtistRef: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct Track: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    /// Everyone credited, in order
    public var artists: [ArtistRef]
    public var album: AlbumRef
    public var albumArtist: ArtistRef
    public var trackNo: Int?
    public var discNo: Int?
    public var year: Int?
    public var durationMs: Int
    public var genres: [String]
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    public var format: AudioFormat
    public var addedAt: Timestamp
    /// Volume normalisation in dB, for players that scale the audio themselves. Null: not measured yet.
    public var gain: Gain

    public init(
        id: String,
        title: String,
        artists: [ArtistRef],
        album: AlbumRef,
        albumArtist: ArtistRef,
        trackNo: Int?,
        discNo: Int?,
        year: Int?,
        durationMs: Int,
        genres: [String],
        art: String?,
        format: AudioFormat,
        addedAt: Timestamp,
        gain: Gain
    ) {
        self.id = id
        self.title = title
        self.artists = artists
        self.album = album
        self.albumArtist = albumArtist
        self.trackNo = trackNo
        self.discNo = discNo
        self.year = year
        self.durationMs = durationMs
        self.genres = genres
        self.art = art
        self.format = format
        self.addedAt = addedAt
        self.gain = gain
    }

    /// Volume normalisation in dB, for players that scale the audio themselves. Null: not measured yet.
    public struct Gain: Codable, Sendable, Hashable {
        /// Levels this song against every other song
        public var track: Double?
        /// Levels its album as a whole, keeping the balance between its songs
        public var album: Double?

        public init(track: Double?, album: Double?) {
            self.track = track
            self.album = album
        }
    }
}

public struct AlbumRef: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

public struct AudioFormat: Codable, Sendable, Hashable {
    public var codec: String?
    /// Bits per second
    public var bitrate: Int?
    public var sampleRate: Int?
    public var bitDepth: Int?
    public var channels: Int?

    public init(codec: String?, bitrate: Int?, sampleRate: Int?, bitDepth: Int?, channels: Int?) {
        self.codec = codec
        self.bitrate = bitrate
        self.sampleRate = sampleRate
        self.bitDepth = bitDepth
        self.channels = channels
    }
}

public struct AlbumSummary: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var title: String
    public var artist: ArtistRef
    public var year: Int?
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    public var trackCount: Int
    public var durationMs: Int
    public var addedAt: Timestamp

    public init(
        id: String,
        title: String,
        artist: ArtistRef,
        year: Int?,
        art: String?,
        trackCount: Int,
        durationMs: Int,
        addedAt: Timestamp
    ) {
        self.id = id
        self.title = title
        self.artist = artist
        self.year = year
        self.art = art
        self.trackCount = trackCount
        self.durationMs = durationMs
        self.addedAt = addedAt
    }
}

public struct Artist: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    public var albumCount: Int
    public var trackCount: Int
    /// A wide picture for the top of the page: an id for GET /art/{id}, or null
    public var backdrop: String?
    /// Their own albums, newest first
    public var albums: [AlbumSummary]
    /// Other artists' albums they are credited on
    public var appearsOn: [AlbumSummary]

    public init(
        id: String,
        name: String,
        art: String?,
        albumCount: Int,
        trackCount: Int,
        backdrop: String?,
        albums: [AlbumSummary],
        appearsOn: [AlbumSummary]
    ) {
        self.id = id
        self.name = name
        self.art = art
        self.albumCount = albumCount
        self.trackCount = trackCount
        self.backdrop = backdrop
        self.albums = albums
        self.appearsOn = appearsOn
    }
}

public struct ArtistSummary: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    public var albumCount: Int
    public var trackCount: Int

    public init(id: String, name: String, art: String?, albumCount: Int, trackCount: Int) {
        self.id = id
        self.name = name
        self.art = art
        self.albumCount = albumCount
        self.trackCount = trackCount
    }
}

public struct ScanResult: Codable, Sendable, Hashable {
    public var startedAt: Timestamp
    public var finishedAt: Timestamp?
    public var files: Int
    public var added: Int
    public var changed: Int
    public var moved: Int
    public var removed: Int
    /// Why the scan failed, or why missing files were not marked
    public var note: String?

    public init(
        startedAt: Timestamp,
        finishedAt: Timestamp?,
        files: Int,
        added: Int,
        changed: Int,
        moved: Int,
        removed: Int,
        note: String?
    ) {
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.files = files
        self.added = added
        self.changed = changed
        self.moved = moved
        self.removed = removed
        self.note = note
    }
}

public struct ScanStatus: Codable, Sendable, Hashable {
    public var running: Bool
    /// Files looked at so far by the running scan
    public var filesSeen: Int
    /// The most recent scan, finished or not
    public var last: ScanResult?

    public init(running: Bool, filesSeen: Int, last: ScanResult?) {
        self.running = running
        self.filesSeen = filesSeen
        self.last = last
    }
}

public struct GetLibraryResponse: Codable, Sendable, Hashable {
    public var version: String
    public var artists: Int
    public var albums: Int
    public var tracks: Int
    public var durationMs: Int

    public init(version: String, artists: Int, albums: Int, tracks: Int, durationMs: Int) {
        self.version = version
        self.artists = artists
        self.albums = albums
        self.tracks = tracks
        self.durationMs = durationMs
    }
}

public struct ListArtistsQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 100.
    public var limit: Int?

    public init(offset: Int? = nil, limit: Int? = nil) {
        self.offset = offset
        self.limit = limit
    }
}

public struct ListArtistsResponse: Codable, Sendable, Hashable {
    public var items: [ArtistSummary]
    public var total: Int

    public init(items: [ArtistSummary], total: Int) {
        self.items = items
        self.total = total
    }
}

public struct GetArtistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ListArtistTracksParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ListArtistTracksQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 100.
    public var limit: Int?

    public init(offset: Int? = nil, limit: Int? = nil) {
        self.offset = offset
        self.limit = limit
    }
}

public struct ListArtistTracksResponse: Codable, Sendable, Hashable {
    public var items: [Track]
    public var total: Int

    public init(items: [Track], total: Int) {
        self.items = items
        self.total = total
    }
}

public struct ListAlbumsQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 100.
    public var limit: Int?
    /// Default: "title".
    public var sort: Sort?

    public init(offset: Int? = nil, limit: Int? = nil, sort: Sort? = nil) {
        self.offset = offset
        self.limit = limit
        self.sort = sort
    }

    public enum Sort: OpenStringEnum {
        case title
        case artist
        case year
        case added
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Sort] = [.title, .artist, .year, .added]

        public init(rawValue: String) {
            switch rawValue {
            case "title": self = .title
            case "artist": self = .artist
            case "year": self = .year
            case "added": self = .added
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .title: "title"
            case .artist: "artist"
            case .year: "year"
            case .added: "added"
            case .unknown(let value): value
            }
        }
    }
}

public struct ListAlbumsResponse: Codable, Sendable, Hashable {
    public var items: [AlbumSummary]
    public var total: Int

    public init(items: [AlbumSummary], total: Int) {
        self.items = items
        self.total = total
    }
}

public struct GetAlbumParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetTracksQuery: Codable, Sendable, Hashable {
    /// Comma-separated track ids
    public var ids: String

    public init(ids: String) {
        self.ids = ids
    }
}

public struct GetTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SearchQuery: Codable, Sendable, Hashable {
    public var q: String
    /// Per kind
    /// Default: 20.
    public var limit: Int?

    public init(q: String, limit: Int? = nil) {
        self.q = q
        self.limit = limit
    }
}

public struct SearchResponse: Codable, Sendable, Hashable {
    public var tracks: [Track]
    public var albums: [AlbumSummary]
    public var artists: [ArtistSummary]

    public init(tracks: [Track], albums: [AlbumSummary], artists: [ArtistSummary]) {
        self.tracks = tracks
        self.albums = albums
        self.artists = artists
    }
}

public struct GetArtParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetArtQuery: Codable, Sendable, Hashable {
    public var size: Int?

    public init(size: Int? = nil) {
        self.size = size
    }
}

public struct StartScanBody: Codable, Sendable, Hashable {
    /// Folders inside the music folder
    public var only: [String]?

    public init(only: [String]? = nil) {
        self.only = only
    }
}

extension Routes {
    /// How big the library is, and a version that changes whenever it does
    ///
    /// `GET /library`, signed in
    public static let library = Route<NoValue, NoValue, NoValue, GetLibraryResponse>(
        id: "getLibrary", method: .get, path: "/library", access: .user)

    /// Artists, A to Z
    ///
    /// `GET /artists`, signed in
    public static let artists = Route<NoValue, ListArtistsQuery, NoValue, ListArtistsResponse>(
        id: "listArtists", method: .get, path: "/artists", access: .user)

    /// One artist with their albums
    ///
    /// `GET /artists/:id`, signed in
    public static let artist = Route<GetArtistParams, NoValue, NoValue, Artist>(
        id: "getArtist", method: .get, path: "/artists/:id", access: .user)

    /// Every track an artist is credited on
    ///
    /// `GET /artists/:id/tracks`, signed in
    public static let artistTracks = Route<ListArtistTracksParams, ListArtistTracksQuery, NoValue, ListArtistTracksResponse>(
        id: "listArtistTracks", method: .get, path: "/artists/:id/tracks", access: .user)

    /// Albums
    ///
    /// `GET /albums`, signed in
    public static let albums = Route<NoValue, ListAlbumsQuery, NoValue, ListAlbumsResponse>(
        id: "listAlbums", method: .get, path: "/albums", access: .user)

    /// One album with its tracks
    ///
    /// `GET /albums/:id`, signed in
    public static let album = Route<GetAlbumParams, NoValue, NoValue, Album>(
        id: "getAlbum", method: .get, path: "/albums/:id", access: .user)

    /// Several tracks by id, in the order asked. Unknown ids are left out.
    ///
    /// `GET /tracks`, signed in
    public static let tracks = Route<NoValue, GetTracksQuery, NoValue, [Track]>(
        id: "getTracks", method: .get, path: "/tracks", access: .user)

    /// One track
    ///
    /// `GET /tracks/:id`, signed in
    public static let track = Route<GetTrackParams, NoValue, NoValue, Track>(
        id: "getTrack", method: .get, path: "/tracks/:id", access: .user)

    /// Find tracks, albums and artists by words in their names
    ///
    /// `GET /search`, signed in
    public static let search = Route<NoValue, SearchQuery, NoValue, SearchResponse>(
        id: "search", method: .get, path: "/search", access: .user)

    /// A picture: as stored, or with ?size= as a square JPEG of at least that many pixels (64, 160, 320, 640 or 1280)
    ///
    /// `GET /art/:id`, no sign-in
    public static let art = Route<GetArtParams, GetArtQuery, NoValue, Data>(
        id: "getArt", method: .get, path: "/art/:id", access: .`public`, produces: "image/*")

    /// Scan the music folder now. Answers at once; the scan carries on.
    ///
    /// `POST /admin/scan`, admins only
    public static let startScan = Route<NoValue, NoValue, StartScanBody?, ScanStatus>(
        id: "startScan", method: .post, path: "/admin/scan", access: .admin)

    /// Is a scan running, and how the last one went
    ///
    /// `GET /admin/scan`, admins only
    public static let scanStatus = Route<NoValue, NoValue, NoValue, ScanStatus>(
        id: "getScanStatus", method: .get, path: "/admin/scan", access: .admin)
}

// MARK: - listening.ts

public enum HomeShortcut: Codable, Sendable, Hashable {
    case album(AlbumSummary)
    case playlist(PlaylistSummary)
    case artist(ArtistSummary)
    /// A kind this version of the app does not know: the value of `kind` as the server sent it.
    case unknown(String)

    private enum CodingKeys: String, CodingKey { case kind, album, playlist, artist }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let tag = try c.decode(String.self, forKey: .kind)
        switch tag {
        case "album": self = .album(try c.decode(AlbumSummary.self, forKey: .album))
        case "playlist": self = .playlist(try c.decode(PlaylistSummary.self, forKey: .playlist))
        case "artist": self = .artist(try c.decode(ArtistSummary.self, forKey: .artist))
        default: self = .unknown(tag)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .album(let value):
            try c.encode("album", forKey: .kind)
            try c.encode(value, forKey: .album)
        case .playlist(let value):
            try c.encode("playlist", forKey: .kind)
            try c.encode(value, forKey: .playlist)
        case .artist(let value):
            try c.encode("artist", forKey: .kind)
            try c.encode(value, forKey: .artist)
        case .unknown(let tag): try c.encode(tag, forKey: .kind)
        }
    }
}

public struct ListeningStats: Codable, Sendable, Hashable {
    public var streams: Int
    public var minutes: Int
    public var daysStreamed: Int
    public var uniqueTracks: Int
    public var uniqueArtists: Int
    public var uniqueAlbums: Int
    /// Every play the account has, whatever the range
    public var total: Int
    /// The same numbers for the range before this one. Null for "all".
    public var previous: Previous?
    public var topTracks: [TopTrack]
    public var topArtists: [TopArtist]
    public var topAlbums: [TopAlbum]
    public var topGenres: [TopGenre]
    public var perDay: [PerDayItem]
    /// Plays in each hour of the day
    public var byHour: [Int]
    public var byHourSeconds: [Int]

    public init(
        streams: Int,
        minutes: Int,
        daysStreamed: Int,
        uniqueTracks: Int,
        uniqueArtists: Int,
        uniqueAlbums: Int,
        total: Int,
        previous: Previous?,
        topTracks: [TopTrack],
        topArtists: [TopArtist],
        topAlbums: [TopAlbum],
        topGenres: [TopGenre],
        perDay: [PerDayItem],
        byHour: [Int],
        byHourSeconds: [Int]
    ) {
        self.streams = streams
        self.minutes = minutes
        self.daysStreamed = daysStreamed
        self.uniqueTracks = uniqueTracks
        self.uniqueArtists = uniqueArtists
        self.uniqueAlbums = uniqueAlbums
        self.total = total
        self.previous = previous
        self.topTracks = topTracks
        self.topArtists = topArtists
        self.topAlbums = topAlbums
        self.topGenres = topGenres
        self.perDay = perDay
        self.byHour = byHour
        self.byHourSeconds = byHourSeconds
    }

    public struct Previous: Codable, Sendable, Hashable {
        public var streams: Int
        public var minutes: Int
        public var daysStreamed: Int
        public var uniqueTracks: Int
        public var uniqueArtists: Int
        public var uniqueAlbums: Int

        public init(
            streams: Int,
            minutes: Int,
            daysStreamed: Int,
            uniqueTracks: Int,
            uniqueArtists: Int,
            uniqueAlbums: Int
        ) {
            self.streams = streams
            self.minutes = minutes
            self.daysStreamed = daysStreamed
            self.uniqueTracks = uniqueTracks
            self.uniqueArtists = uniqueArtists
            self.uniqueAlbums = uniqueAlbums
        }
    }

    public struct TopTrack: Codable, Sendable, Hashable {
        public var count: Int
        public var seconds: Int
        public var track: Track

        public init(count: Int, seconds: Int, track: Track) {
            self.count = count
            self.seconds = seconds
            self.track = track
        }
    }

    public struct TopArtist: Codable, Sendable, Hashable {
        public var count: Int
        public var seconds: Int
        public var artist: ArtistSummary

        public init(count: Int, seconds: Int, artist: ArtistSummary) {
            self.count = count
            self.seconds = seconds
            self.artist = artist
        }
    }

    public struct TopAlbum: Codable, Sendable, Hashable {
        public var count: Int
        public var seconds: Int
        public var album: AlbumSummary

        public init(count: Int, seconds: Int, album: AlbumSummary) {
            self.count = count
            self.seconds = seconds
            self.album = album
        }
    }

    public struct TopGenre: Codable, Sendable, Hashable {
        public var name: String
        public var count: Int

        public init(name: String, count: Int) {
            self.name = name
            self.count = count
        }
    }

    public struct PerDayItem: Codable, Sendable, Hashable {
        /// YYYY-MM-DD
        public var day: String
        public var count: Int
        public var minutes: Int

        public init(day: String, count: Int, minutes: Int) {
            self.day = day
            self.count = count
            self.minutes = minutes
        }
    }
}

public struct PlayReport: Codable, Sendable, Hashable {
    public var trackId: String
    /// An id the device makes up for this play. A report sent again with the same id is counted once.
    public var id: String?
    /// How long they actually listened
    public var listenedMs: Int?
    /// When, for plays made offline and sent later
    public var at: Timestamp?
    public var client: String?
    /// What the listener started playing. Counts for Home only if the song really belongs to it.
    public var from: From?
    /// The listener chose this one song by itself (from search, say): that counts as its album
    /// Default: false.
    public var picked: Bool?

    public init(
        trackId: String,
        id: String? = nil,
        listenedMs: Int? = nil,
        at: Timestamp? = nil,
        client: String? = nil,
        from: From? = nil,
        picked: Bool? = nil
    ) {
        self.trackId = trackId
        self.id = id
        self.listenedMs = listenedMs
        self.at = at
        self.client = client
        self.from = from
        self.picked = picked
    }

    private enum CodingKeys: String, CodingKey { case trackId, id, listenedMs, at, client, from, picked }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.trackId, forKey: .trackId)
        try c.encodeIfPresent(self.id, forKey: .id)
        try c.encodeIfPresent(self.listenedMs, forKey: .listenedMs)
        try c.encodeIfPresent(self.at?.rounded(), forKey: .at)
        try c.encodeIfPresent(self.client, forKey: .client)
        try c.encodeIfPresent(self.from, forKey: .from)
        try c.encodeIfPresent(self.picked, forKey: .picked)
    }

    public struct From: Codable, Sendable, Hashable, Identifiable {
        public var kind: Kind
        public var id: String

        public init(kind: Kind, id: String) {
            self.kind = kind
            self.id = id
        }

        public enum Kind: OpenStringEnum {
            case album
            case playlist
            case artist
            /// A value this version of the app does not know, as the server sent it.
            case unknown(String)

            public static let allCases: [Kind] = [.album, .playlist, .artist]

            public init(rawValue: String) {
                switch rawValue {
                case "album": self = .album
                case "playlist": self = .playlist
                case "artist": self = .artist
                default: self = .unknown(rawValue)
                }
            }

            public var rawValue: String {
                switch self {
                case .album: "album"
                case .playlist: "playlist"
                case .artist: "artist"
                case .unknown(let value): value
                }
            }
        }
    }
}

public struct RecordPlayResponse: Codable, Sendable, Hashable {
    /// False when it was already known
    public var recorded: Bool

    public init(recorded: Bool) {
        self.recorded = recorded
    }
}

public struct GetHomeResponse: Codable, Sendable, Hashable {
    /// The albums, playlists and artists last picked and played from, newest first
    public var recents: [HomeShortcut]
    /// Most played in the last four weeks
    public var topTracks: [TopTrack]
    public var newestAlbums: [AlbumSummary]

    public init(recents: [HomeShortcut], topTracks: [TopTrack], newestAlbums: [AlbumSummary]) {
        self.recents = recents
        self.topTracks = topTracks
        self.newestAlbums = newestAlbums
    }

    public struct TopTrack: Codable, Sendable, Hashable {
        public var plays: Int
        public var track: Track

        public init(plays: Int, track: Track) {
            self.plays = plays
            self.track = track
        }
    }
}

public struct ListTopSongsYearsQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var tzOffset: Int?

    public init(tzOffset: Int? = nil) {
        self.tzOffset = tzOffset
    }
}

public struct ListTopSongsYearsResponseItem: Codable, Sendable, Hashable {
    public var year: Int
    /// Different songs played that year
    public var songs: Int
    public var plays: Int
    /// The most played song of the year
    public var top: Track?

    public init(year: Int, songs: Int, plays: Int, top: Track?) {
        self.year = year
        self.songs = songs
        self.plays = plays
        self.top = top
    }
}

public struct GetTopSongsParams: Codable, Sendable, Hashable {
    public var year: Int

    public init(year: Int) {
        self.year = year
    }
}

public struct GetTopSongsQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var tzOffset: Int?

    public init(tzOffset: Int? = nil) {
        self.tzOffset = tzOffset
    }
}

public struct GetTopSongsResponseItem: Codable, Sendable, Hashable {
    public var plays: Int
    public var track: Track

    public init(plays: Int, track: Track) {
        self.plays = plays
        self.track = track
    }
}

public struct ListHistoryQuery: Codable, Sendable, Hashable {
    public var before: Int?
    /// Default: 100.
    public var limit: Int?

    public init(before: Int? = nil, limit: Int? = nil) {
        self.before = before
        self.limit = limit
    }
}

public struct ListHistoryResponseItem: Codable, Sendable, Hashable {
    public var at: Timestamp
    public var client: String?
    public var track: Track

    public init(at: Timestamp, client: String?, track: Track) {
        self.at = at
        self.client = client
        self.track = track
    }
}

public struct GetListeningStatsQuery: Codable, Sendable, Hashable {
    /// Default: "4w".
    public var range: Range?
    /// Default: 0.
    public var tzOffset: Int?

    public init(range: Range? = nil, tzOffset: Int? = nil) {
        self.range = range
        self.tzOffset = tzOffset
    }

    public enum Range: OpenStringEnum {
        case today
        case week
        case _4w
        case _6m
        case year
        case all
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Range] = [.today, .week, ._4w, ._6m, .year, .all]

        public init(rawValue: String) {
            switch rawValue {
            case "today": self = .today
            case "week": self = .week
            case "4w": self = ._4w
            case "6m": self = ._6m
            case "year": self = .year
            case "all": self = .all
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .today: "today"
            case .week: "week"
            case ._4w: "4w"
            case ._6m: "6m"
            case .year: "year"
            case .all: "all"
            case .unknown(let value): value
            }
        }
    }
}

extension Routes {
    /// Report that a song was played. The same song again within a minute is the same play.
    ///
    /// `POST /plays`, signed in
    public static let recordPlay = Route<NoValue, NoValue, PlayReport, RecordPlayResponse>(
        id: "recordPlay", method: .post, path: "/plays", access: .user, changes: "plays")

    /// The Home screen: what you last picked, what you play most, and what is new
    ///
    /// `GET /home`, signed in
    public static let home = Route<NoValue, NoValue, NoValue, GetHomeResponse>(
        id: "getHome", method: .get, path: "/home", access: .user)

    /// The years that have a "Your Top Songs" list, newest first
    ///
    /// `GET /top-songs`, signed in
    public static let topSongsYears = Route<NoValue, ListTopSongsYearsQuery, NoValue, [ListTopSongsYearsResponseItem]>(
        id: "listTopSongsYears", method: .get, path: "/top-songs", access: .user)

    /// The 100 most played songs of a year
    ///
    /// `GET /top-songs/:year`, signed in
    public static let topSongs = Route<GetTopSongsParams, GetTopSongsQuery, NoValue, [GetTopSongsResponseItem]>(
        id: "getTopSongs", method: .get, path: "/top-songs/:year", access: .user)

    /// Plays, newest first. For the next page pass the `at` of the last one as `before`.
    ///
    /// `GET /history`, signed in
    public static let history = Route<NoValue, ListHistoryQuery, NoValue, [ListHistoryResponseItem]>(
        id: "listHistory", method: .get, path: "/history", access: .user)

    /// Listening statistics for a range: today, this week (from Monday), the last 4 weeks, 6 months, this year, or everything
    ///
    /// `GET /history/stats`, signed in
    public static let historyStats = Route<NoValue, GetListeningStatsQuery, NoValue, ListeningStats>(
        id: "getListeningStats", method: .get, path: "/history/stats", access: .user)

    /// The account's settings, shared by its devices
    ///
    /// `GET /prefs`, signed in
    public static let prefs = Route<NoValue, NoValue, NoValue, [String: JSONValue]>(
        id: "getPrefs", method: .get, path: "/prefs", access: .user)

    /// Change settings: the keys given are set, a key given as null is removed, the rest stay
    ///
    /// `PATCH /prefs`, signed in
    public static let setPrefs = Route<NoValue, NoValue, [String: JSONValue], [String: JSONValue]>(
        id: "setPrefs", method: .patch, path: "/prefs", access: .user, changes: "prefs")
}

// MARK: - lyrics.ts

public struct LyricLine: Codable, Sendable, Hashable {
    /// Null: the line has no time
    public var startMs: Int?
    public var text: String
    /// The line in timed pieces (words, or single characters), for karaoke-style display. Joined, they are `text`.
    public var parts: [Part]?

    public init(startMs: Int?, text: String, parts: [Part]? = nil) {
        self.startMs = startMs
        self.text = text
        self.parts = parts
    }

    public struct Part: Codable, Sendable, Hashable {
        public var startMs: Int
        public var endMs: Int
        public var text: String

        public init(startMs: Int, endMs: Int, text: String) {
            self.startMs = startMs
            self.endMs = endMs
            self.text = text
        }
    }
}

public struct Lyrics: Codable, Sendable, Hashable {
    public var kind: Kind
    /// "file" (a .lrc beside the song), "tag", or the name of a lyrics provider
    public var source: String
    public var lines: [LyricLine]
    /// The same words timed below the line, for a line that fills in as it is sung. When present, show its lines in place of `lines`.
    public var timing: LyricsTiming?

    public init(kind: Kind, source: String, lines: [LyricLine], timing: LyricsTiming? = nil) {
        self.kind = kind
        self.source = source
        self.lines = lines
        self.timing = timing
    }

    public enum Kind: OpenStringEnum {
        case synced
        case plain
        case instrumental
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.synced, .plain, .instrumental]

        public init(rawValue: String) {
            switch rawValue {
            case "synced": self = .synced
            case "plain": self = .plain
            case "instrumental": self = .instrumental
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .synced: "synced"
            case .plain: "plain"
            case .instrumental: "instrumental"
            case .unknown(let value): value
            }
        }
    }
}

public struct LyricsTiming: Codable, Sendable, Hashable {
    /// The source checked this timing against the recording itself
    public var verified: Bool
    /// Who made the timing
    public var source: String
    public var lines: [TimedLine]

    public init(verified: Bool, source: String, lines: [TimedLine]) {
        self.verified = verified
        self.source = source
        self.lines = lines
    }
}

public struct TimedLine: Codable, Sendable, Hashable {
    public var startMs: Int
    public var endMs: Int
    public var text: String
    /// The words of `text` in order, without the spaces between them. Empty: only the line itself is timed.
    public var words: [TimedWord]
    /// "backing": sung by a backing voice (an echo, an answer), not the lead. Such a line may sound while a lead line does; show it with the lead line it starts in, set apart from it. Left out: the lead.
    public var voice: Voice?
    /// A backing voice sings these same words along with the lead
    public var harmony: Bool?

    public init(startMs: Int, endMs: Int, text: String, words: [TimedWord], voice: Voice? = nil, harmony: Bool? = nil) {
        self.startMs = startMs
        self.endMs = endMs
        self.text = text
        self.words = words
        self.voice = voice
        self.harmony = harmony
    }

    public enum Voice: OpenStringEnum {
        case backing
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Voice] = [.backing]

        public init(rawValue: String) {
            switch rawValue {
            case "backing": self = .backing
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .backing: "backing"
            case .unknown(let value): value
            }
        }
    }
}

public struct TimedWord: Codable, Sendable, Hashable {
    public var startMs: Int
    public var endMs: Int
    public var text: String
    /// Every character of the word with its own time, when the source has that. Joined, they are `text`.
    public var chars: [TimedChar]?

    public init(startMs: Int, endMs: Int, text: String, chars: [TimedChar]? = nil) {
        self.startMs = startMs
        self.endMs = endMs
        self.text = text
        self.chars = chars
    }
}

public struct TimedChar: Codable, Sendable, Hashable {
    public var char: String
    public var startMs: Int
    public var endMs: Int

    public init(char: String, startMs: Int, endMs: Int) {
        self.char = char
        self.startMs = startMs
        self.endMs = endMs
    }
}

public struct GetLyricsParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RefreshLyricsParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

extension Routes {
    /// A song's lyrics. 404 when it has none.
    ///
    /// `GET /tracks/:id/lyrics`, signed in
    public static let lyrics = Route<GetLyricsParams, NoValue, NoValue, Lyrics>(
        id: "getLyrics", method: .get, path: "/tracks/:id/lyrics", access: .user)

    /// Look for lyrics again now. A .lrc beside the song always wins.
    ///
    /// `POST /tracks/:id/lyrics/refresh`, signed in
    public static let refreshLyrics = Route<RefreshLyricsParams, NoValue, NoValue, Lyrics>(
        id: "refreshLyrics", method: .post, path: "/tracks/:id/lyrics/refresh", access: .user)
}

// MARK: - mixes.ts

public struct Mix: Codable, Sendable, Hashable, Identifiable {
    /// 'daily:<artist id>', 'genre:<name>', 'decade:<year>', 'season:<name>' or 'artist:<artist id>'
    public var id: String
    public var kind: Kind
    public var title: String
    public var description: String
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    /// The first three artists in it
    public var artists: [String]
    public var count: Int
    /// The date it was put together for, YYYY-MM-DD
    public var day: String

    public init(
        id: String,
        kind: Kind,
        title: String,
        description: String,
        art: String?,
        artists: [String],
        count: Int,
        day: String
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.description = description
        self.art = art
        self.artists = artists
        self.count = count
        self.day = day
    }

    public enum Kind: OpenStringEnum {
        case daily
        case genre
        case decade
        case season
        case artist
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.daily, .genre, .decade, .season, .artist]

        public init(rawValue: String) {
            switch rawValue {
            case "daily": self = .daily
            case "genre": self = .genre
            case "decade": self = .decade
            case "season": self = .season
            case "artist": self = .artist
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .daily: "daily"
            case .genre: "genre"
            case .decade: "decade"
            case .season: "season"
            case .artist: "artist"
            case .unknown(let value): value
            }
        }
    }
}

public struct ListDailyMixesQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var tzOffset: Int?

    public init(tzOffset: Int? = nil) {
        self.tzOffset = tzOffset
    }
}

public struct ListTopMixesQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var tzOffset: Int?

    public init(tzOffset: Int? = nil) {
        self.tzOffset = tzOffset
    }
}

public struct ListMadeForYouQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var tzOffset: Int?

    public init(tzOffset: Int? = nil) {
        self.tzOffset = tzOffset
    }
}

public struct GetMixParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetMixQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var tzOffset: Int?

    public init(tzOffset: Int? = nil) {
        self.tzOffset = tzOffset
    }
}

public struct GetMixResponse: Codable, Sendable, Hashable, Identifiable {
    /// 'daily:<artist id>', 'genre:<name>', 'decade:<year>', 'season:<name>' or 'artist:<artist id>'
    public var id: String
    public var kind: Mix.Kind
    public var title: String
    public var description: String
    /// Picture id for GET /art/{id}, or null
    public var art: String?
    /// The first three artists in it
    public var artists: [String]
    public var count: Int
    /// The date it was put together for, YYYY-MM-DD
    public var day: String
    public var tracks: [Track]

    public init(
        id: String,
        kind: Mix.Kind,
        title: String,
        description: String,
        art: String?,
        artists: [String],
        count: Int,
        day: String,
        tracks: [Track]
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.description = description
        self.art = art
        self.artists = artists
        self.count = count
        self.day = day
        self.tracks = tracks
    }
}

public struct ListGenresResponseItem: Codable, Sendable, Hashable {
    public var name: String
    public var albums: Int
    public var tracks: Int
    public var art: String?

    public init(name: String, albums: Int, tracks: Int, art: String?) {
        self.name = name
        self.albums = albums
        self.tracks = tracks
        self.art = art
    }
}

public struct ListGenreAlbumsParams: Codable, Sendable, Hashable {
    public var name: String

    public init(name: String) {
        self.name = name
    }
}

public struct ListGenreAlbumsQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 100.
    public var limit: Int?

    public init(offset: Int? = nil, limit: Int? = nil) {
        self.offset = offset
        self.limit = limit
    }
}

public struct ListGenreAlbumsResponse: Codable, Sendable, Hashable {
    public var items: [AlbumSummary]
    public var total: Int

    public init(items: [AlbumSummary], total: Int) {
        self.items = items
        self.total = total
    }
}

extension Routes {
    /// A Daily Mix around each of the artists you play most: a hundred songs, the same all day. Empty for an account that has played nothing.
    ///
    /// `GET /home/stations`, signed in
    public static let stations = Route<NoValue, ListDailyMixesQuery, NoValue, [Mix]>(
        id: "listDailyMixes", method: .get, path: "/home/stations", access: .user)

    /// A mix for each of the genres you play most
    ///
    /// `GET /home/mixes`, signed in
    public static let topMixes = Route<NoValue, ListTopMixesQuery, NoValue, [Mix]>(
        id: "listTopMixes", method: .get, path: "/home/mixes", access: .user)

    /// Made for you: what is in season, "This Is" your top artists, a mix for every genre and decade the library has enough of
    ///
    /// `GET /made`, signed in
    public static let made = Route<NoValue, ListMadeForYouQuery, NoValue, [Mix]>(
        id: "listMadeForYou", method: .get, path: "/made", access: .user)

    /// One mix with its songs
    ///
    /// `GET /mixes/:id`, signed in
    public static let mix = Route<GetMixParams, GetMixQuery, NoValue, GetMixResponse>(
        id: "getMix", method: .get, path: "/mixes/:id", access: .user)

    /// The broad genres the library has albums of. Every album has exactly one, worked out from its songs' tags.
    ///
    /// `GET /genres`, signed in
    public static let genres = Route<NoValue, NoValue, NoValue, [ListGenresResponseItem]>(
        id: "listGenres", method: .get, path: "/genres", access: .user)

    /// The albums of a genre, newest first
    ///
    /// `GET /genres/:name/albums`, signed in
    public static let genreAlbums = Route<ListGenreAlbumsParams, ListGenreAlbumsQuery, NoValue, ListGenreAlbumsResponse>(
        id: "listGenreAlbums", method: .get, path: "/genres/:name/albums", access: .user)
}

// MARK: - offline.ts

public struct OfflineItem: Codable, Sendable, Hashable {
    public var track: Track
    /// Changes when the file, its tags, its picture or its lyrics change: download again
    public var version: String
    /// Of the file as it is on the server
    public var fileSize: Int
    /// Whether GET /tracks/{id}/lyrics has any
    public var lyrics: Bool

    public init(track: Track, version: String, fileSize: Int, lyrics: Bool) {
        self.track = track
        self.version = version
        self.fileSize = fileSize
        self.lyrics = lyrics
    }
}

public struct GetOfflineStatusResponse: Codable, Sendable, Hashable {
    public var downloads: Bool
    public var serverTime: Int

    public init(downloads: Bool, serverTime: Int) {
        self.downloads = downloads
        self.serverTime = serverTime
    }
}

public struct GetOfflineTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetOfflineCollectionParams: Codable, Sendable, Hashable, Identifiable {
    public var kind: Kind
    public var id: String

    public init(kind: Kind, id: String) {
        self.kind = kind
        self.id = id
    }

    public enum Kind: OpenStringEnum {
        case album
        case playlist
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.album, .playlist]

        public init(rawValue: String) {
            switch rawValue {
            case "album": self = .album
            case "playlist": self = .playlist
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .album: "album"
            case .playlist: "playlist"
            case .unknown(let value): value
            }
        }
    }
}

public struct GetOfflineCollectionResponse: Codable, Sendable, Hashable, Identifiable {
    public var kind: GetOfflineCollectionParams.Kind
    public var id: String
    public var name: String
    public var art: String?
    /// Changes when the name, the picture, the order or any song changes
    public var version: String
    public var items: [OfflineItem]

    public init(
        kind: GetOfflineCollectionParams.Kind,
        id: String,
        name: String,
        art: String?,
        version: String,
        items: [OfflineItem]
    ) {
        self.kind = kind
        self.id = id
        self.name = name
        self.art = art
        self.version = version
        self.items = items
    }
}

public struct RecordPlaysBody: Codable, Sendable, Hashable {
    public var plays: [PlayReport]

    public init(plays: [PlayReport]) {
        self.plays = plays
    }
}

public struct RecordPlaysResponse: Codable, Sendable, Hashable {
    /// In the order sent
    public var results: [Result]

    public init(results: [Result]) {
        self.results = results
    }

    public struct Result: Codable, Sendable, Hashable {
        /// The id the device gave the play, if it gave one
        public var id: String?
        public var status: Status
        public var reason: Reason?

        public init(id: String? = nil, status: Status, reason: Reason? = nil) {
            self.id = id
            self.status = status
            self.reason = reason
        }

        public enum Status: OpenStringEnum {
            case recorded
            case duplicate
            case rejected
            /// A value this version of the app does not know, as the server sent it.
            case unknown(String)

            public static let allCases: [Status] = [.recorded, .duplicate, .rejected]

            public init(rawValue: String) {
                switch rawValue {
                case "recorded": self = .recorded
                case "duplicate": self = .duplicate
                case "rejected": self = .rejected
                default: self = .unknown(rawValue)
                }
            }

            public var rawValue: String {
                switch self {
                case .recorded: "recorded"
                case .duplicate: "duplicate"
                case .rejected: "rejected"
                case .unknown(let value): value
                }
            }
        }

        public enum Reason: OpenStringEnum {
            case unknownTrack
            case listenedLongerThanTheSong
            /// A value this version of the app does not know, as the server sent it.
            case unknown(String)

            public static let allCases: [Reason] = [.unknownTrack, .listenedLongerThanTheSong]

            public init(rawValue: String) {
                switch rawValue {
                case "unknown_track": self = .unknownTrack
                case "listened_longer_than_the_song": self = .listenedLongerThanTheSong
                default: self = .unknown(rawValue)
                }
            }

            public var rawValue: String {
                switch self {
                case .unknownTrack: "unknown_track"
                case .listenedLongerThanTheSong: "listened_longer_than_the_song"
                case .unknown(let value): value
                }
            }
        }
    }
}

public struct DownloadAlbumZipParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct DownloadPlaylistZipParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

extension Routes {
    /// Whether this server lets songs be downloaded, and its clock
    ///
    /// `GET /offline/status`, signed in
    public static let offlineStatus = Route<NoValue, NoValue, NoValue, GetOfflineStatusResponse>(
        id: "getOfflineStatus", method: .get, path: "/offline/status", access: .user)

    /// One song for keeping on a device. Send the version (or ETag) you have as If-None-Match: the answer is 304 with no body when nothing changed.
    ///
    /// `GET /offline/tracks/:id`, signed in
    public static let offlineTrack = Route<GetOfflineTrackParams, NoValue, NoValue, OfflineItem>(
        id: "getOfflineTrack", method: .get, path: "/offline/tracks/:id", access: .user)

    /// An album or one of your playlists for keeping on a device: its songs in order, each with a version. Send the version (or ETag) you have as If-None-Match: the answer is 304 with no body when nothing changed. A song that is no longer listed was removed: delete it from the device.
    ///
    /// `GET /offline/:kind/:id`, signed in
    public static let offlineCollection = Route<GetOfflineCollectionParams, NoValue, NoValue, GetOfflineCollectionResponse>(
        id: "getOfflineCollection", method: .get, path: "/offline/:kind/:id", access: .user)

    /// Hand in up to a hundred plays at once, e.g. those made offline. Each is answered by itself; sending one again does no harm.
    ///
    /// `POST /plays/batch`, signed in
    public static let recordPlays = Route<NoValue, NoValue, RecordPlaysBody, RecordPlaysResponse>(
        id: "recordPlays", method: .post, path: "/plays/batch", access: .user, changes: "plays")

    /// An album as one zip: the files as they are, in order, with a playlist file. Up to about 3.9 GB.
    ///
    /// `GET /albums/:id/zip`, signed in
    public static let albumZip = Route<DownloadAlbumZipParams, NoValue, NoValue, Data>(
        id: "downloadAlbumZip", method: .get, path: "/albums/:id/zip", access: .user, ticket: true, produces: "application/zip")

    /// One of your playlists as one zip: the files as they are, numbered in playlist order, with a playlist file. Up to about 3.9 GB.
    ///
    /// `GET /playlists/:id/zip`, signed in
    public static let playlistZip = Route<DownloadPlaylistZipParams, NoValue, NoValue, Data>(
        id: "downloadPlaylistZip", method: .get, path: "/playlists/:id/zip", access: .user, ticket: true, produces: "application/zip")
}

// MARK: - playback.ts

public enum Normalize: OpenStringEnum {
    case track
    case album
    /// A value this version of the app does not know, as the server sent it.
    case unknown(String)

    public static let allCases: [Normalize] = [.track, .album]

    public init(rawValue: String) {
        switch rawValue {
        case "track": self = .track
        case "album": self = .album
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .track: "track"
        case .album: "album"
        case .unknown(let value): value
        }
    }
}

public enum StreamProfile: OpenStringEnum {
    case aac96
    case aac160
    case aac320
    case alac
    /// A value this version of the app does not know, as the server sent it.
    case unknown(String)

    public static let allCases: [StreamProfile] = [.aac96, .aac160, .aac320, .alac]

    public init(rawValue: String) {
        switch rawValue {
        case "aac-96": self = .aac96
        case "aac-160": self = .aac160
        case "aac-320": self = .aac320
        case "alac": self = .alac
        default: self = .unknown(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .aac96: "aac-96"
        case .aac160: "aac-160"
        case .aac320: "aac-320"
        case .alac: "alac"
        case .unknown(let value): value
        }
    }
}

public struct CreateStreamTicketResponse: Codable, Sendable, Hashable {
    public var ticket: String
    public var expiresAt: Timestamp

    public init(ticket: String, expiresAt: Timestamp) {
        self.ticket = ticket
        self.expiresAt = expiresAt
    }
}

public struct StreamOriginalParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct StreamOriginalQuery: Codable, Sendable, Hashable {
    /// 1: answer open-ended ranges in 2 MiB pieces. Any other number: that many bytes.
    public var chunk: Int?

    public init(chunk: Int? = nil) {
        self.chunk = chunk
    }
}

public struct StreamMp3Params: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct StreamMp3Query: Codable, Sendable, Hashable {
    /// Bits per second, 64000 to 320000
    public var bitrate: Int?
    /// Seconds
    public var startAt: Double?

    public init(bitrate: Int? = nil, startAt: Double? = nil) {
        self.bitrate = bitrate
        self.startAt = startAt
    }
}

public struct StreamNamedParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var ext: String

    public init(id: String, ext: String) {
        self.id = id
        self.ext = ext
    }
}

public struct StreamNamedQuery: Codable, Sendable, Hashable {
    public var bitrate: Int?
    public var startAt: Double?
    public var chunk: Int?

    public init(bitrate: Int? = nil, startAt: Double? = nil, chunk: Int? = nil) {
        self.bitrate = bitrate
        self.startAt = startAt
        self.chunk = chunk
    }
}

public struct DownloadTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct DownloadTrackQuery: Codable, Sendable, Hashable {
    /// Default: "original".
    public var format: Format?
    /// File name without extension. Default "Artist - Title".
    public var name: String?

    public init(format: Format? = nil, name: String? = nil) {
        self.format = format
        self.name = name
    }

    public enum Format: OpenStringEnum {
        case original
        case flac
        case mp3
        case aac
        case ogg
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Format] = [.original, .flac, .mp3, .aac, .ogg]

        public init(rawValue: String) {
            switch rawValue {
            case "original": self = .original
            case "flac": self = .flac
            case "mp3": self = .mp3
            case "aac": self = .aac
            case "ogg": self = .ogg
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .original: "original"
            case .flac: "flac"
            case .mp3: "mp3"
            case .aac: "aac"
            case .ogg: "ogg"
            case .unknown(let value): value
            }
        }
    }
}

public struct GetHlsMasterParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetHlsMasterQuery: Codable, Sendable, Hashable {
    /// Default: "aac-320".
    public var max: StreamProfile?
    public var norm: Normalize?

    public init(max: StreamProfile? = nil, norm: Normalize? = nil) {
        self.max = max
        self.norm = norm
    }
}

public struct GetHlsPlaylistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var variant: String

    public init(id: String, variant: String) {
        self.id = id
        self.variant = variant
    }
}

public struct GetHlsPlaylistQuery: Codable, Sendable, Hashable {
    /// Set by the master playlist: this is a step inside an adaptive stream
    public var abr: String?
    /// Set by a client preparing a song ahead of time
    public var pre: String?

    public init(abr: String? = nil, pre: String? = nil) {
        self.abr = abr
        self.pre = pre
    }
}

public struct GetHlsSegmentParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var variant: String
    public var segment: String

    public init(id: String, variant: String, segment: String) {
        self.id = id
        self.variant = variant
        self.segment = segment
    }
}

public struct StreamWholeParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var variant: String

    public init(id: String, variant: String) {
        self.id = id
        self.variant = variant
    }
}

public struct StreamWholeQuery: Codable, Sendable, Hashable {
    public var norm: Normalize?

    public init(norm: Normalize? = nil) {
        self.norm = norm
    }
}

public struct WarmTracksBody: Codable, Sendable, Hashable {
    public var ids: [String]
    /// Default: what this account last streamed at
    public var profile: StreamProfile?
    /// Default: as this account last streamed
    /// Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.
    public var norm: Normalize??

    public init(ids: [String], profile: StreamProfile? = nil, norm: Normalize?? = nil) {
        self.ids = ids
        self.profile = profile
        self.norm = norm
    }

    private enum CodingKeys: String, CodingKey { case ids, profile, norm }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ids = try c.decode([String].self, forKey: .ids)
        self.profile = try c.decodeIfPresent(StreamProfile.self, forKey: .profile)
        self.norm = c.contains(.norm) ? .some(try c.decodeIfPresent(Normalize.self, forKey: .norm)) : nil
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.ids, forKey: .ids)
        try c.encodeIfPresent(self.profile, forKey: .profile)
        if let present = self.norm { try c.encode(present, forKey: .norm) }
    }
}

public struct WarmTracksResponse: Codable, Sendable, Hashable {
    public var queued: Int
    public var active: Int

    public init(queued: Int, active: Int) {
        self.queued = queued
        self.active = active
    }
}

extension Routes {
    /// A ticket for media addresses. Players that cannot send the Authorization header add "?t=<ticket>" to stream, download and playlist addresses instead. It opens nothing else and ends after a day.
    ///
    /// `POST /stream/ticket`, signed in
    public static let streamTicket = Route<NoValue, NoValue, NoValue, CreateStreamTicketResponse>(
        id: "createStreamTicket", method: .post, path: "/stream/ticket", access: .user)

    /// The original file, with byte ranges
    ///
    /// `GET /stream/:id`, signed in
    public static let streamOriginal = Route<StreamOriginalParams, StreamOriginalQuery, NoValue, Data>(
        id: "streamOriginal", method: .get, path: "/stream/:id", access: .user, ticket: true, produces: "audio/*")

    /// A live MP3 encode from a position: for browsers without HLS, and for speakers
    ///
    /// `GET /stream/:id/mp3`, signed in
    public static let streamMp3 = Route<StreamMp3Params, StreamMp3Query, NoValue, Data>(
        id: "streamMp3", method: .get, path: "/stream/:id/mp3", access: .user, ticket: true, produces: "audio/*")

    /// The same streams under a file name, for speakers that pick their decoder from the extension. track.mp3 is the MP3 encode unless the file is an MP3 and no bitrate or start is given; any other extension is the original file.
    ///
    /// `GET /stream/:id/track.:ext`, signed in
    public static let streamNamed = Route<StreamNamedParams, StreamNamedQuery, NoValue, Data>(
        id: "streamNamed", method: .get, path: "/stream/:id/track.:ext", access: .user, ticket: true, produces: "audio/*")

    /// Save a song: the original file, or converted
    ///
    /// `GET /download/:id`, signed in
    public static let download = Route<DownloadTrackParams, DownloadTrackQuery, NoValue, Data>(
        id: "downloadTrack", method: .get, path: "/download/:id", access: .user, ticket: true, produces: "audio/*")

    /// Adaptive stream: starts at the lowest quality and climbs to `max` as the connection allows
    ///
    /// `GET /stream/:id/hls/master.m3u8`, signed in
    public static let hlsMaster = Route<GetHlsMasterParams, GetHlsMasterQuery, NoValue, Data>(
        id: "getHlsMaster", method: .get, path: "/stream/:id/hls/master.m3u8", access: .user, ticket: true, produces: "application/vnd.apple.mpegurl")

    /// The segments of one quality. Always a complete playlist, also while it is still being encoded.
    ///
    /// `GET /stream/:id/hls/:variant/index.m3u8`, signed in
    public static let hlsPlaylist = Route<GetHlsPlaylistParams, GetHlsPlaylistQuery, NoValue, Data>(
        id: "getHlsPlaylist", method: .get, path: "/stream/:id/hls/:variant/index.m3u8", access: .user, ticket: true, produces: "application/vnd.apple.mpegurl")

    /// One segment
    ///
    /// `GET /stream/:id/hls/:variant/:segment`, signed in
    public static let hlsSegment = Route<GetHlsSegmentParams, NoValue, NoValue, Data>(
        id: "getHlsSegment", method: .get, path: "/stream/:id/hls/:variant/:segment", access: .user, ticket: true, produces: "audio/*")

    /// One quality as a single .m4a file, for keeping offline. Not for lossless.
    ///
    /// `GET /stream/:id/whole/:variant`, signed in
    public static let streamWhole = Route<StreamWholeParams, StreamWholeQuery, NoValue, Data>(
        id: "streamWhole", method: .get, path: "/stream/:id/whole/:variant", access: .user, ticket: true, produces: "audio/*")

    /// Prepare the next few songs so they start at once
    ///
    /// `POST /stream/warm`, signed in
    public static let warm = Route<NoValue, NoValue, WarmTracksBody, WarmTracksResponse>(
        id: "warmTracks", method: .post, path: "/stream/warm", access: .user)
}

// MARK: - plugins.ts

public struct Plugin: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var description: String
    public var version: String
    /// Came with the server, as opposed to added in the plugins folder
    public var builtIn: Bool
    public var enabled: Bool
    /// What it does now: lyrics, trackCredits, albumCover, artistPicture, artistBackdrop, sendMail, nextSongs, similarSongs, songsForWords, artistMix
    public var provides: [String]
    /// Why it could not start, when it could not
    public var error: String?
    public var settings: [Setting]
    /// Buttons for its page: "Send a test message"
    public var actions: [Action]

    public init(
        id: String,
        name: String,
        description: String,
        version: String,
        builtIn: Bool,
        enabled: Bool,
        provides: [String],
        error: String?,
        settings: [Setting],
        actions: [Action]
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.version = version
        self.builtIn = builtIn
        self.enabled = enabled
        self.provides = provides
        self.error = error
        self.settings = settings
        self.actions = actions
    }

    public enum Setting: Codable, Sendable, Hashable {
        case taskSetting(TaskSetting)
        case secret(Secret)
        /// A ranking to drag into order: `value` is the options that are in, first choice first; the rest are left out
        case order(Order)
        /// A kind this version of the app does not know: the value of `type` as the server sent it.
        case unknown(String)

        private enum CodingKeys: String, CodingKey { case type }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let tag = try c.decode(String.self, forKey: .type)
            switch tag {
            case "select", "number", "toggle", "text": self = .taskSetting(try TaskSetting(from: decoder))
            case "secret": self = .secret(try Secret(from: decoder))
            case "order": self = .order(try Order(from: decoder))
            default: self = .unknown(tag)
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .taskSetting(let value): try value.encode(to: encoder)
            case .secret(let value):
                try c.encode("secret", forKey: .type)
                try value.encode(to: encoder)
            case .order(let value):
                try c.encode("order", forKey: .type)
                try value.encode(to: encoder)
            case .unknown(let tag): try c.encode(tag, forKey: .type)
            }
        }

        public struct Secret: Codable, Sendable, Hashable {
            public var key: String
            public var label: String
            public var help: String?
            public var set: Bool

            public init(key: String, label: String, help: String? = nil, set: Bool) {
                self.key = key
                self.label = label
                self.help = help
                self.set = set
            }
        }

        public struct Order: Codable, Sendable, Hashable {
            public var key: String
            public var label: String
            public var help: String?
            public var options: [Option]
            public var `default`: [String]
            public var value: [String]

            public init(
                key: String,
                label: String,
                help: String? = nil,
                options: [Option],
                `default`: [String],
                value: [String]
            ) {
                self.key = key
                self.label = label
                self.help = help
                self.options = options
                self.`default` = `default`
                self.value = value
            }

            public struct Option: Codable, Sendable, Hashable {
                public var value: String
                public var label: String
                public var help: String?

                public init(value: String, label: String, help: String? = nil) {
                    self.value = value
                    self.label = label
                    self.help = help
                }
            }
        }
    }

    public struct Action: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var label: String
        public var help: String?
        /// What to ask for before running it
        public var input: [TaskSetting]

        public init(id: String, label: String, help: String? = nil, input: [TaskSetting]) {
            self.id = id
            self.label = label
            self.help = help
            self.input = input
        }
    }
}

public struct SetPluginParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetPluginBody: Codable, Sendable, Hashable {
    public var enabled: Bool?
    public var values: [String: Value]?

    public init(enabled: Bool? = nil, values: [String: Value]? = nil) {
        self.enabled = enabled
        self.values = values
    }

    public enum Value: Codable, Sendable, Hashable {
        case string(String)
        case number(Double)
        case bool(Bool)
        case strings([String])

        public init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let value = try? c.decode(Bool.self) {
                self = .bool(value)
            } else if let value = try? c.decode(Double.self) {
                self = .number(value)
            } else if let value = try? c.decode(String.self) {
                self = .string(value)
            } else if let value = try? c.decode([String].self) {
                self = .strings(value)
            } else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "Not a Value")
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            switch self {
            case .string(let value): try c.encode(value)
            case .number(let value): try c.encode(value)
            case .bool(let value): try c.encode(value)
            case .strings(let value): try c.encode(value)
            }
        }
    }
}

public struct RunPluginActionParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var action: String

    public init(id: String, action: String) {
        self.id = id
        self.action = action
    }
}

public struct RunPluginActionBody: Codable, Sendable, Hashable {
    public var values: [String: SetPluginBody.Value]?

    public init(values: [String: SetPluginBody.Value]? = nil) {
        self.values = values
    }
}

public struct RunPluginActionResponse: Codable, Sendable, Hashable {
    public var ok: Bool
    public var message: String

    public init(ok: Bool, message: String) {
        self.ok = ok
        self.message = message
    }
}

extension Routes {
    /// The plugins this server has. Everything the server gets from outside services comes through one of them.
    ///
    /// `GET /plugins`, admins only
    public static let plugins = Route<NoValue, NoValue, NoValue, [Plugin]>(
        id: "listPlugins", method: .get, path: "/plugins", access: .admin)

    /// Switch a plugin on or off and change its settings. Only the keys given change; a secret given as "" is forgotten.
    ///
    /// `PUT /plugins/:id`, admins only
    public static let setPlugin = Route<SetPluginParams, NoValue, SetPluginBody, Plugin>(
        id: "setPlugin", method: .put, path: "/plugins/:id", access: .admin)

    /// Press one of a plugin's buttons. The answer says what happened, or (`ok: false`) why it did not work, in the plugin's own words.
    ///
    /// `POST /plugins/:id/actions/:action`, admins only
    public static let runPluginAction = Route<RunPluginActionParams, NoValue, RunPluginActionBody?, RunPluginActionResponse>(
        id: "runPluginAction", method: .post, path: "/plugins/:id/actions/:action", access: .admin)
}

// MARK: - reco.ts

public struct RadioSeed: Codable, Sendable, Hashable, Identifiable {
    public var kind: Kind
    public var id: String

    public init(kind: Kind, id: String) {
        self.kind = kind
        self.id = id
    }

    public enum Kind: OpenStringEnum {
        case track
        case artist
        case album
        case playlist
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.track, .artist, .album, .playlist]

        public init(rawValue: String) {
            switch rawValue {
            case "track": self = .track
            case "artist": self = .artist
            case "album": self = .album
            case "playlist": self = .playlist
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .track: "track"
            case .artist: "artist"
            case .album: "album"
            case .playlist: "playlist"
            case .unknown(let value): value
            }
        }
    }
}

public struct HideTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct UnhideTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetRadioParams: Codable, Sendable, Hashable, Identifiable {
    public var kind: RadioSeed.Kind
    public var id: String

    public init(kind: RadioSeed.Kind, id: String) {
        self.kind = kind
        self.id = id
    }
}

public struct GetRadioQuery: Codable, Sendable, Hashable {
    /// 1: put it together anew now
    /// Default: "0".
    public var fresh: Fresh?

    public init(fresh: Fresh? = nil) {
        self.fresh = fresh
    }

    public enum Fresh: OpenStringEnum {
        case _0
        case _1
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Fresh] = [._0, ._1]

        public init(rawValue: String) {
            switch rawValue {
            case "0": self = ._0
            case "1": self = ._1
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case ._0: "0"
            case ._1: "1"
            case .unknown(let value): value
            }
        }
    }
}

public struct GetRadioResponse: Codable, Sendable, Hashable {
    public var seed: RadioSeed
    public var name: String
    public var tracks: [Track]

    public init(seed: RadioSeed, name: String, tracks: [Track]) {
        self.seed = seed
        self.name = name
        self.tracks = tracks
    }
}

public struct GetSimilarTracksParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetSimilarTracksQuery: Codable, Sendable, Hashable {
    /// Default: 25.
    public var limit: Int?

    public init(limit: Int? = nil) {
        self.limit = limit
    }
}

public struct GetSimilarTracksResponse: Codable, Sendable, Hashable {
    public var tracks: [Track]
    /// The id of the plugin that picked them; null: the server's own rules
    public var by: String?

    public init(tracks: [Track], by: String?) {
        self.tracks = tracks
        self.by = by
    }
}

public struct GetDescribedTracksQuery: Codable, Sendable, Hashable {
    public var q: String
    /// Default: 50.
    public var limit: Int?

    public init(q: String, limit: Int? = nil) {
        self.q = q
        self.limit = limit
    }
}

public struct GetDescribedTracksResponse: Codable, Sendable, Hashable {
    public var available: Bool
    public var tracks: [Track]
    /// The id of the plugin that picked them; null: the server's own rules
    public var by: String?

    public init(available: Bool, tracks: [Track], by: String?) {
        self.available = available
        self.tracks = tracks
        self.by = by
    }
}

extension Routes {
    /// Every song the listener has hidden, as id -> when. Hidden songs are never picked by autoplay, radio or mixes.
    ///
    /// `GET /hidden/tracks/ids`, signed in
    public static let hiddenTrackIds = Route<NoValue, NoValue, NoValue, [String: Timestamp]>(
        id: "getHiddenTrackIds", method: .get, path: "/hidden/tracks/ids", access: .user)

    /// Hide a song: never pick it for me. Also takes it out of what the server had lined up to play.
    ///
    /// `PUT /hidden/tracks/:id`, signed in
    public static let hideTrack = Route<HideTrackParams, NoValue, NoValue, Ok>(
        id: "hideTrack", method: .put, path: "/hidden/tracks/:id", access: .user, changes: "hidden")

    /// Stop hiding a song
    ///
    /// `DELETE /hidden/tracks/:id`, signed in
    public static let unhideTrack = Route<UnhideTrackParams, NoValue, NoValue, Ok>(
        id: "unhideTrack", method: .delete, path: "/hidden/tracks/:id", access: .user, changes: "hidden")

    /// A station around a song, an artist, an album or one of your playlists: fifty songs, the same for a day. To play it, start the session with source { kind: "radio", seed }.
    ///
    /// `GET /radio/:kind/:id`, signed in
    public static let radio = Route<GetRadioParams, GetRadioQuery, NoValue, GetRadioResponse>(
        id: "getRadio", method: .get, path: "/radio/:kind/:id", access: .user)

    /// Songs that go with a song: "more like this". Picked by a plugin that can (one that knows how the songs sound), else by the server's own rules: the same artists, artists that go with them, the same genres.
    ///
    /// `GET /tracks/:id/similar`, signed in
    public static let similarTracks = Route<GetSimilarTracksParams, GetSimilarTracksQuery, NoValue, GetSimilarTracksResponse>(
        id: "getSimilarTracks", method: .get, path: "/tracks/:id/similar", access: .user)

    /// Songs that fit a description in words ("rainy sunday morning, soft guitar"), best first. Only a plugin can tell: `available` is false when none that can is switched on, and the list is then empty. Empty with `available` true: it did not answer.
    ///
    /// `GET /described`, signed in
    public static let describedTracks = Route<NoValue, GetDescribedTracksQuery, NoValue, GetDescribedTracksResponse>(
        id: "getDescribedTracks", method: .get, path: "/described", access: .user)
}

// MARK: - scrobbling.ts

public struct Scrobbling: Codable, Sendable, Hashable {
    public var lastfm: Lastfm
    public var listenbrainz: Listenbrainz
    /// Plays not sent yet
    public var waiting: Int

    public init(lastfm: Lastfm, listenbrainz: Listenbrainz, waiting: Int) {
        self.lastfm = lastfm
        self.listenbrainz = listenbrainz
        self.waiting = waiting
    }

    public struct Lastfm: Codable, Sendable, Hashable {
        /// False: this server has no Last.fm API key set
        public var available: Bool
        /// The linked Last.fm account
        public var username: String?

        public init(available: Bool, username: String?) {
            self.available = available
            self.username = username
        }
    }

    public struct Listenbrainz: Codable, Sendable, Hashable {
        /// False: this server has no ListenBrainz address set
        public var available: Bool
        public var connected: Bool
        public var username: String?

        public init(available: Bool, connected: Bool, username: String?) {
            self.available = available
            self.connected = connected
            self.username = username
        }
    }
}

public struct StartLastfmLinkResponse: Codable, Sendable, Hashable {
    public var url: String

    public init(url: String) {
        self.url = url
    }
}

public struct LinkListenbrainzBody: Codable, Sendable, Hashable {
    public var token: String

    public init(token: String) {
        self.token = token
    }
}

extension Routes {
    /// Which listening-history services this account sends to
    ///
    /// `GET /scrobbling`, signed in
    public static let scrobbling = Route<NoValue, NoValue, NoValue, Scrobbling>(
        id: "getScrobbling", method: .get, path: "/scrobbling", access: .user)

    /// Step one of linking Last.fm: the page to open, where the listener allows it
    ///
    /// `POST /scrobbling/lastfm/start`, signed in
    public static let lastfmStart = Route<NoValue, NoValue, NoValue, StartLastfmLinkResponse>(
        id: "startLastfmLink", method: .post, path: "/scrobbling/lastfm/start", access: .user)

    /// Step two, after allowing it there. 409 when it was not allowed yet.
    ///
    /// `POST /scrobbling/lastfm/finish`, signed in
    public static let lastfmFinish = Route<NoValue, NoValue, NoValue, Scrobbling>(
        id: "finishLastfmLink", method: .post, path: "/scrobbling/lastfm/finish", access: .user, changes: "scrobbling")

    /// Stop sending to Last.fm
    ///
    /// `DELETE /scrobbling/lastfm`, signed in
    public static let lastfmUnlink = Route<NoValue, NoValue, NoValue, Scrobbling>(
        id: "unlinkLastfm", method: .delete, path: "/scrobbling/lastfm", access: .user, changes: "scrobbling")

    /// Send to ListenBrainz (or Koito, Maloja) with the account's user token from there. The token is checked first.
    ///
    /// `PUT /scrobbling/listenbrainz`, signed in
    public static let listenbrainzLink = Route<NoValue, NoValue, LinkListenbrainzBody, Scrobbling>(
        id: "linkListenbrainz", method: .put, path: "/scrobbling/listenbrainz", access: .user, changes: "scrobbling")

    /// Stop sending to ListenBrainz
    ///
    /// `DELETE /scrobbling/listenbrainz`, signed in
    public static let listenbrainzUnlink = Route<NoValue, NoValue, NoValue, Scrobbling>(
        id: "unlinkListenbrainz", method: .delete, path: "/scrobbling/listenbrainz", access: .user, changes: "scrobbling")
}

// MARK: - session.ts

public enum SessionClientMessage: Codable, Sendable, Hashable {
    /// First, once: who this is
    case hello(device: DeviceInfo)
    /// From the device making the sound, every few seconds and at once on a change
    case state(State)
    case ping

    private enum CodingKeys: String, CodingKey { case type, device }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let tag = try c.decode(String.self, forKey: .type)
        switch tag {
        case "hello": self = .hello(device: try c.decode(DeviceInfo.self, forKey: .device))
        case "state": self = .state(try State(from: decoder))
        case "ping": self = .ping
        default: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown type \(tag)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .hello(let value):
            try c.encode("hello", forKey: .type)
            try c.encode(value, forKey: .device)
        case .state(let value):
            try c.encode("state", forKey: .type)
            try value.encode(to: encoder)
        case .ping: try c.encode("ping", forKey: .type)
        }
    }

    public struct State: Codable, Sendable, Hashable {
        /// The queue entry it is on. Null: it has nothing playing.
        public var entryId: String?
        public var positionMs: Int
        public var playing: Bool
        /// The session's controlSeq the device has acted on. A report from before the latest command is ignored.
        public var controlSeq: Int?

        public init(entryId: String?, positionMs: Int, playing: Bool, controlSeq: Int? = nil) {
            self.entryId = entryId
            self.positionMs = positionMs
            self.playing = playing
            self.controlSeq = controlSeq
        }

        private enum CodingKeys: String, CodingKey { case entryId, positionMs, playing, controlSeq }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(self.entryId, forKey: .entryId)
            try c.encode(self.positionMs, forKey: .positionMs)
            try c.encode(self.playing, forKey: .playing)
            try c.encodeIfPresent(self.controlSeq, forKey: .controlSeq)
        }
    }
}

public struct DeviceInfo: Codable, Sendable, Hashable, Identifiable {
    /// Made up by the device once and kept
    public var id: String
    public var name: String
    public var kind: Kind
    /// False for a remote control that makes no sound itself
    public var canPlay: Bool

    public init(id: String, name: String, kind: Kind, canPlay: Bool) {
        self.id = id
        self.name = name
        self.kind = kind
        self.canPlay = canPlay
    }

    public enum Kind: OpenStringEnum {
        case web
        case phone
        case desktop
        case tv
        case speaker
        case service
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.web, .phone, .desktop, .tv, .speaker, .service]

        public init(rawValue: String) {
            switch rawValue {
            case "web": self = .web
            case "phone": self = .phone
            case "desktop": self = .desktop
            case "tv": self = .tv
            case "speaker": self = .speaker
            case "service": self = .service
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .web: "web"
            case .phone: "phone"
            case .desktop: "desktop"
            case .tv: "tv"
            case .speaker: "speaker"
            case .service: "service"
            case .unknown(let value): value
            }
        }
    }
}

public struct ConnectedDevice: Codable, Sendable, Hashable, Identifiable {
    /// Made up by the device once and kept
    public var id: String
    public var name: String
    public var kind: DeviceInfo.Kind
    /// False for a remote control that makes no sound itself
    public var canPlay: Bool
    public var active: Bool
    /// For a device the server plays on itself (a network speaker): what it is, "Sonos One"
    public var model: String?
    /// For such a device: its volume, set with setDeviceVolume. Null: it has none to set.
    public var volume: Int?

    public init(
        id: String,
        name: String,
        kind: DeviceInfo.Kind,
        canPlay: Bool,
        active: Bool,
        model: String? = nil,
        volume: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.canPlay = canPlay
        self.active = active
        self.model = model
        self.volume = volume
    }
}

public struct PlayContext: Codable, Sendable, Hashable {
    public var kind: Kind
    /// For radio: "<seed kind>:<seed id>"
    public var id: String?
    public var name: String?

    public init(kind: Kind, id: String?, name: String?) {
        self.kind = kind
        self.id = id
        self.name = name
    }

    public enum Kind: OpenStringEnum {
        case album
        case playlist
        case artist
        case liked
        case library
        case tracks
        case radio
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.album, .playlist, .artist, .liked, .library, .tracks, .radio]

        public init(rawValue: String) {
            switch rawValue {
            case "album": self = .album
            case "playlist": self = .playlist
            case "artist": self = .artist
            case "liked": self = .liked
            case "library": self = .library
            case "tracks": self = .tracks
            case "radio": self = .radio
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .album: "album"
            case .playlist: "playlist"
            case .artist: "artist"
            case .liked: "liked"
            case .library: "library"
            case .tracks: "tracks"
            case .radio: "radio"
            case .unknown(let value): value
            }
        }
    }
}

public struct QueueEntry: Codable, Sendable, Hashable, Identifiable {
    /// This place in the queue. A song can be in the queue twice.
    public var id: String
    /// context: part of what was picked. next: put in by "Play next". queue: "Add to queue". autoplay: added so the music does not stop. recommended: mixed in by smart shuffle.
    public var origin: Origin
    public var track: Track

    public init(id: String, origin: Origin, track: Track) {
        self.id = id
        self.origin = origin
        self.track = track
    }

    /// context: part of what was picked. next: put in by "Play next". queue: "Add to queue". autoplay: added so the music does not stop. recommended: mixed in by smart shuffle.
    public enum Origin: OpenStringEnum {
        case context
        case next
        case queue
        case autoplay
        case recommended
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Origin] = [.context, .next, .queue, .autoplay, .recommended]

        public init(rawValue: String) {
            switch rawValue {
            case "context": self = .context
            case "next": self = .next
            case "queue": self = .queue
            case "autoplay": self = .autoplay
            case "recommended": self = .recommended
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .context: "context"
            case .next: "next"
            case .queue: "queue"
            case .autoplay: "autoplay"
            case .recommended: "recommended"
            case .unknown(let value): value
            }
        }
    }
}

public enum SessionServerMessage: Codable, Sendable, Hashable {
    /// Sent after hello and whenever the session changes
    case session(Session)
    case devices([ConnectedDevice])
    /// Something else of the account's changed (likes, playlists, ...): read it again. changeId is the x-change-id of the request that did it.
    case change(Change)
    case pong(serverTime: Timestamp)
    case error(message: String)
    /// A kind this version of the app does not know: the value of `type` as the server sent it.
    case unknown(String)

    private enum CodingKeys: String, CodingKey { case type, session, devices, serverTime, message }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let tag = try c.decode(String.self, forKey: .type)
        switch tag {
        case "session": self = .session(try c.decode(Session.self, forKey: .session))
        case "devices": self = .devices(try c.decode([ConnectedDevice].self, forKey: .devices))
        case "change": self = .change(try Change(from: decoder))
        case "pong": self = .pong(serverTime: try c.decode(Timestamp.self, forKey: .serverTime))
        case "error": self = .error(message: try c.decode(String.self, forKey: .message))
        default: self = .unknown(tag)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .session(let value):
            try c.encode("session", forKey: .type)
            try c.encode(value, forKey: .session)
        case .devices(let value):
            try c.encode("devices", forKey: .type)
            try c.encode(value, forKey: .devices)
        case .change(let value):
            try c.encode("change", forKey: .type)
            try value.encode(to: encoder)
        case .pong(let value):
            try c.encode("pong", forKey: .type)
            try c.encode(value, forKey: .serverTime)
        case .error(let value):
            try c.encode("error", forKey: .type)
            try c.encode(value, forKey: .message)
        case .unknown(let tag): try c.encode(tag, forKey: .type)
        }
    }

    public struct Change: Codable, Sendable, Hashable {
        public var topic: String
        public var changeId: String?

        public init(topic: String, changeId: String?) {
            self.topic = topic
            self.changeId = changeId
        }
    }
}

public struct Session: Codable, Sendable, Hashable {
    /// Goes up with every change. A device ignores a session older than the one it has.
    public var rev: Int
    public var playing: Bool
    /// Where the current song was at `at`. While playing, it is now at positionMs + (now - at).
    public var positionMs: Int
    public var at: Timestamp
    public var serverTime: Timestamp
    /// Goes up when anyone but the playing device moves the playback (seek, next, pause, transfer). The playing device obeys the session when this changes; otherwise its own position is the truth.
    public var controlSeq: Int
    public var `repeat`: Repeat
    /// smart: shuffled, with a recommendation mixed in after every third song
    public var shuffle: Shuffle
    public var context: PlayContext?
    /// The sleep timer. The playing device stops by itself when it is due.
    public var sleep: Sleep?
    /// The device making the sound
    public var device: OutputDevice?
    public var current: QueueEntry?
    /// The songs after the current one, enough for a device to keep playing by itself for a while
    public var upNext: [QueueEntry]
    /// Entries in the whole queue
    public var length: Int
    /// The current entry's position in the whole queue, -1 when there is none
    public var index: Int

    public init(
        rev: Int,
        playing: Bool,
        positionMs: Int,
        at: Timestamp,
        serverTime: Timestamp,
        controlSeq: Int,
        `repeat`: Repeat,
        shuffle: Shuffle,
        context: PlayContext?,
        sleep: Sleep?,
        device: OutputDevice?,
        current: QueueEntry?,
        upNext: [QueueEntry],
        length: Int,
        index: Int
    ) {
        self.rev = rev
        self.playing = playing
        self.positionMs = positionMs
        self.at = at
        self.serverTime = serverTime
        self.controlSeq = controlSeq
        self.`repeat` = `repeat`
        self.shuffle = shuffle
        self.context = context
        self.sleep = sleep
        self.device = device
        self.current = current
        self.upNext = upNext
        self.length = length
        self.index = index
    }

    public enum Repeat: OpenStringEnum {
        case off
        case all
        case one
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Repeat] = [.off, .all, .one]

        public init(rawValue: String) {
            switch rawValue {
            case "off": self = .off
            case "all": self = .all
            case "one": self = .one
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .off: "off"
            case .all: "all"
            case .one: "one"
            case .unknown(let value): value
            }
        }
    }

    /// smart: shuffled, with a recommendation mixed in after every third song
    public enum Shuffle: OpenStringEnum {
        case off
        case on
        case smart
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Shuffle] = [.off, .on, .smart]

        public init(rawValue: String) {
            switch rawValue {
            case "off": self = .off
            case "on": self = .on
            case "smart": self = .smart
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .off: "off"
            case .on: "on"
            case .smart: "smart"
            case .unknown(let value): value
            }
        }
    }

    public enum Sleep: Codable, Sendable, Hashable {
        case at(Timestamp)
        case afterCurrent
        /// A shape this version of the app does not know, as the server sent it.
        case unknown(JSONValue)

        private enum CodingKeys: String, CodingKey { case at, afterCurrent }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            if c.contains(.at) {
                self = .at(try c.decode(Timestamp.self, forKey: .at))
            } else if c.contains(.afterCurrent) {
                self = .afterCurrent
            } else {
                self = .unknown(try JSONValue(from: decoder))
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .at(let value): try c.encode(value.rounded(), forKey: .at)
            case .afterCurrent: try c.encode(true, forKey: .afterCurrent)
            case .unknown(let value): try value.encode(to: encoder)
            }
        }
    }
}

public struct OutputDevice: Codable, Sendable, Hashable, Identifiable {
    /// Made up by the device once and kept
    public var id: String
    public var name: String
    public var kind: DeviceInfo.Kind
    /// False for a remote control that makes no sound itself
    public var canPlay: Bool
    public var online: Bool

    public init(id: String, name: String, kind: DeviceInfo.Kind, canPlay: Bool, online: Bool) {
        self.id = id
        self.name = name
        self.kind = kind
        self.canPlay = canPlay
        self.online = online
    }
}

public struct GetSessionQueueQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 200.
    public var limit: Int?

    public init(offset: Int? = nil, limit: Int? = nil) {
        self.offset = offset
        self.limit = limit
    }
}

public struct GetSessionQueueResponse: Codable, Sendable, Hashable {
    public var items: [QueueEntry]
    public var total: Int
    public var index: Int

    public init(items: [QueueEntry], total: Int, index: Int) {
        self.items = items
        self.total = total
        self.index = index
    }
}

public struct SetDeviceVolumeParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetDeviceVolumeBody: Codable, Sendable, Hashable {
    public var level: Int

    public init(level: Int) {
        self.level = level
    }
}

public struct PlayBody: Codable, Sendable, Hashable {
    public var source: Source
    /// The song to start at. Default: the first, or any when shuffling.
    public var startTrackId: String?
    /// The position to start at, when a song is in the source twice
    public var startIndex: Int?
    /// Default: as the session is set. True keeps smart shuffle if that was on.
    public var shuffle: Bool?
    /// Where to play. Default: the device the session is on, if it is connected; else the device asking (x-device-id).
    public var deviceId: String?

    public init(
        source: Source,
        startTrackId: String? = nil,
        startIndex: Int? = nil,
        shuffle: Bool? = nil,
        deviceId: String? = nil
    ) {
        self.source = source
        self.startTrackId = startTrackId
        self.startIndex = startIndex
        self.shuffle = shuffle
        self.deviceId = deviceId
    }

    public enum Source: Codable, Sendable, Hashable {
        case album(id: String)
        case playlist(id: String)
        case artist(id: String)
        case liked
        /// Shuffle All: a random pick from the whole library, topped up as it plays
        case library
        case radio(Radio)
        case tracks(Tracks)

        private enum CodingKeys: String, CodingKey { case kind, id }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let tag = try c.decode(String.self, forKey: .kind)
            switch tag {
            case "album": self = .album(id: try c.decode(String.self, forKey: .id))
            case "playlist": self = .playlist(id: try c.decode(String.self, forKey: .id))
            case "artist": self = .artist(id: try c.decode(String.self, forKey: .id))
            case "liked": self = .liked
            case "library": self = .library
            case "radio": self = .radio(try Radio(from: decoder))
            case "tracks": self = .tracks(try Tracks(from: decoder))
            default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown kind \(tag)")
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .album(let value):
                try c.encode("album", forKey: .kind)
                try c.encode(value, forKey: .id)
            case .playlist(let value):
                try c.encode("playlist", forKey: .kind)
                try c.encode(value, forKey: .id)
            case .artist(let value):
                try c.encode("artist", forKey: .kind)
                try c.encode(value, forKey: .id)
            case .liked: try c.encode("liked", forKey: .kind)
            case .library: try c.encode("library", forKey: .kind)
            case .radio(let value):
                try c.encode("radio", forKey: .kind)
                try value.encode(to: encoder)
            case .tracks(let value):
                try c.encode("tracks", forKey: .kind)
                try value.encode(to: encoder)
            }
        }

        public struct Radio: Codable, Sendable, Hashable {
            public var seed: RadioSeed
            /// Put the station together anew
            public var fresh: Bool?

            public init(seed: RadioSeed, fresh: Bool? = nil) {
                self.seed = seed
                self.fresh = fresh
            }
        }

        public struct Tracks: Codable, Sendable, Hashable {
            public var ids: [String]
            public var name: String?

            public init(ids: [String], name: String? = nil) {
                self.ids = ids
                self.name = name
            }
        }
    }
}

public struct SeekBody: Codable, Sendable, Hashable {
    public var positionMs: Int

    public init(positionMs: Int) {
        self.positionMs = positionMs
    }
}

public struct SetRepeatBody: Codable, Sendable, Hashable {
    public var `repeat`: Session.Repeat

    public init(`repeat`: Session.Repeat) {
        self.`repeat` = `repeat`
    }
}

public struct SetShuffleBody: Codable, Sendable, Hashable {
    public var shuffle: Session.Shuffle

    public init(shuffle: Session.Shuffle) {
        self.shuffle = shuffle
    }
}

public struct TransferPlaybackBody: Codable, Sendable, Hashable {
    public var deviceId: String
    /// Default: keep playing if it was
    public var play: Bool?

    public init(deviceId: String, play: Bool? = nil) {
        self.deviceId = deviceId
        self.play = play
    }
}

public struct SetSleepTimerBody: Codable, Sendable, Hashable {
    public var sleep: Session.Sleep?

    public init(sleep: Session.Sleep?) {
        self.sleep = sleep
    }

    private enum CodingKeys: String, CodingKey { case sleep }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.sleep, forKey: .sleep)
    }
}

public struct AddToQueueBody: Codable, Sendable, Hashable {
    public var trackIds: [String]
    /// Default: "end".
    public var `where`: Where?

    public init(trackIds: [String], `where`: Where? = nil) {
        self.trackIds = trackIds
        self.`where` = `where`
    }

    public enum Where: OpenStringEnum {
        case next
        case end
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Where] = [.next, .end]

        public init(rawValue: String) {
            switch rawValue {
            case "next": self = .next
            case "end": self = .end
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .next: "next"
            case .end: "end"
            case .unknown(let value): value
            }
        }
    }
}

public struct AddToQueueResponse: Codable, Sendable, Hashable {
    public var session: Session
    /// The places made, for undo
    public var entryIds: [String]

    public init(session: Session, entryIds: [String]) {
        self.session = session
        self.entryIds = entryIds
    }
}

public struct RemoveFromQueueBody: Codable, Sendable, Hashable {
    public var entryIds: [String]

    public init(entryIds: [String]) {
        self.entryIds = entryIds
    }
}

public struct RestoreToQueueBody: Codable, Sendable, Hashable {
    public var entryId: String
    public var trackId: String
    public var index: Int

    public init(entryId: String, trackId: String, index: Int) {
        self.entryId = entryId
        self.trackId = trackId
        self.index = index
    }
}

public struct MoveInQueueParams: Codable, Sendable, Hashable {
    public var entryId: String

    public init(entryId: String) {
        self.entryId = entryId
    }
}

public struct MoveInQueueBody: Codable, Sendable, Hashable {
    public var to: To

    public init(to: To) {
        self.to = to
    }

    public enum To: Codable, Sendable, Hashable {
        case int(Int)
        case next

        public init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let value = try? c.decode(Int.self) {
                self = .int(value)
            } else if let value = try? c.decode(String.self) {
                switch value {
                case "next": self = .next
                default: throw DecodingError.dataCorruptedError(in: c, debugDescription: "Unknown To \(value)")
                }
            } else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "Not a To")
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            switch self {
            case .int(let value): try c.encode(value)
            case .next: try c.encode("next")
            }
        }
    }
}

public struct PlayQueueEntryParams: Codable, Sendable, Hashable {
    public var entryId: String

    public init(entryId: String) {
        self.entryId = entryId
    }
}

public struct ReportPlaybackBody: Codable, Sendable, Hashable {
    public var device: DeviceInfo
    /// The queue entry it is on. Null: it has nothing playing.
    public var entryId: String?
    public var positionMs: Int
    public var playing: Bool
    /// The session's controlSeq the device has acted on. A report from before the latest command is ignored.
    public var controlSeq: Int?

    public init(device: DeviceInfo, entryId: String?, positionMs: Int, playing: Bool, controlSeq: Int? = nil) {
        self.device = device
        self.entryId = entryId
        self.positionMs = positionMs
        self.playing = playing
        self.controlSeq = controlSeq
    }

    private enum CodingKeys: String, CodingKey { case device, entryId, positionMs, playing, controlSeq }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.device, forKey: .device)
        try c.encode(self.entryId, forKey: .entryId)
        try c.encode(self.positionMs, forKey: .positionMs)
        try c.encode(self.playing, forKey: .playing)
        try c.encodeIfPresent(self.controlSeq, forKey: .controlSeq)
    }
}

extension Routes {
    /// What is playing, where, and what comes next
    ///
    /// `GET /session`, signed in
    public static let session = Route<NoValue, NoValue, NoValue, Session>(
        id: "getSession", method: .get, path: "/session", access: .user)

    /// The whole queue, history included, a page at a time
    ///
    /// `GET /session/queue`, signed in
    public static let sessionQueue = Route<NoValue, GetSessionQueueQuery, NoValue, GetSessionQueueResponse>(
        id: "getSessionQueue", method: .get, path: "/session/queue", access: .user)

    /// The account's devices that are connected now
    ///
    /// `GET /session/devices`, signed in
    public static let sessionDevices = Route<NoValue, NoValue, NoValue, [ConnectedDevice]>(
        id: "listSessionDevices", method: .get, path: "/session/devices", access: .user)

    /// Set the volume of a device the server plays on itself (a network speaker)
    ///
    /// `POST /session/devices/:id/volume`, signed in
    public static let setDeviceVolume = Route<SetDeviceVolumeParams, NoValue, SetDeviceVolumeBody, [ConnectedDevice]>(
        id: "setDeviceVolume", method: .post, path: "/session/devices/:id/volume", access: .user)

    /// Play something new: an album, a playlist, an artist, liked songs, the whole library shuffled, or a list of songs
    ///
    /// `POST /session/play`, signed in
    public static let play = Route<NoValue, NoValue, PlayBody, Session>(
        id: "play", method: .post, path: "/session/play", access: .user)

    /// Pause
    ///
    /// `POST /session/pause`, signed in
    public static let pause = Route<NoValue, NoValue, NoValue, Session>(
        id: "pause", method: .post, path: "/session/pause", access: .user)

    /// Carry on playing. With no device playing, the device asking takes over.
    ///
    /// `POST /session/resume`, signed in
    public static let resume = Route<NoValue, NoValue, NoValue, Session>(
        id: "resume", method: .post, path: "/session/resume", access: .user)

    /// The next song
    ///
    /// `POST /session/next`, signed in
    public static let next = Route<NoValue, NoValue, NoValue, Session>(
        id: "next", method: .post, path: "/session/next", access: .user)

    /// Back to the start of the song, or to the song before when already near its start
    ///
    /// `POST /session/previous`, signed in
    public static let previous = Route<NoValue, NoValue, NoValue, Session>(
        id: "previous", method: .post, path: "/session/previous", access: .user)

    /// Jump to a position in the current song
    ///
    /// `POST /session/seek`, signed in
    public static let seek = Route<NoValue, NoValue, SeekBody, Session>(
        id: "seek", method: .post, path: "/session/seek", access: .user)

    /// Repeat: off, the whole queue, or the one song
    ///
    /// `POST /session/repeat`, signed in
    public static let setRepeat = Route<NoValue, NoValue, SetRepeatBody, Session>(
        id: "setRepeat", method: .post, path: "/session/repeat", access: .user)

    /// Shuffle what is coming up, put it back in order, or smart shuffle (shuffled, with recommendations mixed in; turning that off takes them out again). "Play next" songs stay next either way.
    ///
    /// `POST /session/shuffle`, signed in
    public static let setShuffle = Route<NoValue, NoValue, SetShuffleBody, Session>(
        id: "setShuffle", method: .post, path: "/session/shuffle", access: .user)

    /// Move the sound to another device. It carries on from the same place.
    ///
    /// `POST /session/transfer`, signed in
    public static let transfer = Route<NoValue, NoValue, TransferPlaybackBody, Session>(
        id: "transferPlayback", method: .post, path: "/session/transfer", access: .user)

    /// Set or clear the sleep timer
    ///
    /// `POST /session/sleep`, signed in
    public static let setSleep = Route<NoValue, NoValue, SetSleepTimerBody, Session>(
        id: "setSleepTimer", method: .post, path: "/session/sleep", access: .user)

    /// "Play next" (after the current song and earlier "Play next" songs) or "Add to queue" (the end). On an empty queue nothing starts playing.
    ///
    /// `POST /session/queue`, signed in
    public static let queueAdd = Route<NoValue, NoValue, AddToQueueBody, AddToQueueResponse>(
        id: "addToQueue", method: .post, path: "/session/queue", access: .user)

    /// Take entries out. Removing the current song moves on to the next; with none after it, playback stops and the queue is emptied.
    ///
    /// `POST /session/queue/remove`, signed in
    public static let queueRemove = Route<NoValue, NoValue, RemoveFromQueueBody, Session>(
        id: "removeFromQueue", method: .post, path: "/session/queue/remove", access: .user)

    /// Put a removed entry back where it was (undo)
    ///
    /// `POST /session/queue/restore`, signed in
    public static let queueRestore = Route<NoValue, NoValue, RestoreToQueueBody, Session>(
        id: "restoreToQueue", method: .post, path: "/session/queue/restore", access: .user)

    /// Remove everything that is coming up
    ///
    /// `POST /session/queue/clear`, signed in
    public static let queueClear = Route<NoValue, NoValue, NoValue, Session>(
        id: "clearQueue", method: .post, path: "/session/queue/clear", access: .user)

    /// Move an entry to a position in the queue, or to where "Play next" puts things
    ///
    /// `POST /session/queue/:entryId/move`, signed in
    public static let queueMove = Route<MoveInQueueParams, NoValue, MoveInQueueBody, Session>(
        id: "moveInQueue", method: .post, path: "/session/queue/:entryId/move", access: .user)

    /// "Play now" on an entry. What was before it stays as history.
    ///
    /// `POST /session/queue/:entryId/play`, signed in
    public static let queuePlay = Route<PlayQueueEntryParams, NoValue, NoValue, Session>(
        id: "playQueueEntry", method: .post, path: "/session/queue/:entryId/play", access: .user)

    /// From the device making the sound: what it is playing and where. The same as the "state" message of the live connection, for when that is not open. For what is playing and where, the device that makes the sound is right.
    ///
    /// `POST /session/report`, signed in
    public static let reportPlayback = Route<NoValue, NoValue, ReportPlaybackBody, Session>(
        id: "reportPlayback", method: .post, path: "/session/report", access: .user)
}

// MARK: - shares.ts

public struct PublicShare: Codable, Sendable, Hashable {
    public var kind: Kind
    public var title: String
    public var subtitle: String?
    public var art: String?
    public var description: String
    /// Null when the owner chose not to be named
    public var sharedBy: String?
    public var expiresAt: Timestamp
    public var allowDownload: Bool
    public var allowOriginal: Bool
    public var tracks: [Track]

    public init(
        kind: Kind,
        title: String,
        subtitle: String?,
        art: String?,
        description: String,
        sharedBy: String?,
        expiresAt: Timestamp,
        allowDownload: Bool,
        allowOriginal: Bool,
        tracks: [Track]
    ) {
        self.kind = kind
        self.title = title
        self.subtitle = subtitle
        self.art = art
        self.description = description
        self.sharedBy = sharedBy
        self.expiresAt = expiresAt
        self.allowDownload = allowDownload
        self.allowOriginal = allowOriginal
        self.tracks = tracks
    }

    public enum Kind: OpenStringEnum {
        case track
        case album
        case playlist
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Kind] = [.track, .album, .playlist]

        public init(rawValue: String) {
            switch rawValue {
            case "track": self = .track
            case "album": self = .album
            case "playlist": self = .playlist
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .track: "track"
            case .album: "album"
            case .playlist: "playlist"
            case .unknown(let value): value
            }
        }
    }
}

public struct Share: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    /// The link to hand out. A full address when the server knows its public address (PUBLIC_URL), else a path.
    public var url: String
    public var token: String
    public var kind: PublicShare.Kind
    public var itemId: String
    /// What is shared. Null: it is no longer in the library; the link shows nothing.
    public var title: String?
    public var subtitle: String?
    public var art: String?
    public var description: String
    public var createdAt: Timestamp
    public var expiresAt: Timestamp
    public var allowDownload: Bool
    /// Visitors may stream the untouched lossless file, not only a compressed copy
    public var allowOriginal: Bool
    public var hasPassword: Bool
    public var maxPlays: Int?
    public var playCount: Int
    public var viewCount: Int
    public var lastAccessedAt: Timestamp?
    public var owner: Owner

    public init(
        id: String,
        url: String,
        token: String,
        kind: PublicShare.Kind,
        itemId: String,
        title: String?,
        subtitle: String?,
        art: String?,
        description: String,
        createdAt: Timestamp,
        expiresAt: Timestamp,
        allowDownload: Bool,
        allowOriginal: Bool,
        hasPassword: Bool,
        maxPlays: Int?,
        playCount: Int,
        viewCount: Int,
        lastAccessedAt: Timestamp?,
        owner: Owner
    ) {
        self.id = id
        self.url = url
        self.token = token
        self.kind = kind
        self.itemId = itemId
        self.title = title
        self.subtitle = subtitle
        self.art = art
        self.description = description
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.allowDownload = allowDownload
        self.allowOriginal = allowOriginal
        self.hasPassword = hasPassword
        self.maxPlays = maxPlays
        self.playCount = playCount
        self.viewCount = viewCount
        self.lastAccessedAt = lastAccessedAt
        self.owner = owner
    }

    public struct Owner: Codable, Sendable, Hashable, Identifiable {
        public var id: String
        public var name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }
}

public struct CreateShareBody: Codable, Sendable, Hashable {
    public var kind: PublicShare.Kind
    public var itemId: String
    public var description: String?
    /// Default: in the days set in the account setting shareDefaults.expiryDays, else 7
    public var expiresAt: Timestamp?
    public var allowDownload: Bool?
    public var allowOriginal: Bool?
    /// Empty or null: no password
    /// Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.
    public var password: String??
    /// Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.
    public var maxPlays: Int??

    public init(
        kind: PublicShare.Kind,
        itemId: String,
        description: String? = nil,
        expiresAt: Timestamp? = nil,
        allowDownload: Bool? = nil,
        allowOriginal: Bool? = nil,
        password: String?? = nil,
        maxPlays: Int?? = nil
    ) {
        self.kind = kind
        self.itemId = itemId
        self.description = description
        self.expiresAt = expiresAt
        self.allowDownload = allowDownload
        self.allowOriginal = allowOriginal
        self.password = password
        self.maxPlays = maxPlays
    }

    private enum CodingKeys: String, CodingKey { case kind, itemId, description, expiresAt, allowDownload, allowOriginal, password, maxPlays }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.kind = try c.decode(PublicShare.Kind.self, forKey: .kind)
        self.itemId = try c.decode(String.self, forKey: .itemId)
        self.description = try c.decodeIfPresent(String.self, forKey: .description)
        self.expiresAt = try c.decodeIfPresent(Timestamp.self, forKey: .expiresAt)
        self.allowDownload = try c.decodeIfPresent(Bool.self, forKey: .allowDownload)
        self.allowOriginal = try c.decodeIfPresent(Bool.self, forKey: .allowOriginal)
        self.password = c.contains(.password) ? .some(try c.decodeIfPresent(String.self, forKey: .password)) : nil
        self.maxPlays = c.contains(.maxPlays) ? .some(try c.decodeIfPresent(Int.self, forKey: .maxPlays)) : nil
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.kind, forKey: .kind)
        try c.encode(self.itemId, forKey: .itemId)
        try c.encodeIfPresent(self.description, forKey: .description)
        try c.encodeIfPresent(self.expiresAt?.rounded(), forKey: .expiresAt)
        try c.encodeIfPresent(self.allowDownload, forKey: .allowDownload)
        try c.encodeIfPresent(self.allowOriginal, forKey: .allowOriginal)
        if let present = self.password { try c.encode(present, forKey: .password) }
        if let present = self.maxPlays { try c.encode(present, forKey: .maxPlays) }
    }
}

public struct UpdateShareParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct UpdateShareBody: Codable, Sendable, Hashable {
    public var description: String?
    /// Default: in the days set in the account setting shareDefaults.expiryDays, else 7
    public var expiresAt: Timestamp?
    public var allowDownload: Bool?
    public var allowOriginal: Bool?
    /// Empty or null: no password
    /// Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.
    public var password: String??
    /// Sent as it is: `nil` leaves the key out, `.some(nil)` sends null.
    public var maxPlays: Int??

    public init(
        description: String? = nil,
        expiresAt: Timestamp? = nil,
        allowDownload: Bool? = nil,
        allowOriginal: Bool? = nil,
        password: String?? = nil,
        maxPlays: Int?? = nil
    ) {
        self.description = description
        self.expiresAt = expiresAt
        self.allowDownload = allowDownload
        self.allowOriginal = allowOriginal
        self.password = password
        self.maxPlays = maxPlays
    }

    private enum CodingKeys: String, CodingKey { case description, expiresAt, allowDownload, allowOriginal, password, maxPlays }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.description = try c.decodeIfPresent(String.self, forKey: .description)
        self.expiresAt = try c.decodeIfPresent(Timestamp.self, forKey: .expiresAt)
        self.allowDownload = try c.decodeIfPresent(Bool.self, forKey: .allowDownload)
        self.allowOriginal = try c.decodeIfPresent(Bool.self, forKey: .allowOriginal)
        self.password = c.contains(.password) ? .some(try c.decodeIfPresent(String.self, forKey: .password)) : nil
        self.maxPlays = c.contains(.maxPlays) ? .some(try c.decodeIfPresent(Int.self, forKey: .maxPlays)) : nil
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.description, forKey: .description)
        try c.encodeIfPresent(self.expiresAt?.rounded(), forKey: .expiresAt)
        try c.encodeIfPresent(self.allowDownload, forKey: .allowDownload)
        try c.encodeIfPresent(self.allowOriginal, forKey: .allowOriginal)
        if let present = self.password { try c.encode(present, forKey: .password) }
        if let present = self.maxPlays { try c.encode(present, forKey: .maxPlays) }
    }
}

public struct DeleteShareParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ListAllSharesQuery: Codable, Sendable, Hashable {
    public var userId: String?
    public var kind: PublicShare.Kind?

    public init(userId: String? = nil, kind: PublicShare.Kind? = nil) {
        self.userId = userId
        self.kind = kind
    }
}

public struct GetPublicShareParams: Codable, Sendable, Hashable {
    public var token: String

    public init(token: String) {
        self.token = token
    }
}

public struct UnlockPublicShareParams: Codable, Sendable, Hashable {
    public var token: String

    public init(token: String) {
        self.token = token
    }
}

public struct UnlockPublicShareBody: Codable, Sendable, Hashable {
    public var password: String

    public init(password: String) {
        self.password = password
    }
}

public struct GetPublicShareLyricsParams: Codable, Sendable, Hashable {
    public var token: String
    public var trackId: String

    public init(token: String, trackId: String) {
        self.token = token
        self.trackId = trackId
    }
}

public struct GetPublicShareLinksParams: Codable, Sendable, Hashable {
    public var token: String
    public var trackId: String

    public init(token: String, trackId: String) {
        self.token = token
        self.trackId = trackId
    }
}

public struct GetPublicShareLinksResponseValue: Codable, Sendable, Hashable {
    public var track: String
    public var album: String

    public init(track: String, album: String) {
        self.track = track
        self.album = album
    }
}

public struct PlayPublicShareParams: Codable, Sendable, Hashable {
    public var token: String
    public var trackId: String

    public init(token: String, trackId: String) {
        self.token = token
        self.trackId = trackId
    }
}

public struct PlayPublicShareResponse: Codable, Sendable, Hashable {
    public var stream: String
    /// The untouched file, when the link allows it and it differs
    public var original: String?

    public init(stream: String, original: String?) {
        self.stream = stream
        self.original = original
    }
}

public struct StreamPublicShareParams: Codable, Sendable, Hashable {
    public var token: String
    public var trackId: String

    public init(token: String, trackId: String) {
        self.token = token
        self.trackId = trackId
    }
}

public struct StreamPublicShareQuery: Codable, Sendable, Hashable {
    public var play: String
    /// Default: "0".
    public var original: Original?

    public init(play: String, original: Original? = nil) {
        self.play = play
        self.original = original
    }

    public enum Original: OpenStringEnum {
        case _0
        case _1
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Original] = [._0, ._1]

        public init(rawValue: String) {
            switch rawValue {
            case "0": self = ._0
            case "1": self = ._1
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case ._0: "0"
            case ._1: "1"
            case .unknown(let value): value
            }
        }
    }
}

public struct DownloadPublicShareTrackParams: Codable, Sendable, Hashable {
    public var token: String
    public var trackId: String

    public init(token: String, trackId: String) {
        self.token = token
        self.trackId = trackId
    }
}

public struct DownloadPublicShareParams: Codable, Sendable, Hashable {
    public var token: String

    public init(token: String) {
        self.token = token
    }
}

extension Routes {
    /// Your public links, newest first
    ///
    /// `GET /shares`, signed in
    public static let shares = Route<NoValue, NoValue, NoValue, [Share]>(
        id: "listShares", method: .get, path: "/shares", access: .user)

    /// Make a public link to a song, an album or one of your playlists
    ///
    /// `POST /shares`, signed in
    public static let createShare = Route<NoValue, NoValue, CreateShareBody, Share>(
        id: "createShare", method: .post, path: "/shares", access: .user, changes: "shares")

    /// Change a link of yours (an admin: anyone's)
    ///
    /// `PATCH /shares/:id`, signed in
    public static let updateShare = Route<UpdateShareParams, NoValue, UpdateShareBody, Share>(
        id: "updateShare", method: .patch, path: "/shares/:id", access: .user, changes: "shares")

    /// End a link now. It stops working at once, also for anyone listening.
    ///
    /// `DELETE /shares/:id`, signed in
    public static let deleteShare = Route<DeleteShareParams, NoValue, NoValue, Ok>(
        id: "deleteShare", method: .delete, path: "/shares/:id", access: .user, changes: "shares")

    /// Every account's public links
    ///
    /// `GET /admin/shares`, admins only
    public static let allShares = Route<NoValue, ListAllSharesQuery, NoValue, [Share]>(
        id: "listAllShares", method: .get, path: "/admin/shares", access: .admin)

    /// What a link shares. 401 "password_required" when it has a password that was not given yet.
    ///
    /// `GET /public/shares/:token`, no sign-in
    public static let publicShare = Route<GetPublicShareParams, NoValue, NoValue, PublicShare>(
        id: "getPublicShare", method: .get, path: "/public/shares/:token", access: .`public`)

    /// Give the password of a link. Sets a cookie that opens the link for four hours.
    ///
    /// `POST /public/shares/:token/unlock`, no sign-in
    public static let unlockShare = Route<UnlockPublicShareParams, NoValue, UnlockPublicShareBody, Ok>(
        id: "unlockPublicShare", method: .post, path: "/public/shares/:token/unlock", access: .`public`)

    /// Lyrics of a shared song, when the server has them
    ///
    /// `GET /public/shares/:token/tracks/:trackId/lyrics`, no sign-in
    public static let publicShareLyrics = Route<GetPublicShareLyricsParams, NoValue, NoValue, Lyrics>(
        id: "getPublicShareLyrics", method: .get, path: "/public/shares/:token/tracks/:trackId/lyrics", access: .`public`)

    /// Where else to find a shared song: a search for it on the streaming services
    ///
    /// `GET /public/shares/:token/tracks/:trackId/links`, no sign-in
    public static let publicShareLinks = Route<GetPublicShareLinksParams, NoValue, NoValue, [String: GetPublicShareLinksResponseValue]>(
        id: "getPublicShareLinks", method: .get, path: "/public/shares/:token/tracks/:trackId/links", access: .`public`)

    /// A visitor presses play: counts as one play and gives the address to stream from
    ///
    /// `POST /public/shares/:token/tracks/:trackId/play`, no sign-in
    public static let publicSharePlay = Route<PlayPublicShareParams, NoValue, NoValue, PlayPublicShareResponse>(
        id: "playPublicShare", method: .post, path: "/public/shares/:token/tracks/:trackId/play", access: .`public`)

    /// The audio, for a play that was started. Seeking is supported.
    ///
    /// `GET /public/shares/:token/tracks/:trackId/stream`, no sign-in
    public static let publicShareStream = Route<StreamPublicShareParams, StreamPublicShareQuery, NoValue, Data>(
        id: "streamPublicShare", method: .get, path: "/public/shares/:token/tracks/:trackId/stream", access: .`public`, produces: "audio/*")

    /// A shared song as a file, when the link allows downloads
    ///
    /// `GET /public/shares/:token/tracks/:trackId/download`, no sign-in
    public static let publicShareDownload = Route<DownloadPublicShareTrackParams, NoValue, NoValue, Data>(
        id: "downloadPublicShareTrack", method: .get, path: "/public/shares/:token/tracks/:trackId/download", access: .`public`, produces: "audio/*")

    /// A shared album or playlist as one zip file, when the link allows downloads
    ///
    /// `GET /public/shares/:token/download`, no sign-in
    public static let publicShareZip = Route<DownloadPublicShareParams, NoValue, NoValue, Data>(
        id: "downloadPublicShare", method: .get, path: "/public/shares/:token/download", access: .`public`, produces: "application/zip")
}

// MARK: - system.ts

public struct GetServerResponse: Codable, Sendable, Hashable, Identifiable {
    /// The same for as long as the server keeps its data
    public var id: String
    public var name: String
    public var version: String
    /// Where its source code is
    public var source: String
    public var license: String

    public init(id: String, name: String, version: String, source: String, license: String) {
        self.id = id
        self.name = name
        self.version = version
        self.source = source
        self.license = license
    }
}

public struct GetCapabilitiesResponse: Codable, Sendable, Hashable {
    public var apiVersion: Int
    public var version: String
    public var features: [String]

    public init(apiVersion: Int, version: String, features: [String]) {
        self.apiVersion = apiVersion
        self.version = version
        self.features = features
    }
}

public struct GetServerAddressesResponse: Codable, Sendable, Hashable {
    /// Hex. Secret: proves to this account's app that an address is this server
    public var key: String
    /// On the home network, e.g. http://192.168.1.20:8096
    public var lan: String?
    /// https addresses it is reached at from outside
    public var `public`: [String]

    public init(key: String, lan: String?, `public`: [String]) {
        self.key = key
        self.lan = lan
        self.`public` = `public`
    }
}

public struct GetServerProofQuery: Codable, Sendable, Hashable {
    /// The account id
    public var u: String
    /// A random number the app makes up, hex
    public var n: String

    public init(u: String, n: String) {
        self.u = u
        self.n = n
    }
}

public struct GetServerProofResponse: Codable, Sendable, Hashable {
    public var proof: String

    public init(proof: String) {
        self.proof = proof
    }
}

public struct CheckConnectionResponse: Codable, Sendable, Hashable {
    /// Where the connection itself comes from
    public var peer: String?
    /// The forwarding headers that came with it
    public var headers: [String: String]
    /// Who the server takes the caller to be; null when it cannot tell
    public var client: String?
    public var https: Bool
    public var warnings: [Warning]

    public init(peer: String?, headers: [String: String], client: String?, https: Bool, warnings: [Warning]) {
        self.peer = peer
        self.headers = headers
        self.client = client
        self.https = https
        self.warnings = warnings
    }

    public struct Warning: Codable, Sendable, Hashable {
        public var code: Code
        public var message: String

        public init(code: Code, message: String) {
            self.code = code
            self.message = message
        }

        public enum Code: OpenStringEnum {
            case proxyNotTrusted
            case clientUnknown
            case clientIsProxy
            /// A value this version of the app does not know, as the server sent it.
            case unknown(String)

            public static let allCases: [Code] = [.proxyNotTrusted, .clientUnknown, .clientIsProxy]

            public init(rawValue: String) {
                switch rawValue {
                case "proxy_not_trusted": self = .proxyNotTrusted
                case "client_unknown": self = .clientUnknown
                case "client_is_proxy": self = .clientIsProxy
                default: self = .unknown(rawValue)
                }
            }

            public var rawValue: String {
                switch self {
                case .proxyNotTrusted: "proxy_not_trusted"
                case .clientUnknown: "client_unknown"
                case .clientIsProxy: "client_is_proxy"
                case .unknown(let value): value
                }
            }
        }
    }
}

public struct TrustedProxies: Codable, Sendable, Hashable {
    /// Addresses and networks, separated by commas ("10.0.0.2, 172.18.0.0/16"). Empty: there is no proxy
    public var proxies: String
    /// How many proxies in a row stand in front
    public var hops: Int
    /// The header the proxy writes the caller's address into
    public var header: Header

    public init(proxies: String, hops: Int, header: Header) {
        self.proxies = proxies
        self.hops = hops
        self.header = header
    }

    /// The header the proxy writes the caller's address into
    public enum Header: OpenStringEnum {
        case xForwardedFor
        case xRealIp
        case cfConnectingIp
        /// A value this version of the app does not know, as the server sent it.
        case unknown(String)

        public static let allCases: [Header] = [.xForwardedFor, .xRealIp, .cfConnectingIp]

        public init(rawValue: String) {
            switch rawValue {
            case "x-forwarded-for": self = .xForwardedFor
            case "x-real-ip": self = .xRealIp
            case "cf-connecting-ip": self = .cfConnectingIp
            default: self = .unknown(rawValue)
            }
        }

        public var rawValue: String {
            switch self {
            case .xForwardedFor: "x-forwarded-for"
            case .xRealIp: "x-real-ip"
            case .cfConnectingIp: "cf-connecting-ip"
            case .unknown(let value): value
            }
        }
    }
}

public struct SetTrustedProxiesBody: Codable, Sendable, Hashable {
    /// Addresses and networks, separated by commas ("10.0.0.2, 172.18.0.0/16"). Empty: there is no proxy
    public var proxies: String?
    /// How many proxies in a row stand in front
    public var hops: Int?
    /// The header the proxy writes the caller's address into
    public var header: TrustedProxies.Header?

    public init(proxies: String? = nil, hops: Int? = nil, header: TrustedProxies.Header? = nil) {
        self.proxies = proxies
        self.hops = hops
        self.header = header
    }
}

public struct SendReportBody: Codable, Sendable, Hashable {
    public var message: String
    /// Default: [].
    public var logs: [String]?
    public var info: [String: JSONValue]?

    public init(message: String, logs: [String]? = nil, info: [String: JSONValue]? = nil) {
        self.message = message
        self.logs = logs
        self.info = info
    }
}

public struct SendReportResponse: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ListReportsQuery: Codable, Sendable, Hashable {
    /// Default: 50.
    public var limit: Int?
    public var before: Int?

    public init(limit: Int? = nil, before: Int? = nil) {
        self.limit = limit
        self.before = before
    }
}

public struct Report: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var user: String
    public var device: String
    public var message: String
    public var logs: [String]
    public var info: JSONValue
    public var version: String
    public var createdAt: Int

    public init(
        id: String,
        user: String,
        device: String,
        message: String,
        logs: [String],
        info: JSONValue,
        version: String,
        createdAt: Int
    ) {
        self.id = id
        self.user = user
        self.device = device
        self.message = message
        self.logs = logs
        self.info = info
        self.version = version
        self.createdAt = createdAt
    }
}

public struct DeleteReportParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct DeleteReportResponse: Codable, Sendable, Hashable {
    /// Always true.
    public var ok: Bool

    public init(ok: Bool = true) {
        self.ok = ok
    }
}

public struct GetHealthResponse: Codable, Sendable, Hashable {
    /// Always true.
    public var ok: Bool
    public var version: String

    public init(ok: Bool = true, version: String) {
        self.ok = ok
        self.version = version
    }
}

extension Routes {
    /// What this server is
    ///
    /// `GET /server`, signed in
    public static let server = Route<NoValue, NoValue, NoValue, GetServerResponse>(
        id: "getServer", method: .get, path: "/server", access: .user)

    /// What this server can do, for apps that also talk to older or newer ones
    ///
    /// `GET /capabilities`, signed in
    public static let capabilities = Route<NoValue, NoValue, NoValue, GetCapabilitiesResponse>(
        id: "getCapabilities", method: .get, path: "/capabilities", access: .user)

    /// The addresses this server can be reached at, for an app to use the home one at home. Before trusting an address it has not used, the app asks GET /server/proof there and checks the answer with `key`.
    ///
    /// `GET /server/addresses`, signed in
    public static let addresses = Route<NoValue, NoValue, NoValue, GetServerAddressesResponse>(
        id: "getServerAddresses", method: .get, path: "/server/addresses", access: .user)

    /// Proof that this is the server an account belongs to: HMAC-SHA256 of the nonce with the account's key, hex. Answered only to callers on the home network, so that nobody can pass the question on through the internet address.
    ///
    /// `GET /server/proof`, no sign-in
    public static let proof = Route<NoValue, GetServerProofQuery, NoValue, GetServerProofResponse>(
        id: "getServerProof", method: .get, path: "/server/proof", access: .`public`)

    /// How this request reached the server, for setting up a reverse proxy: where it came from and who the server takes the caller to be
    ///
    /// `GET /admin/connection-check`, admins only
    public static let connectionCheck = Route<NoValue, NoValue, NoValue, CheckConnectionResponse>(
        id: "checkConnection", method: .get, path: "/admin/connection-check", access: .admin)

    /// The reverse proxies whose word about the caller's address is believed
    ///
    /// `GET /admin/trusted-proxies`, admins only
    public static let trustedProxies = Route<NoValue, NoValue, NoValue, TrustedProxies>(
        id: "getTrustedProxies", method: .get, path: "/admin/trusted-proxies", access: .admin)

    /// Change the trusted proxies. It holds from the next request on.
    ///
    /// `PUT /admin/trusted-proxies`, admins only
    public static let setTrustedProxies = Route<NoValue, NoValue, SetTrustedProxiesBody, TrustedProxies>(
        id: "setTrustedProxies", method: .put, path: "/admin/trusted-proxies", access: .admin)

    /// Report a problem to the people who run this server, with the app's recent log lines. Ten an hour.
    ///
    /// `POST /reports`, signed in
    public static let sendReport = Route<NoValue, NoValue, SendReportBody, SendReportResponse>(
        id: "sendReport", method: .post, path: "/reports", access: .user)

    /// Problem reports, newest first
    ///
    /// `GET /admin/reports`, admins only
    public static let reports = Route<NoValue, ListReportsQuery, NoValue, [Report]>(
        id: "listReports", method: .get, path: "/admin/reports", access: .admin)

    /// Delete a problem report
    ///
    /// `DELETE /admin/reports/:id`, admins only
    public static let deleteReport = Route<DeleteReportParams, NoValue, NoValue, DeleteReportResponse>(
        id: "deleteReport", method: .delete, path: "/admin/reports/:id", access: .admin)

    /// Is the server up
    ///
    /// `GET /health`, no sign-in
    public static let health = Route<NoValue, NoValue, NoValue, GetHealthResponse>(
        id: "getHealth", method: .get, path: "/health", access: .`public`)
}

// MARK: - tasks.ts

public enum TaskSetting: Codable, Sendable, Hashable {
    case select(Select)
    case number(Number)
    case toggle(Toggle)
    case text(Text)
    /// A kind this version of the app does not know: the value of `type` as the server sent it.
    case unknown(String)

    private enum CodingKeys: String, CodingKey { case type }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let tag = try c.decode(String.self, forKey: .type)
        switch tag {
        case "select": self = .select(try Select(from: decoder))
        case "number": self = .number(try Number(from: decoder))
        case "toggle": self = .toggle(try Toggle(from: decoder))
        case "text": self = .text(try Text(from: decoder))
        default: self = .unknown(tag)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .select(let value):
            try c.encode("select", forKey: .type)
            try value.encode(to: encoder)
        case .number(let value):
            try c.encode("number", forKey: .type)
            try value.encode(to: encoder)
        case .toggle(let value):
            try c.encode("toggle", forKey: .type)
            try value.encode(to: encoder)
        case .text(let value):
            try c.encode("text", forKey: .type)
            try value.encode(to: encoder)
        case .unknown(let tag): try c.encode(tag, forKey: .type)
        }
    }

    public struct Select: Codable, Sendable, Hashable {
        public var key: String
        public var label: String
        public var help: String?
        public var options: [Option]
        public var `default`: String
        public var value: String

        public init(
            key: String,
            label: String,
            help: String? = nil,
            options: [Option],
            `default`: String,
            value: String
        ) {
            self.key = key
            self.label = label
            self.help = help
            self.options = options
            self.`default` = `default`
            self.value = value
        }

        public struct Option: Codable, Sendable, Hashable {
            public var value: String
            public var label: String

            public init(value: String, label: String) {
                self.value = value
                self.label = label
            }
        }
    }

    public struct Number: Codable, Sendable, Hashable {
        public var key: String
        public var label: String
        public var help: String?
        public var min: Double
        public var max: Double
        public var unit: String?
        public var `default`: Double
        public var value: Double

        public init(
            key: String,
            label: String,
            help: String? = nil,
            min: Double,
            max: Double,
            unit: String? = nil,
            `default`: Double,
            value: Double
        ) {
            self.key = key
            self.label = label
            self.help = help
            self.min = min
            self.max = max
            self.unit = unit
            self.`default` = `default`
            self.value = value
        }
    }

    public struct Toggle: Codable, Sendable, Hashable {
        public var key: String
        public var label: String
        public var help: String?
        public var `default`: Bool
        public var value: Bool

        public init(key: String, label: String, help: String? = nil, `default`: Bool, value: Bool) {
            self.key = key
            self.label = label
            self.help = help
            self.`default` = `default`
            self.value = value
        }
    }

    public struct Text: Codable, Sendable, Hashable {
        public var key: String
        public var label: String
        public var help: String?
        public var placeholder: String?
        public var maxLength: Int?
        public var `default`: String
        public var value: String

        public init(
            key: String,
            label: String,
            help: String? = nil,
            placeholder: String? = nil,
            maxLength: Int? = nil,
            `default`: String,
            value: String
        ) {
            self.key = key
            self.label = label
            self.help = help
            self.placeholder = placeholder
            self.maxLength = maxLength
            self.`default` = `default`
            self.value = value
        }
    }
}

public enum Schedule: Codable, Sendable, Hashable {
    case off
    case interval(hours: Double)
    case daily(at: String)
    case weekly(Weekly)
    /// When files change. Only for tasks that watch a folder.
    case watch
    /// A kind this version of the app does not know: the value of `mode` as the server sent it.
    case unknown(String)

    private enum CodingKeys: String, CodingKey { case mode, hours, at }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let tag = try c.decode(String.self, forKey: .mode)
        switch tag {
        case "off": self = .off
        case "interval": self = .interval(hours: try c.decode(Double.self, forKey: .hours))
        case "daily": self = .daily(at: try c.decode(String.self, forKey: .at))
        case "weekly": self = .weekly(try Weekly(from: decoder))
        case "watch": self = .watch
        default: self = .unknown(tag)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .off: try c.encode("off", forKey: .mode)
        case .interval(let value):
            try c.encode("interval", forKey: .mode)
            try c.encode(value, forKey: .hours)
        case .daily(let value):
            try c.encode("daily", forKey: .mode)
            try c.encode(value, forKey: .at)
        case .weekly(let value):
            try c.encode("weekly", forKey: .mode)
            try value.encode(to: encoder)
        case .watch: try c.encode("watch", forKey: .mode)
        case .unknown(let tag): try c.encode(tag, forKey: .mode)
        }
    }

    public struct Weekly: Codable, Sendable, Hashable {
        /// 0 is Sunday
        public var day: Int
        public var at: String

        public init(day: Int, at: String) {
            self.day = day
            self.at = at
        }
    }
}

public struct ServerTask: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var description: String
    public var schedule: Schedule
    public var canWatch: Bool
    /// Null when it does not run by the clock
    public var nextRunAt: Timestamp?
    public var settings: [TaskSetting]
    public var running: Running?
    public var lastRun: LastRun?
    /// A line about the state of its work, shown while it is not running
    public var info: String?

    public init(
        id: String,
        name: String,
        description: String,
        schedule: Schedule,
        canWatch: Bool,
        nextRunAt: Timestamp?,
        settings: [TaskSetting],
        running: Running?,
        lastRun: LastRun?,
        info: String?
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.schedule = schedule
        self.canWatch = canWatch
        self.nextRunAt = nextRunAt
        self.settings = settings
        self.running = running
        self.lastRun = lastRun
        self.info = info
    }

    public struct Running: Codable, Sendable, Hashable {
        public var startedAt: Timestamp
        public var step: String
        public var progress: Double?

        public init(startedAt: Timestamp, step: String, progress: Double?) {
            self.startedAt = startedAt
            self.step = step
            self.progress = progress
        }
    }

    public struct LastRun: Codable, Sendable, Hashable {
        public var startedAt: Timestamp
        public var endedAt: Timestamp
        public var ok: Bool
        /// What it did, or why it failed
        public var summary: String

        public init(startedAt: Timestamp, endedAt: Timestamp, ok: Bool, summary: String) {
            self.startedAt = startedAt
            self.endedAt = endedAt
            self.ok = ok
            self.summary = summary
        }
    }
}

public struct RunTaskParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetTaskScheduleParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetTaskScheduleBody: Codable, Sendable, Hashable {
    public var schedule: Schedule

    public init(schedule: Schedule) {
        self.schedule = schedule
    }
}

public struct SetTaskSettingsParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetTaskSettingsBody: Codable, Sendable, Hashable {
    public var values: [String: Value]

    public init(values: [String: Value]) {
        self.values = values
    }

    public enum Value: Codable, Sendable, Hashable {
        case string(String)
        case number(Double)
        case bool(Bool)

        public init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let value = try? c.decode(Bool.self) {
                self = .bool(value)
            } else if let value = try? c.decode(Double.self) {
                self = .number(value)
            } else if let value = try? c.decode(String.self) {
                self = .string(value)
            } else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "Not a Value")
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            switch self {
            case .string(let value): try c.encode(value)
            case .number(let value): try c.encode(value)
            case .bool(let value): try c.encode(value)
            }
        }
    }
}

extension Routes {
    /// Every recurring chore: its schedule, whether it is running, how it last went
    ///
    /// `GET /tasks`, admins only
    public static let tasks = Route<NoValue, NoValue, NoValue, [ServerTask]>(
        id: "listTasks", method: .get, path: "/tasks", access: .admin)

    /// Start a task now
    ///
    /// `POST /tasks/:id/run`, admins only
    public static let runTask = Route<RunTaskParams, NoValue, NoValue, ServerTask>(
        id: "runTask", method: .post, path: "/tasks/:id/run", access: .admin)

    /// Change when a task runs
    ///
    /// `PUT /tasks/:id/schedule`, admins only
    public static let setTaskSchedule = Route<SetTaskScheduleParams, NoValue, SetTaskScheduleBody, ServerTask>(
        id: "setTaskSchedule", method: .put, path: "/tasks/:id/schedule", access: .admin)

    /// Change settings of a task. Only the keys given change.
    ///
    /// `PUT /tasks/:id/settings`, admins only
    public static let setTaskSettings = Route<SetTaskSettingsParams, NoValue, SetTaskSettingsBody, ServerTask>(
        id: "setTaskSettings", method: .put, path: "/tasks/:id/settings", access: .admin)
}

// MARK: - userdata.ts

public struct PlaylistSummary: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// The owner's picture, else the cover of its first song
    public var art: String?
    public var trackCount: Int
    public var durationMs: Int
    public var createdAt: Timestamp
    public var updatedAt: Timestamp

    public init(
        id: String,
        name: String,
        art: String?,
        trackCount: Int,
        durationMs: Int,
        createdAt: Timestamp,
        updatedAt: Timestamp
    ) {
        self.id = id
        self.name = name
        self.art = art
        self.trackCount = trackCount
        self.durationMs = durationMs
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public struct Playlist: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    /// The owner's picture, else the cover of its first song
    public var art: String?
    public var trackCount: Int
    public var durationMs: Int
    public var createdAt: Timestamp
    public var updatedAt: Timestamp
    public var items: [PlaylistItem]

    public init(
        id: String,
        name: String,
        art: String?,
        trackCount: Int,
        durationMs: Int,
        createdAt: Timestamp,
        updatedAt: Timestamp,
        items: [PlaylistItem]
    ) {
        self.id = id
        self.name = name
        self.art = art
        self.trackCount = trackCount
        self.durationMs = durationMs
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.items = items
    }
}

public struct PlaylistItem: Codable, Sendable, Hashable, Identifiable {
    /// The place in the playlist, not the song: a song can be there twice
    public var id: String
    public var addedAt: Timestamp
    public var track: Track

    public init(id: String, addedAt: Timestamp, track: Track) {
        self.id = id
        self.addedAt = addedAt
        self.track = track
    }
}

public struct ListLikedTracksQuery: Codable, Sendable, Hashable {
    /// Default: 0.
    public var offset: Int?
    /// Default: 100.
    public var limit: Int?

    public init(offset: Int? = nil, limit: Int? = nil) {
        self.offset = offset
        self.limit = limit
    }
}

public struct ListLikedTracksResponse: Codable, Sendable, Hashable {
    public var items: [Item]
    public var total: Int

    public init(items: [Item], total: Int) {
        self.items = items
        self.total = total
    }

    public struct Item: Codable, Sendable, Hashable {
        public var likedAt: Timestamp
        public var track: Track

        public init(likedAt: Timestamp, track: Track) {
            self.likedAt = likedAt
            self.track = track
        }
    }
}

public struct LikeTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct LikeTrackBody: Codable, Sendable, Hashable {
    public var at: Timestamp?

    public init(at: Timestamp? = nil) {
        self.at = at
    }

    private enum CodingKeys: String, CodingKey { case at }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.at?.rounded(), forKey: .at)
    }
}

public struct UnlikeTrackParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ListSavedAlbumsResponseItem: Codable, Sendable, Hashable {
    public var savedAt: Timestamp
    public var album: AlbumSummary

    public init(savedAt: Timestamp, album: AlbumSummary) {
        self.savedAt = savedAt
        self.album = album
    }
}

public struct SaveAlbumParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SaveAlbumBody: Codable, Sendable, Hashable {
    public var at: Timestamp?

    public init(at: Timestamp? = nil) {
        self.at = at
    }

    private enum CodingKeys: String, CodingKey { case at }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.at?.rounded(), forKey: .at)
    }
}

public struct UnsaveAlbumParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct ListFollowedArtistsResponseItem: Codable, Sendable, Hashable {
    public var followedAt: Timestamp
    public var artist: ArtistSummary

    public init(followedAt: Timestamp, artist: ArtistSummary) {
        self.followedAt = followedAt
        self.artist = artist
    }
}

public struct FollowArtistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct FollowArtistBody: Codable, Sendable, Hashable {
    public var at: Timestamp?

    public init(at: Timestamp? = nil) {
        self.at = at
    }

    private enum CodingKeys: String, CodingKey { case at }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(self.at?.rounded(), forKey: .at)
    }
}

public struct UnfollowArtistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct CreatePlaylistBody: Codable, Sendable, Hashable {
    public var name: String
    /// Default: [].
    public var trackIds: [String]?

    public init(name: String, trackIds: [String]? = nil) {
        self.name = name
        self.trackIds = trackIds
    }
}

public struct GetPlaylistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetPlaylistRecommendationsParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct GetPlaylistRecommendationsQuery: Codable, Sendable, Hashable {
    /// Default: 10.
    public var limit: Int?

    public init(limit: Int? = nil) {
        self.limit = limit
    }
}

public struct RenamePlaylistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RenamePlaylistBody: Codable, Sendable, Hashable {
    public var name: String

    public init(name: String) {
        self.name = name
    }
}

public struct DeletePlaylistParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct SetPlaylistCoverParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct AddPlaylistItemsParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct AddPlaylistItemsBody: Codable, Sendable, Hashable {
    public var trackIds: [String]

    public init(trackIds: [String]) {
        self.trackIds = trackIds
    }
}

public struct AddPlaylistItemsResponse: Codable, Sendable, Hashable {
    public var added: Int

    public init(added: Int) {
        self.added = added
    }
}

public struct PlaylistContainsParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct PlaylistContainsBody: Codable, Sendable, Hashable {
    public var trackIds: [String]

    public init(trackIds: [String]) {
        self.trackIds = trackIds
    }
}

public struct PlaylistContainsResponse: Codable, Sendable, Hashable {
    public var ids: [String]

    public init(ids: [String]) {
        self.ids = ids
    }
}

public struct RemovePlaylistItemParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var itemId: String

    public init(id: String, itemId: String) {
        self.id = id
        self.itemId = itemId
    }
}

public struct MovePlaylistItemParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var itemId: String

    public init(id: String, itemId: String) {
        self.id = id
        self.itemId = itemId
    }
}

public struct MovePlaylistItemBody: Codable, Sendable, Hashable {
    public var to: Int

    public init(to: Int) {
        self.to = to
    }
}

extension Routes {
    /// Every liked song as id -> when it was liked. Small enough to keep in memory.
    ///
    /// `GET /likes/tracks/ids`, signed in
    public static let likedTrackIds = Route<NoValue, NoValue, NoValue, [String: Timestamp]>(
        id: "getLikedTrackIds", method: .get, path: "/likes/tracks/ids", access: .user)

    /// Liked songs, newest first
    ///
    /// `GET /likes/tracks`, signed in
    public static let likedTracks = Route<NoValue, ListLikedTracksQuery, NoValue, ListLikedTracksResponse>(
        id: "listLikedTracks", method: .get, path: "/likes/tracks", access: .user)

    /// Like a song
    ///
    /// `PUT /likes/tracks/:id`, signed in
    public static let likeTrack = Route<LikeTrackParams, NoValue, LikeTrackBody?, Ok>(
        id: "likeTrack", method: .put, path: "/likes/tracks/:id", access: .user, changes: "likes")

    /// Take a like back
    ///
    /// `DELETE /likes/tracks/:id`, signed in
    public static let unlikeTrack = Route<UnlikeTrackParams, NoValue, NoValue, Ok>(
        id: "unlikeTrack", method: .delete, path: "/likes/tracks/:id", access: .user, changes: "likes")

    /// Albums saved to Your Library, newest first
    ///
    /// `GET /likes/albums`, signed in
    public static let savedAlbums = Route<NoValue, NoValue, NoValue, [ListSavedAlbumsResponseItem]>(
        id: "listSavedAlbums", method: .get, path: "/likes/albums", access: .user)

    /// Save an album to Your Library
    ///
    /// `PUT /likes/albums/:id`, signed in
    public static let saveAlbum = Route<SaveAlbumParams, NoValue, SaveAlbumBody?, Ok>(
        id: "saveAlbum", method: .put, path: "/likes/albums/:id", access: .user, changes: "likes")

    /// Remove a saved album
    ///
    /// `DELETE /likes/albums/:id`, signed in
    public static let unsaveAlbum = Route<UnsaveAlbumParams, NoValue, NoValue, Ok>(
        id: "unsaveAlbum", method: .delete, path: "/likes/albums/:id", access: .user, changes: "likes")

    /// Artists followed, newest first
    ///
    /// `GET /likes/artists`, signed in
    public static let followedArtists = Route<NoValue, NoValue, NoValue, [ListFollowedArtistsResponseItem]>(
        id: "listFollowedArtists", method: .get, path: "/likes/artists", access: .user)

    /// Follow an artist
    ///
    /// `PUT /likes/artists/:id`, signed in
    public static let followArtist = Route<FollowArtistParams, NoValue, FollowArtistBody?, Ok>(
        id: "followArtist", method: .put, path: "/likes/artists/:id", access: .user, changes: "likes")

    /// Stop following an artist
    ///
    /// `DELETE /likes/artists/:id`, signed in
    public static let unfollowArtist = Route<UnfollowArtistParams, NoValue, NoValue, Ok>(
        id: "unfollowArtist", method: .delete, path: "/likes/artists/:id", access: .user, changes: "likes")

    /// Your playlists, most recently changed first
    ///
    /// `GET /playlists`, signed in
    public static let playlists = Route<NoValue, NoValue, NoValue, [PlaylistSummary]>(
        id: "listPlaylists", method: .get, path: "/playlists", access: .user)

    /// Make a playlist, optionally with songs
    ///
    /// `POST /playlists`, signed in
    public static let createPlaylist = Route<NoValue, NoValue, CreatePlaylistBody, PlaylistSummary>(
        id: "createPlaylist", method: .post, path: "/playlists", access: .user, changes: "playlists")

    /// One playlist with its songs in order
    ///
    /// `GET /playlists/:id`, signed in
    public static let playlist = Route<GetPlaylistParams, NoValue, NoValue, Playlist>(
        id: "getPlaylist", method: .get, path: "/playlists/:id", access: .user)

    /// Songs that would go with a playlist of your own and are not in it. Asking again brings others.
    ///
    /// `GET /playlists/:id/recommended`, signed in
    public static let playlistRecommended = Route<GetPlaylistRecommendationsParams, GetPlaylistRecommendationsQuery, NoValue, [Track]>(
        id: "getPlaylistRecommendations", method: .get, path: "/playlists/:id/recommended", access: .user)

    /// Rename a playlist
    ///
    /// `PATCH /playlists/:id`, signed in
    public static let renamePlaylist = Route<RenamePlaylistParams, NoValue, RenamePlaylistBody, PlaylistSummary>(
        id: "renamePlaylist", method: .patch, path: "/playlists/:id", access: .user, changes: "playlists")

    /// Delete a playlist
    ///
    /// `DELETE /playlists/:id`, signed in
    public static let deletePlaylist = Route<DeletePlaylistParams, NoValue, NoValue, Ok>(
        id: "deletePlaylist", method: .delete, path: "/playlists/:id", access: .user, changes: "playlists")

    /// Upload a picture for a playlist. The body is the image itself.
    ///
    /// `PUT /playlists/:id/cover`, signed in
    public static let setPlaylistCover = Route<SetPlaylistCoverParams, NoValue, Data, PlaylistSummary>(
        id: "setPlaylistCover", method: .put, path: "/playlists/:id/cover", access: .user, changes: "playlists", consumes: "image/*")

    /// Add songs at the end. Always adds, also songs already there; ids the library does not have are left out.
    ///
    /// `POST /playlists/:id/items`, signed in
    public static let addPlaylistItems = Route<AddPlaylistItemsParams, NoValue, AddPlaylistItemsBody, AddPlaylistItemsResponse>(
        id: "addPlaylistItems", method: .post, path: "/playlists/:id/items", access: .user, changes: "playlists")

    /// Which of these songs the playlist already has, so a client can ask before adding one twice
    ///
    /// `POST /playlists/:id/contains`, signed in
    public static let playlistContains = Route<PlaylistContainsParams, NoValue, PlaylistContainsBody, PlaylistContainsResponse>(
        id: "playlistContains", method: .post, path: "/playlists/:id/contains", access: .user)

    /// Take one place out of a playlist
    ///
    /// `DELETE /playlists/:id/items/:itemId`, signed in
    public static let removePlaylistItem = Route<RemovePlaylistItemParams, NoValue, NoValue, Ok>(
        id: "removePlaylistItem", method: .delete, path: "/playlists/:id/items/:itemId", access: .user, changes: "playlists")

    /// Move one place to a new position (0 is the top)
    ///
    /// `POST /playlists/:id/items/:itemId/move`, signed in
    public static let movePlaylistItem = Route<MovePlaylistItemParams, NoValue, MovePlaylistItemBody, Ok>(
        id: "movePlaylistItem", method: .post, path: "/playlists/:id/items/:itemId/move", access: .user, changes: "playlists")
}

// MARK: - yourlibrary.ts

public struct LibraryFolder: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var art: String?

    public init(id: String, name: String, art: String?) {
        self.id = id
        self.name = name
        self.art = art
    }
}

public struct YourLibrary: Codable, Sendable, Hashable {
    public var items: [Item]

    public init(items: [Item]) {
        self.items = items
    }

    public enum Item: Codable, Sendable, Hashable {
        case playlist(PlaylistSummary)
        case album(AlbumItem)
        case artist(ArtistItem)
        case folder(Folder)
        /// A kind this version of the app does not know: the value of `kind` as the server sent it.
        case unknown(String)

        private enum CodingKeys: String, CodingKey { case kind, playlist }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let tag = try c.decode(String.self, forKey: .kind)
            switch tag {
            case "playlist": self = .playlist(try c.decode(PlaylistSummary.self, forKey: .playlist))
            case "album": self = .album(try AlbumItem(from: decoder))
            case "artist": self = .artist(try ArtistItem(from: decoder))
            case "folder": self = .folder(try Folder(from: decoder))
            default: self = .unknown(tag)
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .playlist(let value):
                try c.encode("playlist", forKey: .kind)
                try c.encode(value, forKey: .playlist)
            case .album(let value):
                try c.encode("album", forKey: .kind)
                try value.encode(to: encoder)
            case .artist(let value):
                try c.encode("artist", forKey: .kind)
                try value.encode(to: encoder)
            case .folder(let value):
                try c.encode("folder", forKey: .kind)
                try value.encode(to: encoder)
            case .unknown(let tag): try c.encode(tag, forKey: .kind)
            }
        }

        public struct AlbumItem: Codable, Sendable, Hashable {
            public var album: AlbumSummary
            public var savedAt: Timestamp

            public init(album: AlbumSummary, savedAt: Timestamp) {
                self.album = album
                self.savedAt = savedAt
            }
        }

        public struct ArtistItem: Codable, Sendable, Hashable {
            public var artist: ArtistSummary
            public var followedAt: Timestamp

            public init(artist: ArtistSummary, followedAt: Timestamp) {
                self.artist = artist
                self.followedAt = followedAt
            }
        }

        public struct Folder: Codable, Sendable, Hashable {
            public var folder: LibraryFolder
            public var items: [YourLibrary.Item]

            public init(folder: LibraryFolder, items: [YourLibrary.Item]) {
                self.folder = folder
                self.items = items
            }
        }
    }
}

public struct ArrangeYourLibraryBody: Codable, Sendable, Hashable {
    public var items: [Item]

    public init(items: [Item]) {
        self.items = items
    }

    public enum Item: Codable, Sendable, Hashable {
        case playlist(id: String)
        case album(id: String)
        case artist(id: String)
        case folder(Folder)

        private enum CodingKeys: String, CodingKey { case kind, id }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let tag = try c.decode(String.self, forKey: .kind)
            switch tag {
            case "playlist": self = .playlist(id: try c.decode(String.self, forKey: .id))
            case "album": self = .album(id: try c.decode(String.self, forKey: .id))
            case "artist": self = .artist(id: try c.decode(String.self, forKey: .id))
            case "folder": self = .folder(try Folder(from: decoder))
            default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown kind \(tag)")
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .playlist(let value):
                try c.encode("playlist", forKey: .kind)
                try c.encode(value, forKey: .id)
            case .album(let value):
                try c.encode("album", forKey: .kind)
                try c.encode(value, forKey: .id)
            case .artist(let value):
                try c.encode("artist", forKey: .kind)
                try c.encode(value, forKey: .id)
            case .folder(let value):
                try c.encode("folder", forKey: .kind)
                try value.encode(to: encoder)
            }
        }

        public struct Folder: Codable, Sendable, Hashable, Identifiable {
            public var id: String
            public var items: [ArrangeYourLibraryBody.Item]

            public init(id: String, items: [ArrangeYourLibraryBody.Item]) {
                self.id = id
                self.items = items
            }
        }
    }
}

public struct CreateLibraryFolderBody: Codable, Sendable, Hashable {
    public var name: String
    public var parent: String?

    public init(name: String, parent: String? = nil) {
        self.name = name
        self.parent = parent
    }
}

public struct RenameLibraryFolderParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct RenameLibraryFolderBody: Codable, Sendable, Hashable {
    public var name: String

    public init(name: String) {
        self.name = name
    }
}

public struct SetLibraryFolderCoverParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

public struct DeleteLibraryFolderParams: Codable, Sendable, Hashable, Identifiable {
    public var id: String

    public init(id: String) {
        self.id = id
    }
}

extension Routes {
    /// Your playlists, saved albums and followed artists, in your own order and folders
    ///
    /// `GET /your-library`, signed in
    public static let yourLibrary = Route<NoValue, NoValue, NoValue, YourLibrary>(
        id: "getYourLibrary", method: .get, path: "/your-library", access: .user)

    /// The whole arrangement at once, as it is after a drag. What does not fit is put right, not refused: something named twice keeps its first place, what was in a folder that no longer exists goes where that folder was, and a folder more than five levels deep moves to the top. A folder can hold folders.
    ///
    /// `PUT /your-library/order`, signed in
    public static let arrangeYourLibrary = Route<NoValue, NoValue, ArrangeYourLibraryBody, YourLibrary>(
        id: "arrangeYourLibrary", method: .put, path: "/your-library/order", access: .user, changes: "your-library")

    /// A new, empty folder: at the top, or first in the folder named as `parent` (folders go five levels deep)
    ///
    /// `POST /your-library/folders`, signed in
    public static let createLibraryFolder = Route<NoValue, NoValue, CreateLibraryFolderBody, LibraryFolder>(
        id: "createLibraryFolder", method: .post, path: "/your-library/folders", access: .user, changes: "your-library")

    /// Rename a folder
    ///
    /// `PATCH /your-library/folders/:id`, signed in
    public static let renameLibraryFolder = Route<RenameLibraryFolderParams, NoValue, RenameLibraryFolderBody, LibraryFolder>(
        id: "renameLibraryFolder", method: .patch, path: "/your-library/folders/:id", access: .user, changes: "your-library")

    /// Upload a picture for a folder. The body is the image itself.
    ///
    /// `PUT /your-library/folders/:id/cover`, signed in
    public static let setLibraryFolderCover = Route<SetLibraryFolderCoverParams, NoValue, Data, LibraryFolder>(
        id: "setLibraryFolderCover", method: .put, path: "/your-library/folders/:id/cover", access: .user, changes: "your-library", consumes: "image/*")

    /// Delete a folder. What it held goes back where the folder was; nothing in it is removed.
    ///
    /// `DELETE /your-library/folders/:id`, signed in
    public static let deleteLibraryFolder = Route<DeleteLibraryFolderParams, NoValue, NoValue, Ok>(
        id: "deleteLibraryFolder", method: .delete, path: "/your-library/folders/:id", access: .user, changes: "your-library")
}

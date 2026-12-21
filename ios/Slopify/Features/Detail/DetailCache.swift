import Foundation

/// Album and artist pages kept on the device, the last 40 opened, so a page seen before paints
/// at once, also offline, and refreshes behind. Plain files: any page makes one of these.
struct DetailCache {
    static let limit = 40

    private let dir: URL

    init(dir: URL? = nil) {
        self.dir = dir ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("detail-pages", isDirectory: true)
        try? FileManager.default.createDirectory(at: self.dir, withIntermediateDirectories: true)
    }

    /// `key` like "al.<id>"; `scope` keeps accounts apart.
    func load<T: Decodable>(_ key: String, scope: String?, as: T.Type = T.self) -> T? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent(name(key, scope))) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    func save<T: Encodable>(_ value: T, _ key: String, scope: String?) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        try? data.write(to: dir.appendingPathComponent(name(key, scope)), options: .atomic)
        trim()
    }

    private func name(_ key: String, _ scope: String?) -> String {
        let safe = (scope ?? "anon") + "." + key
        return safe.replacingOccurrences(of: "/", with: "_") + ".json"
    }

    /// Oldest written first out.
    private func trim() {
        let fm = FileManager.default
        guard let files = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]),
              files.count > Self.limit else { return }
        let dated = files.map { f in (f, (try? f.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
        for (f, _) in dated.sorted(by: { $0.1 < $1.1 }).prefix(files.count - Self.limit) {
            try? fm.removeItem(at: f)
        }
    }
}

extension Account {
    /// Whose kept pages these are: the server and the account on it.
    var detailScope: String? {
        guard let user, let main = saved?.main else { return nil }
        return OfflineStore.serverKey(main) + "." + user.id
    }
}

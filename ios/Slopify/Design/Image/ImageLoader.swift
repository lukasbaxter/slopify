import CryptoKit
import UIKit

/// Loads and caches artwork. Decoded images live in memory (NSCache). The server's own
/// pictures (`/art/{id}`) are kept on disk by what they are, not by the address they came
/// from: the app moves between the home and the main address and the covers on screen, and
/// the 512 MB already fetched, must stay put when it does. An art id is the picture's hash,
/// so a kept file never goes stale. Any other URL goes through a URLCache that honours its
/// server's headers. Identical requests in flight are shared.
///
/// Pictures are public on the server: no token and no ticket goes with the request.
final class ImageLoader: @unchecked Sendable {
    static let shared = ImageLoader()

    let session: URLSession
    private let memory = NSCache<NSURL, UIImage>()
    private let lock = NSLock()
    private var inflight: [NSURL: Task<UIImage?, Never>] = [:]
    /// Where the server's pictures are kept, one file per key.
    private let disk: URL
    private let diskBytes: Int
    private let files = DispatchQueue(label: "slopify.artwork.files", qos: .utility)

    init(diskBytes: Int = 512 << 20, memoryBytes: Int = 64 << 20, protocolClasses: [AnyClass]? = nil, directory: URL? = nil) {
        let dir = directory ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("artwork", isDirectory: true)
        disk = dir.appendingPathComponent("art", isDirectory: true)
        self.diskBytes = diskBytes
        let cfg = URLSessionConfiguration.default
        cfg.urlCache = URLCache(memoryCapacity: 8 << 20, diskCapacity: 64 << 20, directory: dir.appendingPathComponent("other", isDirectory: true))
        cfg.requestCachePolicy = .useProtocolCachePolicy
        cfg.timeoutIntervalForRequest = 30
        cfg.httpMaximumConnectionsPerHost = 6
        if let protocolClasses { cfg.protocolClasses = protocolClasses }
        session = URLSession(configuration: cfg)
        memory.totalCostLimit = memoryBytes
        files.async { [disk, diskBytes] in
            try? FileManager.default.createDirectory(at: disk, withIntermediateDirectories: true)
            Self.trim(disk, to: diskBytes)
        }
    }

    /// Already decoded (no I/O): lets a view paint on its first frame without a flash.
    func cached(_ url: URL) -> UIImage? { memory.object(forKey: Self.key(url)) }

    /// Cache key. `/art/{id}?size=` is the same picture at any of the server's addresses, so
    /// its key is the path from `/art/` on plus the query; any other URL is its own key.
    static func key(_ url: URL) -> NSURL {
        guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let r = c.percentEncodedPath.range(of: Routes.apiPrefix + "/art/") else { return url as NSURL }
        var k = URLComponents()
        k.scheme = serverScheme; k.host = "media"
        k.percentEncodedPath = "/art/" + c.percentEncodedPath[r.upperBound...]
        k.percentEncodedQuery = c.percentEncodedQuery
        return (k.url ?? url) as NSURL
    }

    private static let serverScheme = "slopify-server"

    /// The file a server picture is kept in; nil for any other URL.
    private func file(_ key: NSURL) -> URL? {
        guard key.scheme == Self.serverScheme, let text = key.absoluteString else { return nil }
        let name = SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
        return disk.appendingPathComponent(name)
    }

    /// The image at `url`, or nil (404, network, undecodable). Never throws.
    func image(_ url: URL) async -> UIImage? {
        if let hit = cached(url) { return hit }
        let k = Self.key(url)
        let task: Task<UIImage?, Never> = lock.withLock {
            if let t = inflight[k] { return t }
            let t = Task.detached(priority: .userInitiated) { [self] in await self.fetch(url) }
            inflight[k] = t
            return t
        }
        let img = await task.value
        lock.withLock { inflight[k] = nil }
        return img
    }

    /// Raw bytes (for colour sampling without keeping a second decode): from the kept file
    /// when there is one, else from the network.
    func data(_ url: URL) async -> Data? {
        let kept = file(Self.key(url))
        if let kept, let data = try? Data(contentsOf: kept), !data.isEmpty {
            // Touched, so the trim drops what has not been looked at longest.
            files.async { try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: kept.path) }
            return data
        }
        var req = URLRequest(url: url)
        req.setValue("image/webp,image/jpeg", forHTTPHeaderField: "Accept")
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode), !data.isEmpty else { return nil }
        if let kept { files.async { try? data.write(to: kept, options: .atomic) } }
        return data
    }

    private func fetch(_ url: URL) async -> UIImage? {
        guard let data = await data(url), let img = UIImage(data: data) else { return nil }
        // Decode now, off the main thread, so the first draw does not stall scrolling.
        let ready = img.preparingForDisplay() ?? img
        let cost = Int(ready.size.width * ready.size.height * ready.scale * ready.scale * 4)
        memory.setObject(ready, forKey: Self.key(url), cost: cost)
        return ready
    }

    /// Drop the decoded copy.
    func evict(_ url: URL) { memory.removeObject(forKey: Self.key(url)) }

    /// Waits for pending file writes (tests).
    func flushFiles() { files.sync {} }

    /// Once per launch: when the kept pictures outgrow the limit, the ones not looked at for
    /// longest go, down to three quarters of it.
    private static func trim(_ dir: URL, to limit: Int) {
        let fm = FileManager.default
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        guard let urls = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: Array(keys)) else { return }
        var entries = urls.compactMap { u -> (url: URL, size: Int, date: Date)? in
            guard let v = try? u.resourceValues(forKeys: keys) else { return nil }
            return (u, v.fileSize ?? 0, v.contentModificationDate ?? .distantPast)
        }
        var total = entries.reduce(0) { $0 + $1.size }
        guard total > limit else { return }
        entries.sort { $0.date < $1.date }
        for e in entries where total > limit / 4 * 3 {
            try? fm.removeItem(at: e.url)
            total -= e.size
        }
    }
}

import XCTest
@testable import Slopify

final class AccountDownloadsLogicTests: XCTestCase {
    private func track(_ id: String, art: String? = nil) -> Track {
        var t = Track.preview(id, id: id)
        t.art = art
        return t
    }

    /// An album with all three songs here, a playlist with one of two, and Liked Songs with none.
    private func index() -> OfflineIndex {
        var i = OfflineIndex()
        i.collections = [
            OfflineCollection(id: "al", name: "OK Computer", kind: .album, trackIds: ["a", "b", "c"], added: 100),
            OfflineCollection(id: "pl", name: "Road trip", kind: .playlist, trackIds: ["c", "d"], added: 300),
            OfflineCollection(id: OfflineIndex.likedId, name: "Liked Songs", kind: .liked, trackIds: ["e"], added: 200),
        ]
        i.tracks = [
            "a": OfflineTrack(track: track("a"), q: "aac-320", norm: "album", file: "a.m4a", bytes: 4_000_000),
            "b": OfflineTrack(track: track("b", art: "cover-b"), q: "original", norm: nil, file: "b.flac", bytes: 30_000_000),
            "c": OfflineTrack(track: track("c", art: "cover-c"), q: "aac-320", norm: "album", file: "c.m4a", bytes: 5_000_000),
            "d": OfflineTrack(track: track("d"), q: "aac-320", norm: "track", file: nil, bytes: 0),
            "e": OfflineTrack(track: track("e"), q: "aac-160", norm: "track", file: nil, bytes: 0),
        ]
        return i
    }

    func testRowsNewestFirstWithWhatIsHere() {
        let rows = AccountDownloadsLogic.rows(index(), active: nil, working: false)
        XCTAssertEqual(rows.map(\.id), ["pl", OfflineIndex.likedId, "al"])
        let album = rows[2]
        XCTAssertEqual(album.have, 3)
        XCTAssertEqual(album.total, 3)
        XCTAssertEqual(album.bytes, 39_000_000)
        XCTAssertEqual(album.qualities, ["original", "aac-320"], "best first, each once")
        XCTAssertEqual(album.art, "cover-b", "the first song that has a picture")
        XCTAssertEqual(album.state, .done)
        XCTAssertEqual(rows[0].have, 1)
        XCTAssertEqual(rows[0].bytes, 5_000_000, "a song counts in every collection that holds it")
        XCTAssertEqual(rows[0].state, .partial)
        XCTAssertEqual(rows[1].state, .partial)
        XCTAssertEqual(rows[1].qualities, [], "nothing downloaded, nothing to name")
    }

    func testStates() {
        let busy = OfflineProgress(id: "pl", name: "Road trip", done: 1, total: 2, failed: 0)
        let rows = AccountDownloadsLogic.rows(index(), active: busy, working: true)
        XCTAssertEqual(rows[0].state, .busy(done: 1, total: 2, failed: 0))
        XCTAssertEqual(rows[1].state, .waiting, "another collection downloads first")
        XCTAssertEqual(rows[2].state, .done)
        XCTAssertEqual(rows.filter(AccountDownloadsLogic.downloading).map(\.id), ["pl", OfflineIndex.likedId])
    }

    func testWords() {
        let rows = AccountDownloadsLogic.rows(index(), active: OfflineProgress(id: "pl", name: "Road trip", done: 1, total: 2, failed: 1), working: true)
        XCTAssertEqual(AccountDownloadsLogic.status(rows[0]).text, "1 of 2 songs • 1 failed")
        XCTAssertFalse(AccountDownloadsLogic.status(rows[0]).warn)
        XCTAssertEqual(AccountDownloadsLogic.status(rows[1]).text, "Waiting in line")
        XCTAssertEqual(AccountDownloadsLogic.status(rows[2]).text, "Lossless (original file), Very high (320 kbps)")
        let idle = AccountDownloadsLogic.rows(index(), active: nil, working: false)
        XCTAssertEqual(AccountDownloadsLogic.status(idle[0]).text, "Downloaded 1 of 2")
        XCTAssertTrue(AccountDownloadsLogic.status(idle[0]).warn)
        XCTAssertTrue(AccountDownloadsLogic.meta(idle[2]).hasPrefix("Album • 3 songs • 39"), AccountDownloadsLogic.meta(idle[2]))
        XCTAssertEqual(AccountDownloadsLogic.meta(idle[1]), "Playlist • 1 song", "no size while nothing is here")
        XCTAssertEqual(AccountDownloadsLogic.qualityLabel("aac-96"), "Low (96 kbps)")
        XCTAssertEqual(AccountDownloadsLogic.qualityLabel("opus-64"), "opus-64", "a quality this app does not know shows as it is")
    }

    func testProgress() {
        let rows = AccountDownloadsLogic.rows(index(), active: OfflineProgress(id: "pl", name: "Road trip", done: 0, total: 2, failed: 0), working: true)
        XCTAssertEqual(AccountDownloadsLogic.progress(rows[0]), 0.03, "a sliver as soon as it starts")
        XCTAssertEqual(AccountDownloadsLogic.progress(rows[1]), 0)
        XCTAssertNil(AccountDownloadsLogic.progress(rows[2]))
        let idle = AccountDownloadsLogic.rows(index(), active: nil, working: false)
        XCTAssertEqual(AccountDownloadsLogic.progress(idle[0]), 0.5)
    }

    func testSummary() {
        let s = AccountDownloadsLogic.summary(songs: 3, bytes: 39_000_000, free: 12_000_000_000, device: "iPhone")
        XCTAssertTrue(s.hasPrefix("3 songs • 39"), s)
        XCTAssertTrue(s.contains("on this iPhone • 12"), s)
        XCTAssertTrue(s.hasSuffix("free"), s)
        XCTAssertFalse(AccountDownloadsLogic.summary(songs: 1, bytes: 0, free: nil, device: "iPad").contains("free"))
        XCTAssertTrue(AccountDownloadsLogic.summary(songs: 1, bytes: 0, free: nil, device: "iPad").hasPrefix("1 song • "))
    }
}

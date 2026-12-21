import MediaPlayer
import XCTest
@testable import Slopify

@MainActor
final class NowPlayingInfoTests: XCTestCase {
    func testEverythingTheLockScreenNeedsIsThere() {
        let info = LockScreenInfo(id: "t1", title: "Song", artist: "A, B", album: "Album", duration: 215.5, elapsed: 61.25, rate: 1,
                                  index: 3, count: 12, liked: true, art: URL(string: "http://s.test/api/v1/art/h?size=640"))
        let d = NowPlayingCenter.nowPlayingInfo(info)
        XCTAssertEqual(d[MPMediaItemPropertyTitle] as? String, "Song")
        XCTAssertEqual(d[MPMediaItemPropertyArtist] as? String, "A, B")
        XCTAssertEqual(d[MPMediaItemPropertyAlbumTitle] as? String, "Album")
        XCTAssertEqual(d[MPMediaItemPropertyPlaybackDuration] as? Double, 215.5)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double, 61.25)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyPlaybackRate] as? Double, 1)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyDefaultPlaybackRate] as? Double, 1)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyPlaybackQueueIndex] as? Int, 3)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyPlaybackQueueCount] as? Int, 12)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyMediaType] as? UInt, MPNowPlayingInfoMediaType.audio.rawValue)
        XCTAssertEqual(d[MPNowPlayingInfoPropertyExternalContentIdentifier] as? String, "t1")
    }
}

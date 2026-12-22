import XCTest
@testable import Slopify

final class NowPlayingMathTests: XCTestCase {
    func testTimeFormat() {
        XCTAssertEqual(NowPlayingMath.time(0), "0:00")
        XCTAssertEqual(NowPlayingMath.time(65.9), "1:05")
        XCTAssertEqual(NowPlayingMath.time(3725), "62:05")
        XCTAssertEqual(NowPlayingMath.time(-3), "0:00")
        XCTAssertEqual(NowPlayingMath.time(.nan), "0:00")
        XCTAssertEqual(NowPlayingMath.remaining(30, duration: 200), "-2:50")
        XCTAssertEqual(NowPlayingMath.remaining(250, duration: 200), "-0:00")
    }

    func testScrubValueClampsAndScales() {
        XCTAssertEqual(NowPlayingMath.scrubValue(x: 50, width: 100, duration: 200), 100)
        XCTAssertEqual(NowPlayingMath.scrubValue(x: -20, width: 100, duration: 200), 0)
        XCTAssertEqual(NowPlayingMath.scrubValue(x: 150, width: 100, duration: 200), 200)
        // Range is 0...max(1, duration).
        XCTAssertEqual(NowPlayingMath.scrubValue(x: 100, width: 100, duration: 0), 1)
        XCTAssertEqual(NowPlayingMath.scrubValue(x: 10, width: 0, duration: 200), 0)
    }

    /// After release the thumb waits for the player: not while it still reports the old
    /// place, and it lets go once the playhead is at the target (and playing on from it).
    func testScrubHoldsUntilThePlayerIsThere() {
        XCTAssertFalse(NowPlayingMath.scrubSettled(position: 12, target: 90), "still at the old place")
        XCTAssertTrue(NowPlayingMath.scrubSettled(position: 90, target: 90))
        XCTAssertTrue(NowPlayingMath.scrubSettled(position: 90.8, target: 90), "playing on")
        XCTAssertTrue(NowPlayingMath.scrubSettled(position: 89.7, target: 90), "the engine lands on a frame nearby")
        XCTAssertFalse(NowPlayingMath.scrubSettled(position: 200, target: 90))
        XCTAssertEqual(NowPlayingMath.scrubHoldMax, 1.5)
    }

    func testFraction() {
        XCTAssertEqual(NowPlayingMath.fraction(50, duration: 200), 0.25)
        XCTAssertEqual(NowPlayingMath.fraction(500, duration: 200), 1)
        XCTAssertEqual(NowPlayingMath.fraction(5, duration: 0), 0)
    }

    func testSkipSwipe() {
        XCTAssertEqual(NowPlayingMath.skip(dx: -61, dy: 10, velocityX: 0), .next)
        XCTAssertEqual(NowPlayingMath.skip(dx: 61, dy: -10, velocityX: 0), .previous)
        XCTAssertNil(NowPlayingMath.skip(dx: 60, dy: 0, velocityX: 0))
        XCTAssertNil(NowPlayingMath.skip(dx: -100, dy: 110, velocityX: -900), "more down than sideways")
        // Owner 11-12: forgiving. A sloppy diagonal, a slow swipe and a short flick all skip.
        XCTAssertEqual(NowPlayingMath.skip(dx: -100, dy: 60, velocityX: 0), .next)
        XCTAssertEqual(NowPlayingMath.skip(dx: -30, dy: 5, velocityX: -900), .next)
        XCTAssertNil(NowPlayingMath.skip(dx: -30, dy: 5, velocityX: 900), "flicked back")
        XCTAssertNil(NowPlayingMath.skip(dx: -20, dy: 0, velocityX: -900), "a twitch")
        let f = NowPlayingMath.skipFollow(dx: -120)
        XCTAssertEqual(f.offset, -80)
        XCTAssertEqual(f.opacity, 0.6, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingMath.skipFollow(dx: 5).offset, 0)
        XCTAssertTrue(NowPlayingMath.abandonsSwipe(dx: 3, dy: 8))
        XCTAssertFalse(NowPlayingMath.abandonsSwipe(dx: 8, dy: 20))
    }

    func testNowPlayingDismiss() {
        let d = Gestures.nowPlayingDismissDistance
        XCTAssertTrue(SwipeDismiss.shouldDismiss(along: 141, velocity: 0, distance: d))
        XCTAssertFalse(SwipeDismiss.shouldDismiss(along: 140, velocity: 0, distance: d))
        XCTAssertTrue(SwipeDismiss.shouldDismiss(along: 61, velocity: 700, distance: d), "flick")
        XCTAssertFalse(SwipeDismiss.shouldDismiss(along: 61, velocity: 100, distance: d))
    }

    func testMiniPlayerSwipeUp() {
        XCTAssertTrue(NowPlayingMath.opensNowPlaying(dx: 10, dy: -41, velocityY: 0))
        XCTAssertTrue(NowPlayingMath.opensNowPlaying(dx: 0, dy: -20, velocityY: -800), "short flick")
        XCTAssertFalse(NowPlayingMath.opensNowPlaying(dx: 0, dy: -20, velocityY: -100))
        XCTAssertFalse(NowPlayingMath.opensNowPlaying(dx: 60, dy: -50, velocityY: -900), "sideways: a skip")
        XCTAssertFalse(NowPlayingMath.opensNowPlaying(dx: 0, dy: 80, velocityY: 900), "down")
    }

    func testReorderTargetClampsToUpcoming() {
        // current index 2, 10 rows: only 3...9 are valid slots.
        XCTAssertEqual(NowPlayingMath.reorderTarget(from: 5, dy: 130, rowHeight: 64, current: 2, count: 10), 7)
        XCTAssertEqual(NowPlayingMath.reorderTarget(from: 5, dy: -1000, rowHeight: 64, current: 2, count: 10), 3)
        XCTAssertEqual(NowPlayingMath.reorderTarget(from: 5, dy: 1000, rowHeight: 64, current: 2, count: 10), 9)
        XCTAssertEqual(NowPlayingMath.reorderTarget(from: 5, dy: 31, rowHeight: 64, current: 2, count: 10), 5)
        XCTAssertEqual(NowPlayingMath.reorderTarget(from: 5, dy: 33, rowHeight: 0, current: 2, count: 10), 6)
    }

    func testReorderShift() {
        // Dragging 3 down to 5: rows 4 and 5 move up.
        XCTAssertEqual(NowPlayingMath.reorderShift(row: 4, from: 3, to: 5, rowHeight: 64), -64)
        XCTAssertEqual(NowPlayingMath.reorderShift(row: 5, from: 3, to: 5, rowHeight: 64), -64)
        XCTAssertEqual(NowPlayingMath.reorderShift(row: 6, from: 3, to: 5, rowHeight: 64), 0)
        // Dragging 6 up to 4: rows 4 and 5 move down.
        XCTAssertEqual(NowPlayingMath.reorderShift(row: 4, from: 6, to: 4, rowHeight: 64), 64)
        XCTAssertEqual(NowPlayingMath.reorderShift(row: 3, from: 6, to: 4, rowHeight: 64), 0)
    }

    func testSleepLabels() {
        let now = 1_000_000.0
        XCTAssertEqual(NowPlayingMath.sleepLabel(at: nil, endOfTrack: false, now: now), "Sleep timer")
        XCTAssertEqual(NowPlayingMath.sleepLabel(at: nil, endOfTrack: true, now: now), "Sleep timer: end of track")
        XCTAssertEqual(NowPlayingMath.sleepLabel(at: now + 10_000, endOfTrack: false, now: now), "Sleep timer: 1 min left")
        XCTAssertEqual(NowPlayingMath.sleepLabel(at: now + 29.5 * 60_000, endOfTrack: false, now: now), "Sleep timer: 30 min left")
        XCTAssertEqual(NowPlayingMath.sleepLabel(at: now + 120 * 60_000, endOfTrack: false, now: now), "Sleep timer: 2 h left")
        XCTAssertEqual(NowPlayingMath.sleepLabel(at: now + 75 * 60_000, endOfTrack: false, now: now), "Sleep timer: 1 h 15 min left")
    }
}

final class NowPlayingLyricsTests: XCTestCase {
    private func line(_ t: String, _ s: Double?) -> NowPlayingLyricLine { NowPlayingLyricLine(text: t, start: s) }

    func testServerMillisecondsBecomeSeconds() {
        let l = Lyrics(kind: .synced, source: "file", lines: [.init(startMs: 12340, text: "a"), .init(startMs: nil, text: "b")])
        let out = NowPlayingLyrics.lines(l)
        XCTAssertEqual(out[0].start, 12.34)
        XCTAssertNil(out[1].start)
    }

    func testPlainLinesDropBlanksOnly() {
        let out = NowPlayingLyrics.phoneLines([line("a", nil), line("  ", nil), line("", nil), line("b", nil)])
        XCTAssertEqual(out.map(\.text), ["a", "b"])
        XCTAssertFalse(NowPlayingLyrics.isSynced(out))
    }

    func testGapMarkersUseMedianThreshold() {
        // Spacing 3 s -> median 3 -> threshold max(5, 7.5) = 7.5.
        let input = [line("a", 2), line("b", 5), line("c", 8), line("", 9), line("d", 11), line("e", 30)]
        let out = NowPlayingLyrics.phoneLines(input)
        XCTAssertEqual(out.map(\.text), ["a", "b", "c", "d", "♪", "e"])
        let gap = out[4]
        XCTAssertTrue(gap.gap)
        XCTAssertEqual(gap.start, 16) // 11 + min(5, 19/2)
    }

    func testLeadingGapMarker() {
        let out = NowPlayingLyrics.phoneLines([line("a", 20), line("b", 22), line("c", 24)])
        XCTAssertEqual(out.first?.text, "♪")
        XCTAssertEqual(out.first?.start, 0)
        XCTAssertEqual(out.count, 4)
    }

    func testShortGapNoMarker() {
        let out = NowPlayingLyrics.phoneLines([line("a", 1), line("b", 3), line("c", 5.5)])
        XCTAssertEqual(out.count, 3)
    }

    func testActiveLineTiming() {
        let lines = [line("a", 10), line("b", 12), line("c", 15)]
        XCTAssertEqual(NowPlayingLyrics.activeIndex(lines, at: 9.9), -1)
        XCTAssertEqual(NowPlayingLyrics.activeIndex(lines, at: 10), 0)
        XCTAssertEqual(NowPlayingLyrics.activeIndex(lines, at: 14.99), 1)
        XCTAssertEqual(NowPlayingLyrics.activeIndex(lines, at: 100), 2)
        // The 0.25 s lead shows a line slightly early; a Bluetooth delay pushes it later.
        XCTAssertEqual(NowPlayingLyrics.activeIndex(lines, at: NowPlayingLyrics.lookupTime(playhead: 11.8)), 1)
        XCTAssertEqual(NowPlayingLyrics.activeIndex(lines, at: NowPlayingLyrics.lookupTime(playhead: 11.8, outputLag: 0.5)), 0)
    }

    func testTopFadePredicate() {
        XCTAssertFalse(NowPlayingLyrics.showsTopFade(scrollOffset: 0, activeIndex: -1))
        XCTAssertFalse(NowPlayingLyrics.showsTopFade(scrollOffset: 1, activeIndex: 0))
        XCTAssertFalse(NowPlayingLyrics.showsTopFade(scrollOffset: -30, activeIndex: 0)) // overscroll bounce
        XCTAssertTrue(NowPlayingLyrics.showsTopFade(scrollOffset: 1.5, activeIndex: 0))
        XCTAssertTrue(NowPlayingLyrics.showsTopFade(scrollOffset: 0, activeIndex: 1))
    }

    func testNewSongResetsScrollOnce() {
        var r = NowPlayingLyricsReset()
        XCTAssertTrue(r.loaded(trackId: "a"))
        // Same song again (a reload): never moves the list.
        XCTAssertFalse(r.loaded(trackId: "a"))
        // Next song, even joined mid-way: its top, once (owner 11-13).
        XCTAssertTrue(r.loaded(trackId: "b"))
        XCTAssertFalse(r.loaded(trackId: "b"))
        // Back to the first song: it is new again.
        XCTAssertTrue(r.loaded(trackId: "a"))
    }

    func testRetryDelays() {
        XCTAssertEqual(NowPlayingLyrics.retryDelay(attempt: 0), 2)
        XCTAssertEqual(NowPlayingLyrics.retryDelay(attempt: 1), 4)
        XCTAssertEqual(NowPlayingLyrics.retryDelay(attempt: 2), 8)
        XCTAssertNil(NowPlayingLyrics.retryDelay(attempt: 3))
    }
}

final class NowPlayingDevicesTests: XCTestCase {
    private let me = DeviceInfo(id: "me", name: "Lukas's iPhone", kind: .phone, canPlay: true)
    private func device(_ id: String, _ name: String, _ kind: DeviceInfo.Kind, canPlay: Bool = true) -> ConnectedDevice {
        ConnectedDevice(id: id, name: name, kind: kind, canPlay: canPlay, active: false)
    }
    private func output(_ id: String, _ name: String, _ kind: DeviceInfo.Kind, online: Bool = true) -> OutputDevice {
        OutputDevice(id: id, name: name, kind: kind, canPlay: true, online: online)
    }

    func testOthersAreTheDevicesThatCanPlayWithoutThisPhone() {
        let all = [device("me", "iPhone", .phone), device("w", "Firefox", .web), device("s", "Scrobbler", .service, canPlay: false), device("tv", "Living room", .tv)]
        XCTAssertEqual(NowPlayingDevices.others(all, output: nil, me: "me").map(\.id), ["w", "tv"])
    }

    func testTheOutputStaysListedWhenItWentOffline() {
        let gone = output("d", "Desk", .desktop, online: false)
        XCTAssertEqual(NowPlayingDevices.others([device("me", "iPhone", .phone)], output: gone, me: "me").map(\.id), ["d"])
        // Not twice when it is connected, and never this phone.
        XCTAssertEqual(NowPlayingDevices.others([device("d", "Desk", .desktop)], output: gone, me: "me").map(\.id), ["d"])
        XCTAssertEqual(NowPlayingDevices.others([], output: output("me", "iPhone", .phone), me: "me"), [])
    }

    func testActiveIsThisPhoneUnlessItIsARemoteControl() {
        let here = NowPlayingDevices.active(output: output("me", "iPhone", .phone), remote: false, me: me)
        XCTAssertTrue(here.isThisPhone)
        XCTAssertEqual(NowPlayingDevices.name(here), "This Phone")
        XCTAssertEqual(NowPlayingDevices.subline(here), "Phone playback")
        XCTAssertEqual(NowPlayingDevices.icon(here), .devicePhone)
        let there = NowPlayingDevices.active(output: output("w", "Firefox", .web), remote: true, me: me)
        XCTAssertFalse(there.isThisPhone)
        XCTAssertEqual(NowPlayingDevices.name(there), "Firefox")
        // The session's device is gone: Play starts here, so here is what is shown.
        XCTAssertTrue(NowPlayingDevices.active(output: output("w", "Firefox", .web, online: false), remote: false, me: me).isThisPhone)
        XCTAssertTrue(NowPlayingDevices.active(output: nil, remote: false, me: me).isThisPhone)
    }

    func testIconsAndSublinesByKind() {
        func d(_ k: DeviceInfo.Kind) -> NowPlayingDevice { NowPlayingDevice(id: "x", name: "X", kind: k) }
        XCTAssertEqual(NowPlayingDevices.icon(d(.web)), .deviceLaptop)
        XCTAssertEqual(NowPlayingDevices.icon(d(.phone)), .devicePhone)
        XCTAssertEqual(NowPlayingDevices.icon(d(.desktop)), .deviceDesktop)
        XCTAssertEqual(NowPlayingDevices.icon(d(.tv)), .deviceTV)
        XCTAssertEqual(NowPlayingDevices.subline(d(.phone)), "Phone")
        XCTAssertEqual(NowPlayingDevices.subline(d(.desktop)), "Desktop")
        XCTAssertEqual(NowPlayingDevices.subline(d(.tv)), "Slopify TV")
        XCTAssertEqual(NowPlayingDevices.subline(d(.web)), "Slopify")
    }

    func testANetworkSpeakerShowsWhatItIs() {
        let kitchen = ConnectedDevice(id: "speakers:x", name: "Kitchen", kind: .speaker, canPlay: true, active: false, model: "Sonos One", volume: 20)
        let listed = NowPlayingDevices.others([kitchen], output: nil, me: "me")
        XCTAssertEqual(listed.map(NowPlayingDevices.subline), ["Sonos One"])
        XCTAssertEqual(listed.map(NowPlayingDevices.icon), [.deviceSpeaker])
    }
}

final class NowPlayingFromTests: XCTestCase {
    private func ctx(_ kind: PlayContext.Kind, _ name: String? = nil) -> PlayContext { PlayContext(kind: kind, id: "x", name: name) }

    func testTheContextNamesItself() {
        let fallback = NowPlayingFrom(kind: "PLAYING FROM", name: "Your Library")
        XCTAssertEqual(NowPlayingFrom.named(nil), fallback)
        XCTAssertEqual(NowPlayingFrom.named(ctx(.library)), fallback)
        XCTAssertEqual(NowPlayingFrom.named(ctx(.liked)), NowPlayingFrom(kind: "PLAYING FROM PLAYLIST", name: "Liked Songs"))
        XCTAssertEqual(NowPlayingFrom.named(ctx(.album, "OK Computer")), NowPlayingFrom(kind: "PLAYING FROM ALBUM", name: "OK Computer"))
        XCTAssertEqual(NowPlayingFrom.named(ctx(.artist, "Radiohead")), NowPlayingFrom(kind: "PLAYING FROM ARTIST", name: "Radiohead"))
        XCTAssertEqual(NowPlayingFrom.named(ctx(.playlist, "Mix")), NowPlayingFrom(kind: "PLAYING FROM PLAYLIST", name: "Mix"))
        XCTAssertEqual(NowPlayingFrom.named(ctx(.radio, "Creep Radio"))?.name, "Creep Radio")
        XCTAssertEqual(NowPlayingFrom.named(ctx(.radio))?.name, "Playlist")
        XCTAssertEqual(NowPlayingFrom.named(ctx(.tracks, "Daily Mix 1")), NowPlayingFrom(kind: "PLAYING FROM PLAYLIST", name: "Daily Mix 1"))
        XCTAssertEqual(NowPlayingFrom.named(ctx(.tracks)), fallback, "a list without a name never gets one")
    }

    /// An album just picked has no name until the server answers: the header keeps what it showed.
    func testHeaderWaitsForTheName() {
        let before = NowPlayingFrom(kind: "PLAYING FROM ARTIST", name: "Radiohead")
        XCTAssertNil(NowPlayingFrom.named(ctx(.album)))
        XCTAssertEqual(NowPlayingFrom.resolve(ctx(.album), previous: before), before)
        XCTAssertEqual(NowPlayingFrom.resolve(ctx(.album, "Kid A"), previous: before).name, "Kid A")
        XCTAssertEqual(NowPlayingFrom.resolve(ctx(.album, ""), previous: before), before)
    }

    func testModeCycles() {
        XCTAssertEqual(Session.Shuffle.off.nowPlayingNext, .on)
        XCTAssertEqual(Session.Shuffle.on.nowPlayingNext, .smart)
        XCTAssertEqual(Session.Shuffle.smart.nowPlayingNext, .off)
        XCTAssertEqual(Session.Repeat.all.nowPlayingNext, .one)
        XCTAssertEqual(Session.Repeat.one.nowPlayingGlyph, .one)
        XCTAssertEqual(Session.Shuffle.smart.nowPlayingGlyph, .smart)
        XCTAssertEqual(Session.Shuffle.unknown("x").nowPlayingGlyph, .off)
    }

    func testSleepState() {
        XCTAssertNil(NowPlayingMenus.sleepState(nil))
        XCTAssertEqual(NowPlayingMenus.sleepState(.at(5000))?.at, 5000)
        XCTAssertEqual(NowPlayingMenus.sleepState(.afterCurrent)?.endOfTrack, true)
    }
}

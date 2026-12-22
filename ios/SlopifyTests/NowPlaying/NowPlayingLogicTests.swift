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

    func testBreakStartsWhereALineEnds() {
        func timed(_ t: String, _ s: Double, _ e: Double) -> NowPlayingLyricLine { NowPlayingLyricLine(text: t, start: s, end: e) }
        // "b" ends at 9 and 8 s follow: the break starts at 9. "c" ends 2 s before "d": no break.
        // "d" has no end of its own (it lasts until the next line): the older rule, from its start.
        let input = [timed("a", 2, 4), timed("b", 5, 9), timed("c", 17, 19), timed("c2", 20, 22), timed("c3", 23, 25), timed("d", 26, 45), timed("e", 45, 49)]
        let out = NowPlayingLyrics.phoneLines(input, duration: 80)
        XCTAssertEqual(out.map(\.text), ["a", "b", "♪", "c", "c2", "c3", "d", "♪", "e", "♪"])
        XCTAssertEqual(out[2].start, 9)
        XCTAssertEqual(out[7].start, 31) // 26 + min(5, 19/2)
        // After the last line, when 10 s or more of the song are left.
        XCTAssertEqual(out[9].start, 49)
        XCTAssertEqual(NowPlayingLyrics.phoneLines(input, duration: 55).count, 9)
        XCTAssertEqual(NowPlayingLyrics.phoneLines(input).count, 9)
    }

    func testDotsCountDownTheLastThreeBars() {
        let bars = stride(from: 0.0, through: 30, by: 2).map { $0 }
        XCTAssertEqual(NowPlayingLyrics.dotTimes(from: 9, to: 20.1, bars: bars), [14, 16, 18])
        XCTAssertEqual(NowPlayingLyrics.dotTimes(from: 9, to: 13.5, bars: bars), [9, 10, 12])
        XCTAssertEqual(NowPlayingLyrics.dotTimes(from: 9, to: 18, bars: []), [9, 12, 15])
        let out = NowPlayingLyrics.phoneLines([line("a", 20), line("b", 22), line("c", 24)], bars: bars)
        XCTAssertEqual(out[0].dots, [14, 16, 18])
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

final class NowPlayingKaraokeTests: XCTestCase {
    /// A word whose characters each take 0.1 s from `start`.
    private func word(_ text: String, _ start: Double) -> KaraokeWord {
        let chars = text.enumerated().map { i, c in KaraokeChar(char: String(c), start: start + 0.1 * Double(i), end: start + 0.1 * Double(i + 1)) }
        return KaraokeWord(text: text, start: start, end: start + 0.1 * Double(text.count), chars: chars)
    }

    private func fills(_ p: NowPlayingKaraoke.Placed, _ t: Double) -> [Double] {
        p.pieces.map { (NowPlayingKaraoke.lit($0, at: t) * 1000).rounded() / 1000 }
    }

    func testWordsAreFoundInTheirLineInOrder() throws {
        let line = "Wait, wait  for the tide"
        let placed = try XCTUnwrap(NowPlayingKaraoke.place(line, [word("Wait,", 0), word("wait", 0.6), word("for", 1.1), word("the", 1.5), word("tide", 1.9)]))
        XCTAssertEqual(placed.pieces.map(\.before), ["", " ", "  ", " ", " "])
        XCTAssertEqual(placed.tail, "")
        XCTAssertEqual(placed.pieces.map { $0.before + $0.word.text }.joined() + placed.tail, line)
        // The same word twice is the first, then the next; what follows the last word is kept.
        let la = try XCTUnwrap(NowPlayingKaraoke.place("la la la!", [word("la", 0), word("la", 0.3), word("la", 0.6)]))
        XCTAssertEqual(la.pieces.map(\.before), ["", " ", " "])
        XCTAssertEqual(la.tail, "!")
        // An empty line, a line without words, words that are not the line's: lit as a whole line.
        XCTAssertNil(NowPlayingKaraoke.place("", []))
        XCTAssertNil(NowPlayingKaraoke.place("ooh", []))
        XCTAssertNil(NowPlayingKaraoke.place("Hello there", [word("Hello", 0), word("you", 0.6)]))
        XCTAssertNil(NowPlayingKaraoke.place("there Hello", [word("Hello", 0), word("there", 0.6)]))
        XCTAssertNil(NowPlayingKaraoke.place("Hello", [KaraokeWord(text: "", start: 0, end: 1)]))
    }

    func testALineFillsInCharacterByCharacterAndHoldsBetweenWords() throws {
        let p = try XCTUnwrap(NowPlayingKaraoke.place("Hey you", [word("Hey", 1), word("you", 2)]))
        XCTAssertEqual(fills(p, 0), [0, 0])
        XCTAssertEqual(fills(p, 1), [0, 0])
        XCTAssertEqual(fills(p, 1.05), [0.167, 0]) // half of the first of three characters
        XCTAssertEqual(fills(p, 1.25), [0.833, 0])
        XCTAssertEqual(fills(p, 1.3), [1, 0])
        XCTAssertEqual(fills(p, 1.7), [1, 0]) // between the words nothing moves
        XCTAssertEqual(fills(p, 2.15), [1, 0.5])
        XCTAssertEqual(fills(p, 99), [1, 1]) // a long break after the line: it stays lit
    }

    func testDrawnOutWordFillsEvenly() {
        // "away" over 1.58 s, the y alone 0.86 s of it.
        let at: [(Double, Double)] = [(0, 0.1), (0.1, 0.2), (0.2, 0.72), (0.72, 1.58)]
        let chars = zip(["a", "w", "a", "y"], at).map { KaraokeChar(char: $0.0, start: $0.1.0, end: $0.1.1) }
        let away = KaraokeWord(text: "away", start: 0, end: 1.58, chars: chars)
        XCTAssertTrue(NowPlayingKaraoke.held(away))
        let p = NowPlayingKaraoke.place("away", [away])!.pieces[0]
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.79), 0.5, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 1.58), 1, accuracy: 1e-9)
        // A short word with a long letter is not held.
        let of = KaraokeWord(text: "of", start: 0, end: 0.38, chars: [KaraokeChar(char: "o", start: 0, end: 0.32), KaraokeChar(char: "f", start: 0.32, end: 0.38)])
        XCTAssertFalse(NowPlayingKaraoke.held(of))
    }

    func testBetweenTwoCharactersTheFillHolds() throws {
        let w = KaraokeWord(text: "oh", start: 0, end: 1, chars: [.init(char: "o", start: 0, end: 0.2), .init(char: "h", start: 0.8, end: 1)])
        let p = try XCTUnwrap(NowPlayingKaraoke.place("oh", [w])).pieces[0]
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.1), 0.25, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.2), 0.5, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.5), 0.5, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.9), 0.75, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 1), 1)
    }

    func testCharactersAreAsWideAsTheyAreDrawn() throws {
        let p = try XCTUnwrap(NowPlayingKaraoke.place("il", [word("il", 0)])).pieces[0]
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.05), 0.25, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.05, cuts: [0.2, 1]), 0.1, accuracy: 1e-9)
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.15, cuts: [0.2, 1]), 0.6, accuracy: 1e-9)
        // A measurement of another word is not used.
        XCTAssertEqual(NowPlayingKaraoke.lit(p, at: 0.05, cuts: [0.2, 0.5, 1]), 0.25, accuracy: 1e-9)
    }

    func testMissingCharacterTimesFillEvenly() throws {
        let p = try XCTUnwrap(NowPlayingKaraoke.place("slowly", [KaraokeWord(text: "slowly", start: 1, end: 3)])).pieces[0]
        XCTAssertEqual([0.5, 1, 1.5, 2.5, 3, 4].map { NowPlayingKaraoke.lit(p, at: $0) }, [0, 0, 0.25, 0.75, 1, 1])
        // A word with no length lights at once.
        let q = try XCTUnwrap(NowPlayingKaraoke.place("x", [KaraokeWord(text: "x", start: 1, end: 1)])).pieces[0]
        XCTAssertEqual([0.999, 1, 1.001].map { NowPlayingKaraoke.lit(q, at: $0) }, [0, 1, 1])
        // Characters that do not spell the word, or none at all: the word's own times.
        let r = try XCTUnwrap(NowPlayingKaraoke.place("abcd", [KaraokeWord(text: "abcd", start: 0, end: 0.4, chars: [.init(char: "a", start: 0, end: 0.399)])])).pieces[0]
        XCTAssertEqual(NowPlayingKaraoke.lit(r, at: 0.2), 0.5, accuracy: 1e-9)
        let s = try XCTUnwrap(NowPlayingKaraoke.place("abcd", [KaraokeWord(text: "abcd", start: 0, end: 0.4, chars: [])])).pieces[0]
        XCTAssertEqual(NowPlayingKaraoke.lit(s, at: 0.1), 0.25, accuracy: 1e-9)
    }

    func testOverlappingTimesNeverMakeTheFillGoBack() throws {
        let w = KaraokeWord(text: "abc", start: 0, end: 0.6, chars: [.init(char: "a", start: 0, end: 0.3), .init(char: "b", start: 0.1, end: 0.2), .init(char: "c", start: 0.15, end: 0.6)])
        let p = try XCTUnwrap(NowPlayingKaraoke.place("abc", [w])).pieces[0]
        var last = 0.0
        for step in 0...70 {
            let f = NowPlayingKaraoke.lit(p, at: Double(step) / 100)
            XCTAssertTrue(f >= last && f <= 1, "at \(step): \(f) after \(last)")
            last = f
        }
        XCTAssertEqual(last, 1)
        // A character with no length counts from its moment on.
        let q = try XCTUnwrap(NowPlayingKaraoke.place("ab", [KaraokeWord(text: "ab", start: 0, end: 0.5, chars: [.init(char: "a", start: 0.1, end: 0.1), .init(char: "b", start: 0.3, end: 0.4)])])).pieces[0]
        XCTAssertEqual([0.05, 0.1, 0.2, 0.35, 0.45, 0.5].map { (NowPlayingKaraoke.lit(q, at: $0) * 1000).rounded() / 1000 }, [0, 0.5, 0.5, 0.75, 1, 1])
        // Two words sung over each other each fill in their own time.
        let both = try XCTUnwrap(NowPlayingKaraoke.place("you me", [word("you", 0), word("me", 0.1)]))
        XCTAssertEqual(fills(both, 0.2), [0.667, 0.5])
    }

    func testRightToLeftTextLightsWordByWord() throws {
        let p = try XCTUnwrap(NowPlayingKaraoke.place("שלום עולם", [word("שלום", 1), word("עולם", 2)]))
        XCTAssertEqual(p.pieces.map(\.whole), [true, true])
        XCTAssertEqual(fills(p, 0.999), [0, 0])
        XCTAssertEqual(fills(p, 1.05), [1, 0])
        XCTAssertEqual(fills(p, 2), [1, 1])
        XCTAssertTrue(NowPlayingKaraoke.isRightToLeft("مرحبا بالعالم"))
        XCTAssertFalse(NowPlayingKaraoke.isRightToLeft("Hello world, ça va? 你好"))
    }

    func testServerTimingBecomesLinesWithWords() throws {
        let timing = LyricsTiming(verified: true, source: "x", lines: [
            .init(startMs: 1000, endMs: 1900, text: "Hey you", words: [
                .init(startMs: 1000, endMs: 1300, text: "Hey", chars: [.init(char: "H", startMs: 1000, endMs: 1100), .init(char: "e", startMs: 1100, endMs: 1200), .init(char: "y", startMs: 1200, endMs: 1300)]),
                .init(startMs: 1500, endMs: 1900, text: "you"),
            ]),
            .init(startMs: 4000, endMs: 5000, text: "ooh", words: []),
        ])
        let l = Lyrics(kind: .synced, source: "file", lines: [.init(startMs: 900, text: "Hey you")], timing: timing)
        let out = NowPlayingLyrics.lines(l)
        XCTAssertEqual(out.map(\.text), ["Hey you", "ooh"])
        XCTAssertEqual(out.map(\.start), [1, 4])
        XCTAssertEqual(out.map(\.end), [1.9, 5])
        XCTAssertEqual(out[0].words?.pieces.map(\.word.text), ["Hey", "you"])
        XCTAssertEqual(out[0].words?.pieces[0].word.chars?.map(\.end), [1.1, 1.2, 1.3])
        XCTAssertNil(out[0].words?.pieces[1].word.chars)
        // A line without words lights as a whole.
        XCTAssertNil(out[1].words)
        // Reduce Motion: the lines as they are without word timing.
        XCTAssertEqual(NowPlayingLyrics.lines(l, wordByWord: false), [NowPlayingLyricLine(text: "Hey you", start: 0.9)])
        // The breaks' "♪" lines go between lines that keep their words.
        let far = Lyrics(kind: .synced, source: "x", lines: [], timing: LyricsTiming(verified: true, source: "x", lines: [
            .init(startMs: 20_000, endMs: 21_000, text: "a b", words: [.init(startMs: 20_000, endMs: 20_400, text: "a"), .init(startMs: 20_500, endMs: 21_000, text: "b")]),
        ]))
        let phone = NowPlayingLyrics.phoneLines(NowPlayingLyrics.lines(far))
        XCTAssertEqual(phone.map(\.text), ["♪", "a b"])
        XCTAssertNotNil(phone[1].words)
    }

    func testWhichLinesFill() {
        // The lit line, and the one before it until its last word is over.
        XCTAssertEqual([0, 1, 2, 3, 4].map { NowPlayingLyrics.stage(line: $0, active: 2) }, [.sung, .singing, .singing, .upcoming, .upcoming])
        XCTAssertEqual([0, 1].map { NowPlayingLyrics.stage(line: $0, active: -1) }, [.upcoming, .upcoming])
        XCTAssertEqual([0, 1].map { NowPlayingLyrics.stage(line: $0, active: 0) }, [.singing, .upcoming])
    }
}

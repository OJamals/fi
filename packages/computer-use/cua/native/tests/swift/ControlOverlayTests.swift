// WindowServer reports Quartz points and one owner for each live window number.
import AppKit
import Testing
@testable import CuaNative

@Test func indicatorTracksTheVerifiedWindowOnAnotherScreen() throws {
    let owner = ProcessIdentity(pid: 19, startedSeconds: 10, startedMicroseconds: 11)
    let target = ActivityTarget(process: owner, windowID: 42)
    let row: [String: Any] = [
        kCGWindowNumber as String: NSNumber(value: 42), kCGWindowOwnerPID as String: NSNumber(value: 19),
        kCGWindowIsOnscreen as String: true, kCGWindowLayer as String: 0,
        kCGWindowBounds as String: CGRect(x: -500, y: -100, width: 420, height: 260).dictionaryRepresentation
    ]
    let frame = try #require(ControlFrame(row: row, target: target, displayHeight: 900))
    #expect(frame.rect == CGRect(x: -500, y: 740, width: 420, height: 260))
    #expect(frame.point(WindowPoint(x: 13, y: 42)) == CGPoint(x: 13, y: 218))
    #expect(frame.point(WindowPoint(x: 420, y: 7)) == nil)
    #expect(frame.point(WindowPoint(x: -1, y: 98)) == nil)
    for (key, value) in [(kCGWindowNumber, 77), (kCGWindowOwnerPID, 4), (kCGWindowIsOnscreen, 0)] {
        var changed = row
        changed[key as String] = NSNumber(value: value)
        #expect(ControlFrame(row: changed, target: target, displayHeight: 900) == nil)
    }
}

/// This smoke check needs an unlocked graphical session and briefly shows its own empty window.
@Test(.enabled(if: ProcessInfo.processInfo.environment["FI_CONTROL_SMOKE"] == "1"))
@MainActor func indicatorFollowsTheTargetWithoutTakingFocus() async throws {
    let app = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 80, y: 200, width: 500, height: 214),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.orderFrontRegardless()
    defer { window.close() }
    let overlay = ControlOverlay()
    let owner = UUID()
    defer { overlay.dismiss(owner: owner) }
    let target = ActivityTarget(process: try NativePlatform.identity(getpid()), windowID: UInt32(window.windowNumber))
    let existing = Set(app.windows.filter(\.isVisible).map(\.windowNumber))
    let limit = ContinuousClock.now + .seconds(2)
    repeat {
        try await Task.sleep(for: .milliseconds(50))
        overlay.show(target, owner: owner, idle: .zero, input: PointerTarget(windowID: target.windowID,
            position: WindowPoint(x: 100, y: 70), gesture: .move))
    } while .now < limit && !app.windows.contains { $0.isVisible && $0 is NSPanel && !existing.contains($0.windowNumber) }
    let panel = try #require(app.windows.first { $0.isVisible && $0 is NSPanel && !existing.contains($0.windowNumber) })
    #expect(!panel.canBecomeKey && !panel.canBecomeMain && panel.ignoresMouseEvents)
    #expect(panel.frame.intersects(window.frame))
    let cursor = try #require(panel.contentView?.layer?.sublayers?.last)
    // WindowServer can adjust the title bar height as it presents the window.
    func tip() -> CGPoint { CGPoint(x: cursor.position.x, y: panel.frame.height - cursor.position.y) }
    let position = CGPoint(x: 100, y: 70)
    #expect(tip() == position)
    for gap in [8580, 3936] {
        let until = ContinuousClock.now + .milliseconds(gap)
        while .now < until {
            try await Task.sleep(for: .milliseconds(100))
            try #require(panel.isVisible && !cursor.isHidden && tip() == position)
        }
        overlay.show(target, owner: owner, idle: .zero)
    }
    overlay.show(target, owner: owner, idle: .milliseconds(200))
    #expect(tip() == position)
    let idle = ContinuousClock.now + .seconds(2)
    while panel.isVisible && .now < idle { try await Task.sleep(for: .milliseconds(50)) }
    #expect(!panel.isVisible)
    overlay.show(target, owner: owner, idle: .zero)
    #expect(panel.isVisible && tip() == position)
    let other = UUID()
    overlay.show(target, owner: other, idle: .zero)
    #expect(cursor.position.x == 16)
    overlay.dismiss(owner: owner)
    #expect(panel.isVisible)
    overlay.dismiss(owner: other)
    #expect(!panel.isVisible)
    overlay.show(target, owner: owner, idle: .zero)
    let id = target.windowID
    let original = try NativePlatform.ownedWindow(getpid(), id)
    #expect(original.isOnScreen)
    #expect(NativePlatform.frontWindow()?.pid != getpid())
    #expect(NativePlatform.window(kCGNullWindowID) == nil)
    #expect(throws: NativeFailure.self) { try NativePlatform.ownedWindow(-1, id) }

    let route = WindowRoute(owner: target.process, windowID: id, bounds: original.bounds)
    try WindowPointerInput.validateWindow(route)
    window.setFrameOrigin(CGPoint(x: window.frame.minX + 30, y: window.frame.minY))
    let moved = ContinuousClock.now + .seconds(2)
    while panel.frame.minX != window.frame.minX && .now < moved { try await Task.sleep(for: .milliseconds(50)) }
    #expect(panel.frame.minX == window.frame.minX)
    do {
        try WindowPointerInput.validateWindow(route)
        Issue.record("Pointer validation accepted the previous window location")
    } catch let failure as NativeFailure { #expect(failure.code == "WINDOW_CHANGED") }

    overlay.dismiss(owner: UUID())
    #expect(panel.isVisible)
    window.orderOut(nil)
    let end = ContinuousClock.now + .seconds(2)
    while panel.isVisible && .now < end { try await Task.sleep(for: .milliseconds(50)) }
    #expect(!panel.isVisible)
    let hidden = try NativePlatform.ownedWindow(getpid(), id)
    #expect(!hidden.isOnScreen)
    #expect(NativePlatform.topVisibleWindow(getpid()) != id)
    #expect(NativePlatform.applicationWindows(getpid()).contains { $0.windowID == id && $0.bounds == hidden.bounds })
}

@Test(arguments: [7.0, 14.5, 23.0])
func indicatorCentersOnActualTitleBarButtons(_ offset: Double) throws {
    let window = CGRect(x: -800, y: -140, width: 600, height: 420)
    let buttons = [16.0, 36.0, 56.0].map {
        CGRect(x: window.minX + $0, y: window.minY + offset, width: 14, height: 14)
    }
    let outline = try #require(WindowControls(window: window, buttons: buttons)?.outline)
    #expect(outline == CGRect(x: 12, y: 420 - offset - 18, width: 62, height: 22))
    #expect(WindowControls(window: window, buttons: []) == nil)
    #expect(WindowControls(window: window, buttons: [window.offsetBy(dx: 1, dy: 0)]) == nil)
}

@Test @MainActor func simulatedPointerKeepsItsTipOnTheTarget() throws {
    let target = ActivityTarget(process: ProcessIdentity(pid: 19, startedSeconds: 10, startedMicroseconds: 11), windowID: 42)
    let row: [String: Any] = [
        kCGWindowNumber as String: NSNumber(value: 42), kCGWindowOwnerPID as String: NSNumber(value: 19),
        kCGWindowIsOnscreen as String: true, kCGWindowLayer as String: 0,
        kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 640, height: 400).dictionaryRepresentation
    ]
    let frame = try #require(ControlFrame(row: row, target: target, displayHeight: 900))
    let pointer = SimulatedPointer(accent: NSColor.systemBlue.cgColor)
    let host = CALayer()
    host.frame = frame.rect
    host.addSublayer(pointer.layer)
    pointer.park(in: frame.rect.size, controls: CGRect(x: 10, y: 360, width: 72, height: 26))
    #expect(!pointer.layer.isHidden)
    #expect(pointer.layer.position.y < 360)
    let point = CGPoint(x: 639, y: 1)
    pointer.draw(point, .click(count: 2, holdMs: 0), frame: frame, reduced: true)
    #expect(pointer.arrow.convert(CGPoint.zero, to: host) == point)
    #expect(host.bounds.contains(pointer.layer.convert(pointer.badge.frame, to: host)))
    #expect(pointer.layer.animation(forKey: "travel") == nil)
    #expect(pointer.ring.animation(forKey: "click")?.repeatCount == 2)
    pointer.park(in: frame.rect.size, controls: nil)
    #expect(pointer.layer.position == point)
    pointer.draw(point, .drag(to: WindowPoint(x: 120, y: 50), durationMs: 250), frame: frame, reduced: false)
    #expect(pointer.layer.position == CGPoint(x: 120, y: 350))
    #expect(pointer.layer.animation(forKey: "travel") != nil)
    pointer.resize(from: frame.rect.size, to: CGSize(width: 638, height: 402))
    #expect(pointer.layer.position == CGPoint(x: 120, y: 352))
    pointer.resize(from: CGSize(width: 638, height: 402), to: CGSize(width: 100, height: 80))
    #expect(pointer.layer.isHidden)
    #expect(pointer.layer.animationKeys() == nil)
}

@Test func feedbackDismissalCannotSelectAnotherConnection() throws {
    let request = try NativeRequest(data: Data(#"{"id":"1","method":"dismissControlOverlay","params":{}}"#.utf8))
    #expect(try RequestParameters(request).values.isEmpty)
    let foreign = try NativeRequest(data: Data(#"{"id":"2","method":"dismissControlOverlay","params":{"owner":"other"}}"#.utf8))
    #expect(throws: NativeFailure.self) { try RequestParameters(foreign) }
}

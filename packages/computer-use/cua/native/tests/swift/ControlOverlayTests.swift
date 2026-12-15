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
        overlay.show(target, owner: owner, input: PointerTarget(windowID: target.windowID,
            position: WindowPoint(x: 100, y: 70), gesture: .move))
    } while .now < limit && !app.windows.contains { $0.isVisible && $0 is NSPanel && !existing.contains($0.windowNumber) }
    let panel = try #require(app.windows.first { $0.isVisible && $0 is NSPanel && !existing.contains($0.windowNumber) })
    #expect(!panel.canBecomeKey && !panel.canBecomeMain && panel.ignoresMouseEvents)
    #expect(panel.frame.intersects(window.frame))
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

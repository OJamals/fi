// Exercise window-directed wheel delivery with an isolated two-pane test window.
import AppKit
import Testing
@testable import CuaNative

@MainActor private final class ScrollDocument: NSView {
    override var isFlipped: Bool { true }
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FI_CONTROL_SMOKE"] == "1"))
@MainActor func windowWheelScrollsOnlyTheTargetPane() async throws {
    let app = NSApplication.shared
    let window = NSWindow(contentRect: CGRect(x: 90, y: 140, width: 480, height: 270),
                          styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let content = try #require(window.contentView)
    func pane(x: CGFloat) -> NSScrollView {
        let view = NSScrollView(frame: CGRect(x: x, y: 0, width: 240, height: 270))
        view.documentView = ScrollDocument(frame: CGRect(x: 0, y: 0, width: 220, height: 3000))
        view.hasVerticalScroller = true
        content.addSubview(view)
        return view
    }
    let left = pane(x: 0)
    let right = pane(x: 240)
    window.orderFrontRegardless()
    try await Task.sleep(for: .milliseconds(100))
    let owner = try NativePlatform.identity(getpid())
    let id = UInt32(window.windowNumber)
    let route = WindowRoute(owner: owner, windowID: id, bounds: try NativePlatform.ownedWindow(getpid(), id).bounds)
    let pointer = WindowPointerInput(poster: PIDEventPoster())
    func scroll(_ y: Int32) async throws {
        try pointer.scroll(in: route, at: WindowPoint(x: 360, y: 135), deltaLinesX: 0, deltaLinesY: y)
        let deadline = ContinuousClock.now + .milliseconds(400)
        repeat {
            while let event = app.nextEvent(matching: .any, until: .distantPast, inMode: .default, dequeue: true) {
                app.sendEvent(event)
            }
            try await Task.sleep(for: .milliseconds(10))
        } while .now < deadline
    }
    let origin = right.contentView.bounds.minY
    try await scroll(-8)
    let down = right.contentView.bounds.minY
    try #require(down > origin)
    try await scroll(8)
    #expect(right.contentView.bounds.minY < down)
    #expect(left.contentView.bounds.minY == 0)
}

@Test func viewportSkipsClampedRowsAndStillVisitsVisibleChildren() throws {
    let nodes = (100...105).map { AXUIElementCreateApplication(Int32($0)) }
    let viewport = WindowBounds(x: -800, y: 100, width: 500, height: 400)
    let frames: [WindowBounds?] = [
        nil, WindowBounds(x: -760, y: 100, width: 300, height: 1),
        WindowBounds(x: -760, y: 90, width: 300, height: 18),
        WindowBounds(x: -500, y: 140, width: 1, height: 60),
        WindowBounds(x: -440, y: 500, width: 100, height: 28),
        WindowBounds(x: -450, y: 151, width: 45, height: 27),
    ]
    let projection = try AXTreeProjection.project(roots: AXObservedChildren(entries: [nodes[0]]), focusedWindowID: 7,
        windowScoped: true, maxElements: 20, maxDepth: 10, includeMenus: false, details: false, viewport: viewport,
        checkCancellation: {}) { element in
        let index = try #require(nodes.firstIndex(of: element))
        return AXReadNode(text: AXTextNode(index: nil, role: "AXButton", title: "Row \(index)", value: nil,
            description: nil, actions: ["AXPress"], enabled: true, valueWritable: nil, selectionWritable: nil,
            selected: nil, selectedRange: nil, selectedText: nil, bounds: frames[index]),
            children: AXObservedChildren(entries: index == 0 ? nodes.dropFirst().map(Optional.some) : []))
    }
    #expect(projection.tree.contains("viewport=window-intersection"))
    #expect(projection.elements.map { $0["title"] } == [.string("Row 2"), .string("Row 5")])
    #expect(projection.indexed[1] == nodes[5])
    #expect(!projection.truncated)
}

@Test func viewportRequiresWindowAndBoolean() throws {
    func read(_ params: [String: JSONValue]) throws -> AXTreeReadOptions {
        let values: [String: JSONValue] = ["appHandle": .string("fixture"), "maxElements": .number(100), "maxDepth": .number(20)]
        let request = JSONValue.object(["id": .string("read"), "method": .string("getState"),
            "params": .object(values.merging(params) { _, new in new })])
        return try AXTreeReadOptions(RequestParameters(NativeRequest(data: JSONEncoder().encode(request))))
    }
    #expect(throws: NativeFailure.self) { try read(["viewport": .bool(true)]) }
    #expect(throws: NativeFailure.self) { try read(["viewport": .string("yes"), "windowId": .string("7")]) }
    #expect(try read(["windowId": .string("7"), "viewport": .bool(true)]).viewport)
}

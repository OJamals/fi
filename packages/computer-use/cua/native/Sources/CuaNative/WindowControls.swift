// Window controls use screen coordinates with a top-left origin. The panel uses a bottom-left origin.
import ApplicationServices
import Foundation

struct WindowControls: Equatable, Sendable {
    let outline: CGRect

    init?(window: CGRect, buttons: [CGRect]) {
        guard !buttons.isEmpty, buttons.allSatisfy({ !$0.isEmpty && window.contains($0) }) else { return nil }
        let group = buttons.reduce(CGRect.null) { $0.union($1) }
        let local = CGRect(x: group.minX - window.minX, y: window.maxY - group.maxY,
                           width: group.width, height: group.height)
        // Keep padding symmetric even for a title bar that touches the window's edge.
        let padding = min(4, local.minX - 2, window.width - local.maxX - 2,
                          local.minY - 2, window.height - local.maxY - 2)
        guard padding > 0 else { return nil }
        outline = local.insetBy(dx: -padding, dy: -padding)
    }

    /// Short, cancellable AX reads run off the UI actor and never hold up input dispatch.
    static func measure(_ target: ActivityTarget, size: CGSize) async -> WindowControls? {
        guard AXIsProcessTrusted(), (try? NativePlatform.verify(target.process)) != nil else { return nil }
        let ax = AXAccess.forInputObservation()
        guard let window = try? ax.exposedWindows(target.process.pid).first(where: { $0.id == target.windowID })?.element,
              let bounds = try? ax.bounds(window), bounds.width == size.width, bounds.height == size.height else { return nil }
        var buttons: [CGRect] = []
        do {
            let expand = try ax.element(window, "AXZoomButton") ?? ax.element(window, "AXFullScreenButton")
            for button in try [ax.element(window, "AXCloseButton"), ax.element(window, "AXMinimizeButton"), expand].compactMap({ $0 }) {
                guard let box = try ax.bounds(button) else { return nil }
                buttons.append(CGRect(x: box.x, y: box.y, width: box.width, height: box.height))
            }
        } catch { return nil }
        return WindowControls(window: CGRect(origin: CGPoint(x: bounds.x, y: bounds.y), size: size), buttons: buttons)
    }
}

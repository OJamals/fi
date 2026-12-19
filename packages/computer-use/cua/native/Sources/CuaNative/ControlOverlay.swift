// The helper draws feedback above the target without taking focus or posting input.
import AppKit
import QuartzCore

@MainActor private final class ControlPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }
}

struct ControlFrame: Equatable {
    let rect: CGRect
    let level: Int

    init?(row: [String: Any], target: ActivityTarget, displayHeight: CGFloat) {
        guard row[kCGWindowOwnerPID as String] as? Int32 == target.process.pid,
              row[kCGWindowNumber as String] as? UInt32 == target.windowID,
              row[kCGWindowIsOnscreen as String] as? Bool == true,
              let bounds = row[kCGWindowBounds as String] as? [String: NSNumber],
              let box = CGRect(dictionaryRepresentation: bounds as CFDictionary),
              box.width > 0, box.height > 0,
              let layer = row[kCGWindowLayer as String] as? Int else { return nil }
        rect = CGRect(x: box.minX, y: displayHeight - box.maxY, width: box.width, height: box.height)
        level = layer
    }

    func point(_ location: WindowPoint) -> CGPoint? {
        guard location.x >= 0, location.x < rect.width, location.y >= 0, location.y < rect.height else { return nil }
        return CGPoint(x: location.x, y: rect.height - location.y)
    }
}

/// The shared desktop scheduler owns one indicator. Only the most recent connection may dismiss it.
@MainActor final class ControlOverlay {
    private let panel = ControlPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                     backing: .buffered, defer: false)
    private let root = CALayer()
    private let outline = CALayer()
    private let pointer: SimulatedPointer
    private var measuring: Task<Void, Never>?
    private let accent = NSColor(srgbRed: 0.17, green: 0.38, blue: 0.99, alpha: 1).cgColor
    private var target: ActivityTarget?
    private var owner: UUID?
    private var tracking: Task<Void, Never>?
    private var expires: ContinuousClock.Instant?

    init() {
        pointer = SimulatedPointer(accent: accent)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        panel.sharingType = .none
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.ignoresCycle, .fullScreenAuxiliary, .transient, .moveToActiveSpace]
        let view = NSView()
        view.layer = root
        view.wantsLayer = true
        panel.contentView = view
        root.borderWidth = 2
        root.borderColor = accent
        root.cornerRadius = 12
        root.masksToBounds = true
        outline.borderWidth = 1.5
        outline.borderColor = accent
        outline.isHidden = true
        root.addSublayer(outline)
        root.addSublayer(pointer.layer)
    }

    func show(_ next: ActivityTarget, owner: UUID, idle: Duration, input: PointerTarget? = nil) {
        let changed = target != next || self.owner != owner
        if changed { resetFeedback() }
        self.owner = owner
        target = next
        guard let frame = follow(next, order: true, refreshControls: changed || tracking == nil || outline.isHidden) else { dismiss(owner: owner); return }
        if let input, input.windowID == next.windowID, let point = frame.point(input.position) {
            pointer.draw(point, input.gesture, frame: frame, reduced: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        }
        expires = idle == .zero ? nil : .now + idle + .milliseconds(input?.gesture.milliseconds ?? 0)
        if tracking == nil {
            tracking = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(125)) } catch { return }
                    guard let self, let target = self.target, let owner = self.owner else { return }
                    if let expires = self.expires, .now >= expires {
                        self.hide()
                        return
                    }
                    if self.follow(target) == nil {
                        self.dismiss(owner: owner)
                        return
                    }
                }
            }
        }
    }

    func dismiss(owner: UUID) {
        guard self.owner == owner else { return }
        hide()
        self.owner = nil
        target = nil
        resetFeedback()
    }

    /// An idle turn can resume at its last point after verifying the same window and process.
    private func hide() {
        tracking?.cancel()
        tracking = nil
        measuring?.cancel()
        measuring = nil
        panel.orderOut(nil)
    }

    private func resetFeedback() {
        measuring?.cancel()
        measuring = nil
        outline.isHidden = true
        pointer.reset()
    }

    private func measureControls(_ target: ActivityTarget, size: CGSize) {
        measuring = Task { [weak self] in
            let controls = await WindowControls.measure(target, size: size)
            guard !Task.isCancelled, let self, self.target == target, panel.frame.size == size else { return }
            measuring = nil
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            if let controls {
                outline.isHidden = false
                outline.frame = controls.outline
                outline.cornerRadius = controls.outline.height / 2
                pointer.park(in: size, controls: controls.outline)
            }
            CATransaction.commit()
        }
    }

    private func follow(_ target: ActivityTarget, order: Bool = false, refreshControls: Bool = false) -> ControlFrame? {
        guard NativePlatform.sessionLocked() == false,
              (try? NativePlatform.verify(target.process)) != nil,
              let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, target.windowID) as? [[String: Any]],
              let row = rows.first, let frame = ControlFrame(row: row, target: target,
                  displayHeight: CGDisplayBounds(CGMainDisplayID()).height) else { return nil }
        let resized = panel.frame.size != frame.rect.size
        if resized || pointer.layer.isHidden {
            measuring?.cancel()
            measuring = nil
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            outline.isHidden = true
            pointer.resize(from: panel.frame.size, to: frame.rect.size)
            pointer.park(in: frame.rect.size, controls: nil)
            CATransaction.commit()
        }
        if panel.frame != frame.rect { panel.setFrame(frame.rect, display: false) }
        if measuring == nil && (resized || refreshControls) { measureControls(target, size: frame.rect.size) }
        let level = NSWindow.Level(rawValue: frame.level)
        if panel.level != level { panel.level = level }
        if order || !panel.isVisible { panel.order(.above, relativeTo: Int(target.windowID)) }
        return frame
    }
}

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
    private let label = CATextLayer()
    private let outline = CALayer()
    private let pointer = CAShapeLayer()
    private let pulse = CAShapeLayer()
    private let accent = NSColor(srgbRed: 0.17, green: 0.38, blue: 0.99, alpha: 1).cgColor
    private var target: ActivityTarget?
    private var owner: UUID?
    private var tracking: Task<Void, Never>?
    private var expires = ContinuousClock.now
    private var position: CGPoint?

    init() {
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
        outline.cornerRadius = 11
        label.string = "fi"
        label.font = NSFont.systemFont(ofSize: 12, weight: .semibold)
        label.fontSize = 12
        label.alignmentMode = .center
        label.foregroundColor = NSColor.white.cgColor
        label.backgroundColor = accent
        label.cornerRadius = 7
        label.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        label.contentsScale = 2
        let arrow = CGMutablePath()
        arrow.addLines(between: [.zero, .init(x: 3, y: -22), .init(x: 8, y: -15),
                                 .init(x: 13, y: -24), .init(x: 17, y: -22),
                                 .init(x: 12, y: -13), .init(x: 21, y: -13)])
        arrow.closeSubpath()
        pointer.path = arrow
        pointer.lineJoin = .round
        pointer.lineWidth = 2
        pointer.fillColor = accent
        pointer.strokeColor = NSColor.white.cgColor
        pointer.shadowOpacity = 0.28
        pointer.shadowRadius = 2
        pointer.shadowOffset = CGSize(width: 0, height: -1)
        pointer.shadowPath = arrow
        pulse.path = CGPath(ellipseIn: CGRect(x: -15, y: -15, width: 30, height: 30), transform: nil)
        pulse.fillColor = NSColor.clear.cgColor
        pulse.strokeColor = accent
        pulse.lineWidth = 2
        pulse.opacity = 0
        pointer.isHidden = true
        for layer in [outline, label, pulse, pointer] { root.addSublayer(layer) }
    }

    func show(_ next: ActivityTarget, owner: UUID, input: PointerTarget? = nil) {
        let changed = target != next || self.owner != owner
        if changed { resetPointer() }
        self.owner = owner
        target = next
        guard let frame = follow(next) else { dismiss(owner: owner); return }
        if let input, input.windowID == next.windowID, let point = frame.point(input.position) {
            draw(point, input.gesture, frame: frame)
        }
        expires = .now + .milliseconds(2800 + (input?.gesture.milliseconds ?? 0))
        if tracking == nil {
            tracking = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(125)) } catch { return }
                    guard let self, let target = self.target, let owner = self.owner else { return }
                    if .now >= self.expires || self.follow(target) == nil {
                        self.dismiss(owner: owner)
                        return
                    }
                }
            }
        }
    }

    func dismiss(owner: UUID) {
        guard self.owner == owner else { return }
        tracking?.cancel()
        tracking = nil
        self.owner = nil
        target = nil
        resetPointer()
        panel.orderOut(nil)
    }

    private func resetPointer() {
        pointer.removeAllAnimations()
        pulse.removeAllAnimations()
        pointer.isHidden = true
        position = nil
    }

    private func follow(_ target: ActivityTarget) -> ControlFrame? {
        guard NativePlatform.sessionLocked() == false,
              (try? NativePlatform.verify(target.process)) != nil,
              let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, target.windowID) as? [[String: Any]],
              let row = rows.first, let frame = ControlFrame(row: row, target: target,
                  displayHeight: CGDisplayBounds(CGMainDisplayID()).height) else { return nil }
        if panel.frame != frame.rect {
            if panel.frame.size != frame.rect.size { resetPointer() }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            panel.setFrame(frame.rect, display: false)
            outline.isHidden = frame.rect.width < 80 || frame.rect.height < 50
            outline.frame = CGRect(x: 6, y: frame.rect.height - 28, width: 68, height: 24)
            label.frame = CGRect(x: outline.isHidden ? 6 : 28, y: frame.rect.height - (outline.isHidden ? 16 : 43), width: 24, height: 16)
            CATransaction.commit()
        }
        let level = NSWindow.Level(rawValue: frame.level)
        if panel.level != level { panel.level = level }
        panel.order(.above, relativeTo: Int(target.windowID))
        return frame
    }

    private func draw(_ start: CGPoint, _ gesture: PointerGesture, frame: ControlFrame) {
        let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let origin = position.map { pointer.presentation()?.position ?? $0 } ?? CGPoint(x: label.frame.midX, y: label.frame.minY)
        var end = start
        var duration = 0.0
        var click = false
        switch gesture {
        case .move: break
        case .click: click = true
        case .drag(let to, let ms):
            end = frame.point(to) ?? start
            duration = Double(ms) / 1000
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pointer.removeAllAnimations()
        pulse.removeAllAnimations()
        pointer.isHidden = false
        pointer.position = end
        pulse.position = start
        let travel = reduced || origin == start ? 0 : 0.13
        if !reduced && (travel > 0 || duration > 0) {
            let motion = CAKeyframeAnimation(keyPath: "position")
            motion.values = duration > 0 && travel > 0 ? [origin, start, end] : [travel > 0 ? origin : start, end]
            if motion.values?.count == 3 { motion.keyTimes = [0, NSNumber(value: travel / (duration + travel)), 1] }
            motion.duration = duration + travel
            pointer.add(motion, forKey: "travel")
        }
        if click {
            let flash = CABasicAnimation(keyPath: "opacity")
            flash.fromValue = 1
            flash.toValue = 0
            flash.beginTime = CACurrentMediaTime() + travel
            flash.duration = 0.3
            pulse.add(flash, forKey: "click")
        }
        position = end
        CATransaction.commit()
    }
}

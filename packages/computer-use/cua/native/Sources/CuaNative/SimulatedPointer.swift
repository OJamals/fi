// The layer's origin is the exact input point. Only its artwork changes sides at window edges.
import AppKit
import QuartzCore

@MainActor final class SimulatedPointer {
    let layer = CALayer()
    let arrow = CAShapeLayer()
    let badge = CALayer()
    let ring = CAShapeLayer()
    private var parked = true

    init(accent: CGColor) {
        layer.bounds = CGRect(x: -56, y: -46, width: 112, height: 92)
        let path = CGMutablePath()
        path.addLines(between: [.zero, .init(x: 3, y: -26), .init(x: 9, y: -19),
                                .init(x: 15, y: -29), .init(x: 20, y: -26),
                                .init(x: 14, y: -16), .init(x: 25, y: -15)])
        path.closeSubpath()
        arrow.bounds = CGRect(x: -28, y: -32, width: 56, height: 64)
        arrow.path = path
        arrow.lineJoin = .round
        arrow.lineWidth = 2.4
        arrow.fillColor = accent
        arrow.strokeColor = NSColor.white.cgColor
        arrow.shadowOpacity = 0.36
        arrow.shadowRadius = 2.5
        arrow.shadowOffset = CGSize(width: 0, height: -1)
        arrow.shadowPath = path

        let label = CATextLayer()
        label.string = "fi"
        label.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        label.fontSize = 13
        label.alignmentMode = .center
        label.foregroundColor = NSColor.white.cgColor
        badge.backgroundColor = accent
        badge.cornerRadius = 9
        badge.borderWidth = 1.5
        badge.borderColor = NSColor.white.cgColor
        badge.bounds = CGRect(x: 0, y: 0, width: 27, height: 19)
        label.contentsScale = 2
        label.frame = badge.bounds.offsetBy(dx: 0, dy: -2)
        badge.addSublayer(label)

        ring.bounds = CGRect(x: -23, y: -23, width: 46, height: 46)
        ring.path = CGPath(ellipseIn: ring.bounds.insetBy(dx: 2, dy: 2), transform: nil)
        ring.fillColor = accent.copy(alpha: 0.16)
        ring.strokeColor = accent
        ring.lineWidth = 2.5
        ring.opacity = 0
        for child in [ring, arrow, badge] { layer.addSublayer(child) }
        layer.isHidden = true
    }

    func reset() {
        layer.removeAllAnimations()
        ring.removeAllAnimations()
        layer.isHidden = true
        parked = true
    }

    /// Keep the last window-relative target when the title bar settles or the window resizes.
    func resize(from old: CGSize, to size: CGSize) {
        guard !parked else { return }
        let point = CGPoint(x: layer.position.x, y: layer.position.y + size.height - old.height)
        guard point.x < size.width, point.y > 0 else { reset(); return }
        layer.removeAllAnimations()
        place(at: point, in: size)
    }

    func park(in size: CGSize, controls: CGRect?) {
        guard parked else { return }
        let rest = controls.map { $0.minY - 8 } ?? size.height - 48
        let point = CGPoint(x: min(16, size.width / 2), y: max(size.height / 2, rest))
        place(at: point, in: size)
    }

    private func place(at point: CGPoint, in size: CGSize) {
        let left = size.width - point.x < 56 && point.x > size.width / 2
        let above = point.y < 46 && point.y < size.height / 2
        arrow.setAffineTransform(CGAffineTransform(scaleX: left ? -1 : 1, y: above ? -1 : 1))
        badge.position = CGPoint(x: left ? -36 : 36, y: above ? 32 : -32)
        badge.isHidden = size.width < 110 || size.height < 90
        layer.position = point
        layer.isHidden = false
    }

    func draw(_ start: CGPoint, _ gesture: PointerGesture, frame: ControlFrame, reduced: Bool) {
        let origin = layer.presentation()?.position ?? layer.position
        let travel = reduced || origin == start ? 0.0 : 0.18
        var end = start
        var duration = 0.0
        var presses = 0
        switch gesture {
        case .move: break
        case .click(let count, _): presses = count
        case .drag(let to, let ms):
            end = frame.point(to) ?? start
            duration = Double(ms) / 1000
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        reset()
        parked = false
        place(at: end, in: frame.rect.size)
        if !reduced && (travel > 0 || duration > 0) {
            let motion = CAKeyframeAnimation(keyPath: "position")
            let ease = CAMediaTimingFunction(name: .easeInEaseOut)
            let linear = CAMediaTimingFunction(name: .linear)
            if duration > 0 && travel > 0 {
                motion.values = [origin, start, end]
                motion.keyTimes = [0, NSNumber(value: travel / (duration + travel)), 1]
                motion.timingFunctions = [ease, linear]
            } else {
                motion.values = [origin, end]
                motion.timingFunctions = [duration > 0 ? linear : ease]
            }
            motion.duration = duration + travel
            layer.add(motion, forKey: "travel")
        }
        if presses > 0 {
            let pulse = CAAnimationGroup()
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = 1
            fade.toValue = 0
            fade.duration = presses > 1 ? 0.24 : 0.42
            let expand = CABasicAnimation(keyPath: "transform.scale")
            expand.fromValue = 0.32
            expand.toValue = 1
            expand.duration = fade.duration
            pulse.animations = reduced ? [fade] : [fade, expand]
            pulse.beginTime = CACurrentMediaTime() + travel
            pulse.duration = fade.duration
            pulse.repeatCount = Float(presses)
            ring.add(pulse, forKey: "click")
        }
        CATransaction.commit()
    }
}

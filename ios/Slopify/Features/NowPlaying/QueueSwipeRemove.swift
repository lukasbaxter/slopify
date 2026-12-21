import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Swipe left on an upcoming queue row to take it out (with Undo). The mirror image of the
/// track rows' swipe right to queue, with the same distances and feel (`SwipeToQueue`).
enum QueueSwipeRemove {
    /// Leftward and more horizontal than vertical (45 degrees).
    static func isLeftward(_ d: CGPoint) -> Bool { d.x < 0 && -d.x > abs(d.y) }

    /// The early-fail rule while the pan is still deciding: vertical or rightward movement,
    /// so the list scroll and the swipe down never wait on it.
    static func shouldFailEarly(_ translation: CGPoint) -> Bool {
        SwipeToQueue.shouldFailEarly(CGPoint(x: -translation.x, y: translation.y))
    }

    /// The pan may begin: before the 450 ms menu press, moving left, and no row is being reordered.
    static func shouldBegin(translation: CGPoint, velocity: CGPoint, heldFor: TimeInterval, enabled: Bool) -> Bool {
        guard enabled, heldFor < Gestures.longPressDuration else { return false }
        return isLeftward(translation == .zero ? velocity : translation)
    }
}

/// The row's pan. The list scroll and the page's swipe down wait for it to fail, which it does
/// within 6 pt of a vertical or rightward move.
final class QueueSwipeRemoveRecognizer: UIPanGestureRecognizer {
    private(set) var downAt: TimeInterval = 0
    private var startPoint: CGPoint = .zero
    private var tracking = false

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        if !tracking, let t = touches.first {
            tracking = true
            downAt = t.timestamp
            startPoint = t.location(in: nil)
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if state == .possible, let t = touches.first {
            let p = t.location(in: nil)
            if QueueSwipeRemove.shouldFailEarly(CGPoint(x: p.x - startPoint.x, y: p.y - startPoint.y)) {
                state = .failed
                return
            }
        }
        super.touchesMoved(touches, with: event)
    }

    override func reset() {
        super.reset()
        tracking = false
    }

    override func shouldBeRequiredToFail(by other: UIGestureRecognizer) -> Bool {
        if other is QueueSwipeRemoveRecognizer { return false }
        if other is UIPanGestureRecognizer { return true }
        return super.shouldBeRequiredToFail(by: other)
    }
}

private struct QueueSwipeRemoveGesture: UIGestureRecognizerRepresentable {
    var enabled: () -> Bool
    var changed: (CGFloat) -> Void
    var ended: (_ cancelled: Bool) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var enabled: () -> Bool = { false }

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            MainActor.assumeIsolated {
                guard let pan = g as? QueueSwipeRemoveRecognizer else { return false }
                return QueueSwipeRemove.shouldBegin(translation: pan.translation(in: nil), velocity: pan.velocity(in: nil),
                                                    heldFor: ProcessInfo.processInfo.systemUptime - pan.downAt, enabled: enabled())
            }
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> QueueSwipeRemoveRecognizer {
        let g = QueueSwipeRemoveRecognizer()
        g.maximumNumberOfTouches = 1
        g.delegate = context.coordinator
        context.coordinator.enabled = enabled
        return g
    }

    func updateUIGestureRecognizer(_ g: QueueSwipeRemoveRecognizer, context: Context) {
        context.coordinator.enabled = enabled
        if g.delegate !== context.coordinator { g.delegate = context.coordinator }
    }

    func handleUIGestureRecognizerAction(_ g: QueueSwipeRemoveRecognizer, context: Context) {
        switch g.state {
        case .began, .changed: changed(max(0, -g.translation(in: g.view).x))
        case .ended: ended(false)
        case .cancelled, .failed: ended(true)
        default: break
        }
    }
}

/// The row follows the finger to the left; a bin grows in the gap on the right and turns red
/// at the threshold (haptic tick); letting go past it slides the row out and runs `onRemove`.
/// Otherwise it springs back.
private struct QueueSwipeRemoveModifier: ViewModifier {
    var enabled: () -> Bool
    var onRemove: () -> Void

    @Environment(\.theme) private var theme
    @State private var dx: CGFloat = 0
    @State private var armed = false
    @State private var width: CGFloat = 0
    @State private var leaving = false

    func body(content: Content) -> some View {
        let t = SwipeToQueue.threshold(width: width)
        let shown = leaving ? width + 32 : SwipeToQueue.displayOffset(dx, threshold: t)
        content
            .offset(x: -shown)
            .background(alignment: .trailing) {
                if shown > 0, !leaving { glyph(progress: SwipeToQueue.progress(dx, threshold: t), band: shown) }
            }
            .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
            .gesture(QueueSwipeRemoveGesture(enabled: enabled, changed: { x in
                let now = SwipeToQueue.isArmed(x, threshold: SwipeToQueue.threshold(width: width))
                if now && !armed { Haptics.tick() }
                armed = now
                dx = x
            }, ended: { cancelled in
                if !cancelled && armed {
                    armed = false
                    withAnimation(.easeOut(duration: 0.18)) { leaving = true }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { onRemove() }
                } else {
                    armed = false
                    withAnimation(Motion.snapBack) { dx = 0 }
                }
            }))
    }

    private func glyph(progress p: CGFloat, band: CGFloat) -> some View {
        IconView(.trash, size: 24)
            .foregroundStyle(armed ? theme.danger : theme.fgSub)
            .scaleEffect(0.6 + 0.4 * p)
            .opacity(0.3 + 0.7 * p)
            .frame(width: band)
            .frame(maxHeight: .infinity)
            .clipped()
            .animation(.easeOut(duration: 0.12), value: armed)
            .accessibilityHidden(true)
    }
}

extension View {
    /// Swipe left to remove. `enabled` is asked when a swipe starts.
    func queueSwipeRemove(enabled: @escaping () -> Bool, onRemove: @escaping () -> Void) -> some View {
        modifier(QueueSwipeRemoveModifier(enabled: enabled, onRemove: onRemove))
    }
}

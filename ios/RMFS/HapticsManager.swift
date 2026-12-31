import UIKit

/// Thin wrapper around UIKit feedback generators for the bridge's `haptic` action.
enum HapticsManager {
    private static let light = UIImpactFeedbackGenerator(style: .light)
    private static let medium = UIImpactFeedbackGenerator(style: .medium)
    private static let heavy = UIImpactFeedbackGenerator(style: .heavy)
    private static let notification = UINotificationFeedbackGenerator()
    private static let selection = UISelectionFeedbackGenerator()

    static func play(_ kind: String) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { play(kind) }
            return
        }
        switch kind {
        case "medium":
            medium.prepare(); medium.impactOccurred()
        case "heavy":
            heavy.prepare(); heavy.impactOccurred()
        case "success":
            notification.prepare(); notification.notificationOccurred(.success)
        case "warning":
            notification.prepare(); notification.notificationOccurred(.warning)
        case "error":
            notification.prepare(); notification.notificationOccurred(.error)
        case "click":
            selection.prepare(); selection.selectionChanged()
        default:
            light.prepare(); light.impactOccurred()
        }
    }
}

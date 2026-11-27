import DeviceActivity
import Foundation

/// Runs at each registered change point, with the app closed: applies the
/// state for that moment from the shared plan and registers the next ones.
final class BudMonitor: DeviceActivityMonitor {
  override func intervalDidStart(for activity: DeviceActivityName) {
    super.intervalDidStart(for: activity)
    Runtime.refresh(by: "monitor", activity: activity.rawValue)
  }
  // A second chance 16 minutes later, should the start callback have been missed.
  override func intervalDidEnd(for activity: DeviceActivityName) {
    super.intervalDidEnd(for: activity)
    Runtime.refresh(by: "monitor.end", activity: activity.rawValue)
  }
}

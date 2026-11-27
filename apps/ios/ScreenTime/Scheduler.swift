import DeviceActivity
import Foundation

/// Keeps DeviceActivityCenter's registrations equal to the planned windows.
enum Scheduler {
  struct Outcome: Equatable {
    var registered: [String]
    var error: String?
  }

  static func schedule(for window: ActivityWindow, calendar: Calendar = .current) -> DeviceActivitySchedule {
    DeviceActivitySchedule(
      intervalStart: ActivityWindows.components(window.start, calendar: calendar),
      intervalEnd: ActivityWindows.components(window.end, calendar: calendar), repeats: false)
  }

  /// Registers `windows`, removes Bud's stale registrations and leaves
  /// unchanged ones alone. Returns the names now registered.
  static func register(_ windows: [ActivityWindow]) -> Outcome {
    let center = DeviceActivityCenter()
    let wanted = Dictionary(uniqueKeysWithValues: windows.map { ($0.name, $0) })
    let ours = center.activities.filter { $0.rawValue.hasPrefix(ActivityWindow.prefix) }
    let stale = ours.filter { wanted[$0.rawValue] == nil }
    if !stale.isEmpty { center.stopMonitoring(stale) }
    var errors: [String] = []
    for window in windows {
      let name = DeviceActivityName(window.name)
      let schedule = schedule(for: window)
      // DeviceActivity reads the components itself; check it lands on our moment.
      if let start = schedule.nextInterval?.start, abs(start.timeIntervalSince(window.start)) > 1 {
        errors.append("iOS reads a start as \(start) instead of \(window.start)")
        continue
      }
      if ours.contains(name), center.schedule(for: name) == schedule { continue }
      do {
        try center.startMonitoring(name, during: schedule)
      } catch {
        errors.append(error.localizedDescription)
      }
    }
    let registered = center.activities.map(\.rawValue).filter { $0.hasPrefix(ActivityWindow.prefix) }
    return Outcome(registered: registered.sorted(), error: summary(errors, of: windows.count))
  }

  /// "3 of 18 boundaries not registered: <reason>; <other reason>"
  static func summary(_ errors: [String], of total: Int) -> String? {
    guard !errors.isEmpty else { return nil }
    var reasons: [String] = []
    for e in errors where !reasons.contains(e) { reasons.append(e) }
    return "\(errors.count) of \(total) boundaries not registered: " + reasons.prefix(3).joined(separator: "; ")
  }

  static func stopAll() {
    let center = DeviceActivityCenter()
    center.stopMonitoring(center.activities.filter { $0.rawValue.hasPrefix(ActivityWindow.prefix) })
  }
}

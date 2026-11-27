import Foundation

/// One DeviceActivity registration. Its start is a moment the enforced set
/// changes; its end only satisfies Apple's minimum interval length.
struct ActivityWindow: Equatable, Hashable {
  static let prefix = "bud.at."
  var start: Date
  var end: Date
  var name: String { ActivityWindow.prefix + String(Int(start.timeIntervalSince1970.rounded())) }

  /// The boundary encoded in a registered activity's name.
  static func boundary(of name: String) -> Date? {
    guard name.hasPrefix(prefix), let seconds = TimeInterval(name.dropFirst(prefix.count)) else {
      return nil
    }
    return Date(timeIntervalSince1970: seconds)
  }
}

/// Maps Bud's change points onto DeviceActivity monitoring within Apple's
/// documented limits: an interval of at least 15 minutes and at most one week,
/// and at most 20 activities monitored by the app and its extensions together.
///
/// Rolling strategy: Bud registers only the next `budget` change points, each as
/// its own non-repeating activity that *starts* at the change point. The
/// 15-minute minimum constrains the interval's length, not how soon it starts,
/// so a change two minutes away is still one activity. Each callback re-reads
/// the plan, applies the state for that moment and registers the following
/// change points, so the window rolls forward with the app closed.
enum ActivityWindows {
  static let appleLimit = 20
  /// Two registrations stay free so a quick opening never fails for lack of room.
  static let budget = 18
  static let minimumInterval: TimeInterval = 15 * 60
  /// One minute above Apple's minimum, so rounding never makes it too short.
  static let length: TimeInterval = minimumInterval + 60
  /// Change points nearer than this are applied directly rather than registered.
  static let lead: TimeInterval = 5

  static func plan(changes: [Date], now: Date, budget: Int = budget) -> [ActivityWindow] {
    var seen = Set<Int>()
    return changes.filter { $0 > now.addingTimeInterval(lead) }
      .sorted()
      .filter { seen.insert(Int($0.timeIntervalSince1970.rounded())).inserted }
      .prefix(budget)
      .map { start in
        let rounded = Date(timeIntervalSince1970: start.timeIntervalSince1970.rounded())
        return ActivityWindow(start: rounded, end: rounded.addingTimeInterval(length))
      }
  }

  /// The moment a callback should evaluate. A callback arriving slightly before
  /// its boundary (whole-second rounding, system scheduling) evaluates the
  /// boundary's state; one arriving much earlier evaluates the actual time and
  /// re-registers the boundary instead.
  static func evaluationTime(activity: String, now: Date, tolerance: TimeInterval = 90) -> Date {
    guard let boundary = ActivityWindow.boundary(of: activity), boundary > now,
      boundary.timeIntervalSince(now) <= tolerance
    else { return now }
    return boundary
  }

  /// The wall-clock components DeviceActivitySchedule expects, with calendar
  /// and time zone set. Local time is used whenever it names exactly this
  /// instant. In the repeated hour of a daylight-saving change (the second
  /// 02:30) local components resolve to the first occurrence, so those
  /// instants use UTC components instead. Simulator tests show DeviceActivity
  /// honors the components' time zone when computing `nextInterval`.
  static func components(_ date: Date, calendar base: Calendar = .current) -> DateComponents {
    func make(_ zone: TimeZone) -> (Calendar, DateComponents) {
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = zone
      var c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
      c.calendar = calendar
      c.timeZone = zone
      return (calendar, c)
    }
    let (calendar, local) = make(base.timeZone)
    if calendar.date(from: local) == date { return local }
    return make(TimeZone(identifier: "UTC")!).1
  }
}

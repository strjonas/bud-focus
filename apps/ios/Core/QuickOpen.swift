import Foundation

/// A quick opening decided on this iPhone and never synced, like Android and Mac.
struct QuickOpening: Codable, Equatable {
  /// The Bud target opened (IOSTarget.key).
  var targetKey: String
  /// An opaque Screen Time token opened inside a picker selection; nil opens the whole target.
  var token: Data?
  var openedAt: Date
  var openUntil: Date
  var cooldownUntil: Date

  /// The opening ends at its own end or at the current permission's, whichever
  /// is earlier; a strict block installed meanwhile closes it at once.
  func closes(permission: Quick?) -> Date? {
    guard let permission else { return nil }
    return min(openUntil, openedAt.addingTimeInterval(Double(permission.minutes) * 60))
  }
  func isOpen(at t: Date, permission: Quick?) -> Bool {
    guard let end = closes(permission: permission) else { return false }
    return openedAt <= t && t < end
  }
}

enum QuickDecision: Equatable {
  case open(QuickOpening)
  case coolingDown(until: Date)
  case notAllowed
}

enum QuickOpen {
  /// Decides whether something restricted by `holders` (every target that
  /// currently restricts it) may open now. All holders must permit it.
  static func decide(
    holders: [PlannedTarget], openings: [QuickOpening], token: Data?, now: Date
  ) -> QuickDecision {
    guard let primary = holders.first, let permission = Policy.permittedQuick(holders.map(\.quick))
    else { return .notAllowed }
    let keys = Set(holders.map(\.target.key))
    let cooling = openings.filter { keys.contains($0.targetKey) }.map { o in
      max(o.cooldownUntil, o.openedAt.addingTimeInterval(Double(permission.minutes + permission.cooldown) * 60))
    }.max()
    if let cooling, cooling > now { return .coolingDown(until: cooling) }
    let until = now.addingTimeInterval(Double(permission.minutes) * 60)
    // A template; `openings(for:holders:)` copies it to every holder.
    return .open(
      QuickOpening(
        targetKey: primary.target.key, token: token, openedAt: now, openUntil: until,
        cooldownUntil: until.addingTimeInterval(Double(permission.cooldown) * 60)))
  }

  /// Openings for every holder, so each holding target excludes the token.
  static func openings(for decision: QuickOpening, holders: [PlannedTarget]) -> [QuickOpening] {
    holders.map { h in
      var o = decision
      o.targetKey = h.target.key
      // Whole apps and sites open entirely; selections open only the token.
      if h.target.kind != .selection { o.token = nil }
      return o
    }
  }

  /// Drops openings whose cooldown has passed.
  static func prune(_ openings: [QuickOpening], now: Date) -> [QuickOpening] {
    openings.filter { $0.cooldownUntil > now }
  }
}

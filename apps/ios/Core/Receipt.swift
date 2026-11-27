import Foundation

/// What this iPhone reports after installing a snapshot. A receipt is
/// point-in-time evidence of what the device could do, never a promise.
struct DeviceHealth: Equatable {
  /// FamilyControls authorization: notDetermined, denied, approved, approvedWithDataAccess.
  var screenTime: String
  /// Snapshot version whose plan was written to the Screen Time store.
  var appliedVersion: Int
  var selections: [String]
  var unsupported: [String]
  var scheduled: Int
  var scheduleError: String?
  var nextChangeAt: Date?
  var backgroundRefresh: Bool

  var authorized: Bool { screenTime == "approved" || screenTime == "approvedWithDataAccess" }
}

enum Receipt {
  /// Accepted by today's strict `/device/ack` schema. `webBlocking` reports that
  /// whole-site restrictions can be applied (Screen Time is authorized).
  static func basic(version: Int, health: DeviceHealth) -> [String: Any] {
    ["version": version, "policyVersion": 3, "webBlocking": health.authorized]
  }

  /// Proposed: the basic receipt plus an `ios` object (see README, server changes).
  static func extended(version: Int, health: DeviceHealth) -> [String: Any] {
    var ios: [String: Any] = [
      "screenTime": health.screenTime,
      "appliedVersion": health.appliedVersion,
      "selections": health.selections,
      "unsupported": Array(health.unsupported.prefix(50)),
      "scheduled": health.scheduled,
      "backgroundRefresh": health.backgroundRefresh,
    ]
    if let error = health.scheduleError { ios["scheduleError"] = String(error.prefix(200)) }
    if let next = health.nextChangeAt { ios["nextChangeAt"] = ISO8601DateFormatter().string(from: next) }
    var receipt = basic(version: version, health: health)
    receipt["ios"] = ios
    return receipt
  }
}

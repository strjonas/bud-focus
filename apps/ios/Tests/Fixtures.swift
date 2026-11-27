import Foundation

// The test bundle compiles Core and ScreenTime itself, so no app import is needed.

enum Fixture {
  static let device = "iphone-1"
  static func at(_ iso: String) -> Date { try! Policy.date(iso) }

  static func session(
    _ id: String, _ start: String, _ end: String, rules: [Rule], pauses: [FocusPause] = [],
    goal: String? = nil, revision: Int = 1, status: String? = nil
  ) -> FocusSession {
    FocusSession(
      id: id, profileId: "p", startsAt: start, endsAt: end, timeZone: "Europe/Berlin",
      deviceIds: [device], idempotencyKey: id, createdAt: "2026-10-01T00:00:00Z", locked: true,
      rules: rules, profileName: "Social", goal: goal, revision: revision, status: status,
      pauses: pauses.isEmpty ? nil : pauses)
  }
  static func web(_ domain: String, quick: Quick? = nil) -> Rule {
    Rule(kind: "web_domain", domain: domain, includeSubdomains: true, quick: quick)
  }
  static func app(_ bundle: String, quick: Quick? = nil) -> Rule {
    Rule(kind: "ios_app", bundleId: bundle, quick: quick)
  }
  static func selection(_ alias: String, quick: Quick? = nil) -> Rule {
    Rule(kind: "ios_selection", alias: alias, quick: quick)
  }
  static func snapshot(_ version: Int, _ sessions: [FocusSession]) -> Snapshot {
    Snapshot(version: version, serverTime: "2026-10-09T10:00:00Z", deviceId: device, sessions: sessions, policyVersion: 3)
  }
}

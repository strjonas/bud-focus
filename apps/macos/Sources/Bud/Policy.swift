import Foundation

struct Rule: Codable, Equatable {
  var kind: String
  var domain: String?
  var pathPrefix: String?
  var includeSubdomains: Bool?
  var packageId: String?
  var feature: String?
  var bundleId: String?
  var quick: Quick?
}
/// Quick open: the target may be opened for `minutes`, then cools down.
struct Quick: Codable, Equatable {
  var minutes: Int
  var cooldown: Int
}
struct FocusSession: Codable, Equatable {
  var id: String
  var profileId: String
  var startsAt: String
  var endsAt: String
  var timeZone: String
  var deviceIds: [String]
  var idempotencyKey: String
  var createdAt: String
  var locked: Bool
  var rules: [Rule]
  var profileName: String?
  var goal: String?
  var revision: Int?
  var status: String?
  var pauses: [FocusPause]?
  var updatedAt: String?
}
struct FocusPause: Codable, Equatable {
  var id: String
  var startsAt: String
  var endsAt: String
  var reason: String
  var source: String
  var rules: [Rule]?
}
struct Snapshot: Codable {
  var version: Int
  var serverTime: String
  var deviceId: String
  var sessions: [FocusSession]
  var policyVersion: Int?
  /// Block-screen style tokens (colors, font, motif, message), passed to Chrome.
  var blockScreen: [String: String]?
}
enum Policy {
  static let hour: TimeInterval = 3600, day: TimeInterval = 86400
  static func date(_ value: String) throws -> Date {
    let parser = ISO8601DateFormatter()
    parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = parser.date(from: value) { return date }
    parser.formatOptions = [.withInternetDateTime]
    guard let date = parser.date(from: value) else { throw Failure("Invalid schedule timestamp") }
    return date
  }
  static func maxWithinDay(_ intervals: [(Double, Double)]) -> Double {
    var merged: [(Double, Double)] = []
    for (a, b) in intervals.sorted(by: { $0.0 < $1.0 }) {
      if let last = merged.last, a <= last.1 {
        merged[merged.count - 1] = (last.0, max(last.1, b))
      } else {
        merged.append((a, b))
      }
    }
    return merged.flatMap { [$0.0, $0.1, $0.0 - day, $0.1 - day] }.map { w in
      merged.reduce(0) { total, interval in
        total + max(0, min(interval.1, w + day) - max(interval.0, w))
      }
    }.max() ?? 0
  }
  static func install(
    _ incoming: Snapshot, old: Snapshot?, deviceId: String, now: Date, controlDomain: String? = nil
  ) throws -> Snapshot {
    guard incoming.deviceId == deviceId, incoming.version >= (old?.version ?? 0) else {
      throw Failure("Old or foreign device state refused")
    }
    var kept: [String: FocusSession] = [:]
    let authoritative = (incoming.policyVersion ?? 1) >= 2
    // Policy 3: no product limits; one year is only a sanity bound.
    let open = (incoming.policyVersion ?? 1) >= 3
    let maxLength = open ? 366 * day : (authoritative ? 7 * day : 4 * hour)
    let maxAhead = open ? 366 * day : (authoritative ? 30 * day : 48 * hour)
    for s in old?.sessions ?? [] where try date(s.endsAt) > now.addingTimeInterval(-7 * day) {
      kept[s.id] = s
    }
    let protected = [
      "com.google.Chrome", "dev.bud.app", "dev.bud.agent", "com.apple.finder",
      "com.apple.systempreferences", "com.apple.loginwindow", "com.apple.SecurityAgent",
      "com.apple.Terminal", "com.openai.codex", "com.openai.chat", "com.anthropic.claudefordesktop",
    ]
    for s in incoming.sessions {
      let start = try date(s.startsAt)
      let end = try date(s.endsAt)
      guard s.locked, s.deviceIds.contains(deviceId), TimeZone(identifier: s.timeZone) != nil,
        end > start, end.timeIntervalSince(start) <= maxLength,
        start <= now.addingTimeInterval(maxAhead),
        (1...50).contains(s.rules.count)
      else { throw Failure("Schedule exceeds local safety limits") }
      guard ["active", "ended"].contains(s.status ?? "active"), (s.revision ?? 0) >= 0,
        (s.pauses?.count ?? 0) <= 64
      else { throw Failure("Invalid commitment state") }
      for p in s.pauses ?? [] {
        let a = try date(p.startsAt)
        let b = try date(p.endsAt)
        guard a >= start, b <= end, b > a, b.timeIntervalSince(a) <= hour,
          p.rules?.allSatisfy({ s.rules.contains($0) }) ?? true
        else { throw Failure("Invalid timed exception") }
      }
      for r in s.rules {
        if let q = r.quick {
          guard (1...30).contains(q.minutes), (0...240).contains(q.cooldown) else {
            throw Failure("Invalid quick-open limits")
          }
        }
        guard
          ["web_domain", "web_path", "android_app", "android_feature", "mac_app"].contains(r.kind)
        else { throw Failure("Unknown rule type") }
        if r.kind == "web_domain" || r.kind == "web_path" {
          guard let domain = r.domain, domain == domain.lowercased(), domain.count <= 253,
            domain.range(
              of: "^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$",
              options: .regularExpression) != nil,
            r.includeSubdomains != nil
          else { throw Failure("Invalid website target") }
          let recovery =
            ["chatgpt.com", "claude.ai", "dash.cloudflare.com", "github.com"]
            + [controlDomain].compactMap { $0 }
          guard !recovery.contains(where: { $0 == domain || $0.hasSuffix("." + domain) }) else {
            throw Failure("Account and blocker control sites cannot be blocked")
          }
          if r.kind == "web_path" {
            guard let path = r.pathPrefix, path.hasPrefix("/") else {
              throw Failure("Invalid website section")
            }
          }
        }
        if r.kind == "mac_app", let bundle = r.bundleId, protected.contains(bundle) {
          throw Failure("Essential application cannot be blocked")
        }
      }
      if let previous = kept[s.id] {
        guard (s.revision ?? 0) >= (previous.revision ?? 0) else {
          throw Failure("Old session revision refused")
        }
        let unchanged =
          previous.startsAt == s.startsAt && previous.endsAt == s.endsAt
          && previous.rules == s.rules && (previous.status ?? "active") == ((s.status ?? "active"))
          && (previous.pauses ?? []) == (s.pauses ?? [])
        guard unchanged || (authoritative && (s.revision ?? 0) > (previous.revision ?? 0)) else {
          throw Failure("Committed session changed without an authorized revision")
        }
      }
      kept[s.id] = s
    }
    let sessions = Array(kept.values).sorted { $0.startsAt < $1.startsAt }
    let live = sessions.filter { ($0.status ?? "active") != "ended" }
    guard try live.filter({ try date($0.endsAt) > now }).count <= (open ? 1000 : authoritative ? 64 : 16)
    else {
      throw Failure("Too many pending sessions")
    }
    let intervals = try live.map {
      (try date($0.startsAt).timeIntervalSince1970, try date($0.endsAt).timeIntervalSince1970)
    }
    if open {
      // No continuous limit.
    } else if authoritative {
      guard maxContinuous(intervals) <= 7 * day else {
        throw Failure("Continuous block exceeds seven days")
      }
    } else {
      guard maxWithinDay(intervals) <= 8 * hour else {
        throw Failure("Rolling daily safety limit exceeded")
      }
    }
    var result = incoming
    result.sessions = sessions
    return result
  }
  static func rules(_ snapshot: Snapshot?, now: Date) -> [Rule] {
    (snapshot?.sessions ?? []).filter { s in
      guard let a = try? date(s.startsAt), let b = try? date(s.endsAt) else { return false }
      return a <= now && now < b
    }.flatMap { s -> [Rule] in
      guard (s.status ?? "active") != "ended" else { return [] }
      let pauses = (s.pauses ?? []).filter { p in
        guard let a = try? date(p.startsAt), let b = try? date(p.endsAt) else { return false }
        return a <= now && now < b
      }
      if pauses.contains(where: { $0.rules == nil }) { return [] }
      return s.rules.filter { r in !pauses.contains(where: { $0.rules?.contains(r) ?? false }) }
    }
  }
  static func permittedQuick(_ rules: [Rule]) -> Quick? {
    guard !rules.isEmpty, rules.allSatisfy({ $0.quick != nil }) else { return nil }
    return Quick(minutes: rules.map { $0.quick!.minutes }.min()!,
                 cooldown: rules.map { $0.quick!.cooldown }.max()!)
  }
  static func quickCooldownUntil(openedAt: Date, storedUntil: Date, permission: Quick) -> Date {
    max(storedUntil, openedAt.addingTimeInterval(Double(permission.minutes + permission.cooldown) * 60))
  }
  static func maxContinuous(_ intervals: [(Double, Double)]) -> Double {
    var start = 0.0
    var end = -Double.infinity
    var result = 0.0
    for (a, b) in intervals.sorted(by: { $0.0 < $1.0 }) {
      if a > end {
        start = a
        end = b
      } else {
        end = max(end, b)
      }
      result = max(result, end - start)
    }
    return result
  }
}
struct Failure: LocalizedError {
  var text: String
  init(_ text: String) { self.text = text }
  var errorDescription: String? { text }
}

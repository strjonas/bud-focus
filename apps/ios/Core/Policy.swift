import Foundation

/// Local validation of server state, the same rules as the Mac and Android clients
/// (policy 3: one year and 1,000 pending intervals are sanity bounds only).
enum Policy {
  static let hour: TimeInterval = 3600, day: TimeInterval = 86400

  /// Apps that keep the phone usable and the assistant reachable.
  static let protectedBundles: Set<String> = [
    "dev.bud.app.ios", "com.apple.Preferences", "com.apple.mobilephone",
    "com.openai.chat", "com.anthropic.claude",
  ]
  static let protectedDomains = ["chatgpt.com", "claude.ai", "dash.cloudflare.com", "github.com"]
  static let knownKinds: Set<String> = [
    "web_domain", "web_path", "android_app", "android_feature", "mac_app", "ios_app", "ios_selection",
  ]

  // ISO8601DateFormatter is thread-safe; creating one per call dominated plan building.
  private static let fractional: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }()
  private static let whole = ISO8601DateFormatter()

  static func date(_ value: String) throws -> Date {
    if let date = fractional.date(from: value) ?? whole.date(from: value) { return date }
    throw Failure("Invalid schedule timestamp")
  }

  static func validBundleId(_ value: String) -> Bool {
    value.count <= 200
      && value.range(of: "^[a-zA-Z0-9][a-zA-Z0-9_-]*(\\.[a-zA-Z0-9_-]+)+$", options: .regularExpression)
        != nil
  }
  static func validAlias(_ value: String) -> Bool {
    value.range(of: "^[a-z0-9][a-z0-9-]{0,39}$", options: .regularExpression) != nil
  }

  static func validate(_ r: Rule, controlDomain: String?) throws {
    if let q = r.quick {
      guard (1...30).contains(q.minutes), (0...240).contains(q.cooldown) else {
        throw Failure("Invalid quick-open limits")
      }
    }
    switch r.kind {
    case "web_domain", "web_path":
      guard let domain = r.domain, domain == domain.lowercased(), domain.count <= 253,
        domain.range(
          of: "^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$",
          options: .regularExpression) != nil,
        r.includeSubdomains != nil
      else { throw Failure("Invalid website target") }
      let recovery = protectedDomains + [controlDomain].compactMap { $0 }
      guard !recovery.contains(where: { $0 == domain || $0.hasSuffix("." + domain) }) else {
        throw Failure("Account and blocker control sites cannot be blocked")
      }
      if r.kind == "web_path" {
        guard let path = r.pathPrefix, path.hasPrefix("/") else { throw Failure("Invalid website section") }
      }
    case "ios_app":
      guard let bundle = r.bundleId, validBundleId(bundle) else { throw Failure("Invalid iPhone app") }
      guard !protectedBundles.contains(bundle) else {
        throw Failure("Essential application cannot be blocked")
      }
    case "ios_selection":
      guard let alias = r.alias, validAlias(alias) else { throw Failure("Invalid iPhone selection") }
    default:
      // Other platforms' rules and future kinds are kept but not enforced here;
      // the plan reports them so the receipt stays honest.
      break
    }
  }

  static func install(
    _ incoming: Snapshot, old: Snapshot?, deviceId: String, now: Date, controlDomain: String? = nil
  ) throws -> Snapshot {
    guard incoming.deviceId == deviceId, incoming.version >= (old?.version ?? 0) else {
      throw Failure("Old or foreign device state refused")
    }
    guard (incoming.policyVersion ?? 1) >= 3 else {
      throw Failure("This server is older than Bud for iPhone supports")
    }
    var kept: [String: FocusSession] = [:]
    for s in old?.sessions ?? [] where try date(s.endsAt) > now.addingTimeInterval(-7 * day) {
      kept[s.id] = s
    }
    for s in incoming.sessions {
      let start = try date(s.startsAt)
      let end = try date(s.endsAt)
      guard s.locked, s.deviceIds.contains(deviceId), TimeZone(identifier: s.timeZone) != nil,
        end > start, end.timeIntervalSince(start) <= 366 * day,
        start <= now.addingTimeInterval(366 * day),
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
      for r in s.rules { try validate(r, controlDomain: controlDomain) }
      if let previous = kept[s.id] {
        guard (s.revision ?? 0) >= (previous.revision ?? 0) else {
          throw Failure("Old session revision refused")
        }
        let unchanged =
          previous.startsAt == s.startsAt && previous.endsAt == s.endsAt
          && previous.rules == s.rules && (previous.status ?? "active") == (s.status ?? "active")
          && (previous.pauses ?? []) == (s.pauses ?? [])
        guard unchanged || (s.revision ?? 0) > (previous.revision ?? 0) else {
          throw Failure("Committed session changed without an authorized revision")
        }
      }
      kept[s.id] = s
    }
    let sessions = Array(kept.values).sorted { $0.startsAt < $1.startsAt }
    let pending = sessions.filter {
      ($0.status ?? "active") != "ended" && ((try? date($0.endsAt)) ?? .distantPast) > now
    }
    guard pending.count <= 1000 else { throw Failure("Too many pending sessions") }
    var result = incoming
    result.sessions = sessions
    return result
  }

  /// Rules in force at `now`, after timed exceptions (pauses).
  static func rules(_ sessions: [FocusSession], at now: Date) -> [(rule: Rule, session: FocusSession)] {
    sessions.flatMap { s -> [(rule: Rule, session: FocusSession)] in
      guard (s.status ?? "active") != "ended", let a = try? date(s.startsAt),
        let b = try? date(s.endsAt), a <= now, now < b
      else { return [] }
      let pauses = (s.pauses ?? []).filter { p in
        guard let a = try? date(p.startsAt), let b = try? date(p.endsAt) else { return false }
        return a <= now && now < b
      }
      if pauses.contains(where: { $0.rules == nil }) { return [] }
      return s.rules.filter { r in !pauses.contains(where: { $0.rules?.contains(r) ?? false }) }
        .map { ($0, s) }
    }
  }

  /// Every overlapping commitment must permit a quick opening: the shortest
  /// opening and the longest cooldown apply; a strict block wins.
  static func permittedQuick(_ quicks: [Quick?]) -> Quick? {
    guard !quicks.isEmpty, quicks.allSatisfy({ $0 != nil }) else { return nil }
    let all = quicks.compactMap { $0 }
    return Quick(minutes: all.map(\.minutes).min()!, cooldown: all.map(\.cooldown).max()!)
  }
}

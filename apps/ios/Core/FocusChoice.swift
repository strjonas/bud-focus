import Foundation

/// Something a voice or Shortcuts block can protect on this iPhone: a picker
/// selection kept here, or a server profile with targets iOS can enforce.
struct FocusChoice: Codable, Hashable, Identifiable {
  enum Kind: String, Codable { case selection, profile }
  var kind: Kind
  /// Selection alias or profile id.
  var value: String
  var name: String
  var id: String { kind.rawValue + ":" + value }

  /// Selections first (the user's own iPhone distractions), then profiles that
  /// would restrict something here.
  static func all(selections: [(alias: String, name: String)], profiles: [ServerProfile]) -> [FocusChoice] {
    let aliases = Set(selections.map(\.alias))
    let mine = selections.map { FocusChoice(kind: .selection, value: $0.alias, name: $0.name) }
    let usable = profiles.filter { p in
      p.rules.contains { if case .enforced = Targets.map($0, aliases: aliases) { return true } else { return false } }
    }
    return mine + usable.map { FocusChoice(kind: .profile, value: $0.id, name: $0.name) }
  }

  /// The body for `POST /device/sessions`. Profiles use today's schema; a
  /// selection uses the proposed `targets` form (see README, server changes).
  func sessionRequest(deviceId: String, start: Date, end: Date, goal: String?, key: String, zone: TimeZone)
    -> [String: Any]
  {
    let iso = ISO8601DateFormatter()
    var body: [String: Any] = [
      "startsAt": iso.string(from: start), "endsAt": iso.string(from: end), "timeZone": zone.identifier,
      "deviceIds": [deviceId], "idempotencyKey": key,
    ]
    switch kind {
    case .profile: body["profileId"] = value
    case .selection: body["targets"] = [IOSTarget.selection(value).key]
    }
    if let goal = goal?.trimmingCharacters(in: .whitespacesAndNewlines), !goal.isEmpty {
      body["goal"] = String(goal.prefix(120))
    }
    return body
  }
}

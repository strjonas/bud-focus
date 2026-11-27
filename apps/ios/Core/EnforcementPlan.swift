import Foundation

/// One Screen Time target in force during a segment.
struct PlannedTarget: Codable, Equatable {
  var target: IOSTarget
  /// Quick open permitted by every commitment holding the target (nil = strict).
  var quick: Quick?
  /// What this time is for: the goal, else the profile name, of the commitment
  /// that holds the target longest.
  var label: String
}
/// A stretch of time with one unchanging set of targets.
struct Segment: Codable, Equatable {
  var start: Date
  var end: Date
  var targets: [PlannedTarget]
  /// The targets without timed exceptions (pauses, the emergency brake), set
  /// only while an exception removes something. Used to fail closed when iOS
  /// cannot register the exception's end.
  var strict: [PlannedTarget]? = nil
  func holds(_ target: IOSTarget) -> PlannedTarget? { targets.first { $0.target == target } }
}

/// What the Screen Time extensions need, precomputed by the app: the schedule as
/// non-overlapping segments of iOS targets. The monitor extension has a small
/// memory budget, so it reads this compact plan instead of decoding server state
/// (the Mac filter's FilterPlan plays the same role).
struct EnforcementPlan: Codable, Equatable {
  static let empty = EnforcementPlan(version: 0, builtAt: .distantPast, segments: [], unsupported: [], blockScreen: [:])
  var version: Int
  var builtAt: Date
  var segments: [Segment]
  /// Target strings meant for this iPhone that Screen Time cannot enforce.
  var unsupported: [String]
  var blockScreen: [String: String]

  private struct Parsed {
    var start: Date, end: Date
    /// Rules this iPhone enforces, mapped once.
    var rules: [(rule: Rule, targets: [IOSTarget])]
    var pauses: [(start: Date, end: Date, rules: [Rule]?)]
    var label: String
  }

  static func build(
    sessions: [FocusSession], version: Int, blockScreen: [String: String] = [:],
    aliases: Set<String>, now: Date, maxSegments: Int = 2000
  ) -> EnforcementPlan {
    var parsed: [Parsed] = []
    var unsupported = Set<String>()
    for s in sessions where (s.status ?? "active") != "ended" {
      guard let a = try? Policy.date(s.startsAt), let b = try? Policy.date(s.endsAt), b > now else {
        continue
      }
      let pauses = (s.pauses ?? []).compactMap { p -> (start: Date, end: Date, rules: [Rule]?)? in
        guard let pa = try? Policy.date(p.startsAt), let pb = try? Policy.date(p.endsAt) else { return nil }
        return (max(pa, a), min(pb, b), p.rules)
      }
      var rules: [(rule: Rule, targets: [IOSTarget])] = []
      for r in s.rules {
        switch Targets.map(r, aliases: aliases) {
        case .enforced(let targets): rules.append((r, targets))
        case .unsupported(let reason): unsupported.insert(reason)
        case .otherPlatform: break
        }
      }
      parsed.append(
        Parsed(start: a, end: b, rules: rules, pauses: pauses,
          label: s.goal ?? s.profileName ?? "Focus"))
    }
    // Every moment at which the set of rules can change.
    var cuts = Set<Date>([now])
    for p in parsed {
      cuts.insert(max(p.start, now))
      cuts.insert(p.end)
      for pause in p.pauses where pause.end > now {
        cuts.insert(max(pause.start, now))
        cuts.insert(pause.end)
      }
    }
    let times = cuts.filter { $0 >= now }.sorted()
    var segments: [Segment] = []
    // Sweep: sessions enter in start order and leave once ended.
    parsed.sort { $0.start < $1.start }
    var next = 0
    var active: [Parsed] = []
    for (a, b) in zip(times, times.dropFirst()) {
      while next < parsed.count, parsed[next].start <= a {
        active.append(parsed[next])
        next += 1
      }
      active.removeAll { $0.end <= a }
      var holders: [IOSTarget: [(quick: Quick?, label: String, end: Date)]] = [:]
      var strictHolders = holders
      var excepted = false
      for p in active {
        let open = p.pauses.filter { $0.start <= a && a < $0.end }
        for (r, targets) in p.rules {
          let paused = open.contains { $0.rules == nil || $0.rules!.contains(r) }
          excepted = excepted || paused
          for t in targets {
            strictHolders[t, default: []].append((r.quick, p.label, p.end))
            if !paused { holders[t, default: []].append((r.quick, p.label, p.end)) }
          }
        }
      }
      let targets = planned(holders)
      let strict = excepted ? planned(strictHolders) : nil
      guard !targets.isEmpty || strict?.isEmpty == false else { continue }
      let differs = strict.flatMap { $0 == targets ? nil : $0 }
      if var last = segments.last, last.end == a, last.targets == targets, last.strict == differs {
        last.end = b
        segments[segments.count - 1] = last
      } else {
        segments.append(Segment(start: a, end: b, targets: targets, strict: differs))
        if segments.count >= maxSegments { break }
      }
    }
    return EnforcementPlan(
      version: version, builtAt: now, segments: segments, unsupported: unsupported.sorted(),
      blockScreen: blockScreen)
  }

  private static func planned(_ holders: [IOSTarget: [(quick: Quick?, label: String, end: Date)]])
    -> [PlannedTarget]
  {
    holders.map { target, held in
      PlannedTarget(
        target: target, quick: Policy.permittedQuick(held.map(\.quick)),
        label: held.max { $0.end < $1.end }!.label)
    }.sorted { $0.target < $1.target }
  }

  func segment(at t: Date) -> Segment? { segments.first { $0.start <= t && t < $0.end } }

  /// Instants after `t` at which the enforced set changes.
  func boundaries(after t: Date) -> [Date] {
    Array(Set(segments.flatMap { [$0.start, $0.end] }.filter { $0 > t })).sorted()
  }

  /// When `target` is free again: the end of the run of adjacent segments holding it.
  func freeAt(_ target: IOSTarget, after t: Date) -> Date? {
    guard var index = segments.firstIndex(where: { $0.start <= t && t < $0.end }),
      segments[index].holds(target) != nil
    else { return nil }
    while index + 1 < segments.count, segments[index + 1].start == segments[index].end,
      segments[index + 1].holds(target) != nil
    {
      index += 1
    }
    return segments[index].end
  }

  /// The targets in force at `t`, after local quick openings. `failClosed`
  /// ignores timed exceptions and quick openings.
  func state(at t: Date, openings: [QuickOpening], failClosed: Bool = false) -> ActiveState {
    let current = segment(at: t)
    if failClosed { return ActiveState(targets: current?.strict ?? current?.targets ?? []) }
    let held = current?.targets ?? []
    var state = ActiveState(targets: held)
    for o in openings {
      guard let planned = held.first(where: { $0.target.key == o.targetKey }),
        o.isOpen(at: t, permission: planned.quick)
      else { continue }
      if let token = o.token {
        state.openTokens[o.targetKey, default: []].append(token)
      } else {
        state.openTargets.insert(o.targetKey)
      }
    }
    return state
  }

  /// Every instant the extensions must re-evaluate: plan changes and quick-opening ends.
  func wakeTimes(after t: Date, openings: [QuickOpening]) -> [Date] {
    let closes = openings.compactMap { o -> Date? in
      guard let planned = segment(at: t)?.targets.first(where: { $0.target.key == o.targetKey }),
        o.isOpen(at: t, permission: planned.quick)
      else { return nil }
      return o.closes(permission: planned.quick)
    }
    return Array(Set(boundaries(after: t) + closes.filter { $0 > t })).sorted()
  }
}

extension EnforcementPlan {
  /// Ends of the exceptions in force at `t`: the end of the current run of
  /// segments with a timed exception, and each open quick opening's close.
  /// Each must be registered with DeviceActivity before the exception applies.
  func exceptionEnds(at t: Date, openings: [QuickOpening]) -> [Date] {
    var ends: [Date] = []
    if var index = segments.firstIndex(where: { $0.start <= t && t < $0.end }), segments[index].strict != nil {
      while index + 1 < segments.count, segments[index + 1].start == segments[index].end,
        segments[index + 1].strict != nil
      {
        index += 1
      }
      ends.append(segments[index].end)
    }
    let held = segment(at: t)?.targets ?? []
    for o in openings {
      guard let planned = held.first(where: { $0.target.key == o.targetKey }),
        o.isOpen(at: t, permission: planned.quick), let close = o.closes(permission: planned.quick)
      else { continue }
      ends.append(close)
    }
    return Array(Set(ends)).sorted()
  }
}

/// What to restrict right now.
struct ActiveState: Equatable {
  var targets: [PlannedTarget]
  /// Target keys opened entirely by a quick opening.
  var openTargets: Set<String> = []
  /// Selection keys → opaque tokens opened inside them.
  var openTokens: [String: [Data]] = [:]

  var restricted: [PlannedTarget] { targets.filter { !openTargets.contains($0.target.key) } }
  var bundleIds: [String] { restricted.filter { $0.target.kind == .app }.map(\.target.value) }
  var domains: [String] { restricted.filter { $0.target.kind == .domain }.map(\.target.value) }
  var aliases: [String] { restricted.filter { $0.target.kind == .selection }.map(\.target.value) }
}

import Foundation

/// What Siri and Shortcuts get from Bud, decided on the device without a model.
/// It mirrors the server's coaching rules (apps/server/coaching.ts) as far as a
/// paired phone may act: it opens something only when the block itself allows a
/// quick opening; otherwise it changes nothing and reminds the user of the goal
/// and the time left. Targeted pauses for a real need stay with the user's
/// assistant (management access) or the user's own emergency brake.
enum Coach {
  enum Reason: Equatable { case missing, impulse, unclear, need }

  /// A small, documented heuristic. Siri's own model may interpret the request;
  /// Bud only decides what its device rules allow.
  static func classify(_ reason: String?) -> Reason {
    let text = (reason ?? "").lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return .missing }
    let need = [
      "message", "reply", "answer", "friend", "mom", "mum", "dad", "family", "work", "task", "job", "client",
      "pay", "bank", "bill", "doctor", "health", "emergency", "ticket", "train", "address", "call", "meeting",
      "school", "class", "homework", "deadline", "nachricht", "antwort", "freund", "mama", "papa", "arbeit",
      "aufgabe", "bezahl", "rechnung", "arzt", "notfall", "termin", "zug", "adresse", "anruf", "schule",
    ]
    let impulse = [
      "bored", "boring", "scroll", "just", "quick look", "nothing", "want to", "feel like", "curious", "fun",
      "langweilig", "scrollen", "nur kurz", "einfach", "lust", "spaß", "neugierig",
    ]
    if need.contains(where: text.contains) { return .need }
    if impulse.contains(where: text.contains) || text.count < 12 { return .impulse }
    return .unclear
  }

  /// Restricted targets whose name or key matches what the user said.
  static func match(_ spoken: String, in targets: [PlannedTarget], name: (IOSTarget) -> String) -> [PlannedTarget] {
    func norm(_ s: String) -> String {
      s.lowercased().replacingOccurrences(of: "www.", with: "")
        .replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
    }
    let said = norm(spoken)
    guard !said.isEmpty else { return [] }
    return targets.filter { planned in
      let labels = planned.target.value.components(separatedBy: ".")
      // A site's first label ("tiktok"), an app's last ("musically"), never "com".
      let short = planned.target.kind == .domain ? labels.first : labels.last
      let candidates = [name(planned.target), planned.target.value, short ?? ""].map(norm)
      return candidates.contains { c in
        c == said || (c.count >= 3 && said.count >= 3 && (c.hasPrefix(said) || said.hasPrefix(c)))
      }
    }
  }

  static func minutesLeft(_ until: Date, now: Date) -> Int { max(1, Int((until.timeIntervalSince(now) / 60).rounded(.up))) }

  static func timeLeft(_ until: Date, now: Date) -> String {
    let minutes = minutesLeft(until, now: now)
    if minutes < 90 { return "\(minutes) minute\(minutes == 1 ? "" : "s") left" }
    return "free again at " + until.formatted(date: .omitted, time: .shortened)
  }

  enum OpeningAnswer: Equatable {
    case notBlocked
    case open(keys: [String])
    case coolingDown(until: Date)
    /// Held by a picker selection: iOS identifies the app only on its shield.
    case useShield(selection: String)
    case hold(goal: String, until: Date, reason: Reason, openedToday: Int)
  }

  /// Decides a spoken request to open something now.
  static func opening(
    _ spoken: String, reason: String?, plan: EnforcementPlan, openings: [QuickOpening], openedToday: Int,
    now: Date, name: (IOSTarget) -> String
  ) -> OpeningAnswer {
    let state = plan.state(at: now, openings: openings)
    let matches = match(spoken, in: state.restricted, name: name)
    let whole = matches.filter { $0.target.kind != .selection }
    if !whole.isEmpty {
      switch QuickOpen.decide(holders: whole, openings: openings, token: nil, now: now) {
      case .open: return .open(keys: whole.map(\.target.key))
      case .coolingDown(let until): return .coolingDown(until: until)
      case .notAllowed: break
      }
    } else if let selection = matches.first(where: { $0.target.kind == .selection }) {
      if selection.quick != nil { return .useShield(selection: name(selection.target)) }
    } else if matches.isEmpty {
      // Possibly inside a picker selection; those apps are opaque to Bud by name.
      let selections = state.restricted.filter { $0.target.kind == .selection }
      if selections.isEmpty { return .notBlocked }
      if selections.allSatisfy({ $0.quick != nil }) { return .useShield(selection: name(selections[0].target)) }
    }
    let holding = matches.first ?? state.restricted.first
    let until = holding.flatMap { plan.freeAt($0.target, after: now) } ?? now
    return .hold(goal: holding?.label ?? "Focus", until: until, reason: classify(reason), openedToday: openedToday)
  }

  /// The spoken answer for `opening(...)`, two short lines at most.
  static func say(_ answer: OpeningAnswer, spoken: String, now: Date, minutes: Int? = nil) -> String {
    switch answer {
    case .notBlocked:
      return "\(spoken) isn't blocked on this iPhone right now."
    case .open:
      return "\(spoken) is open for \(minutes ?? 1) minute\(minutes == 1 ? "" : "s"). Then focus resumes."
    case .coolingDown(let until):
      return "\(spoken) was opened a moment ago. It can open again at \(until.formatted(date: .omitted, time: .shortened))."
    case .useShield(let selection):
      return "\(spoken) is part of \(selection). Open it and use the \u{201C}Open for\u{201D} button on Bud's screen; this block allows a short opening."
    case .hold(let goal, let until, let reason, let openedToday):
      let left = timeLeft(until, now: now)
      let count = openedToday >= 2 ? " That would be opening number \(openedToday + 1) today." : ""
      switch reason {
      case .missing, .impulse:
        return "This time is for \(goal). \(left.prefix(1).uppercased() + left.dropFirst()), you've got this.\(count) A real break away from the screen might help."
      case .unclear:
        return "This time is for \(goal), \(left).\(count) What exactly do you need \(spoken) for?"
      case .need:
        return "That sounds important, but this block doesn't allow openings on this iPhone. Ask your assistant to open just \(spoken) for a few minutes, or use your 2-minute emergency brake in Bud."
      }
    }
  }

  /// "Protected until 11:30 for Thesis. Blocking Distractions and tiktok.com."
  static func status(plan: EnforcementPlan, openings: [QuickOpening], authorized: Bool, now: Date,
    name: (IOSTarget) -> String) -> String
  {
    var lines: [String] = []
    let state = plan.state(at: now, openings: openings)
    if let first = state.targets.first {
      var end = now
      if var index = plan.segments.firstIndex(where: { $0.start <= now && now < $0.end }) {
        while index + 1 < plan.segments.count, plan.segments[index + 1].start == plan.segments[index].end,
          !plan.segments[index + 1].targets.isEmpty
        { index += 1 }
        end = plan.segments[index].end
      }
      let names = state.restricted.map { name($0.target) }
      lines.append("Protected until \(when(end, now: now)) for \(first.label).")
      if !names.isEmpty { lines.append("Blocking " + list(names) + ".") }
      let open = state.targets.filter { state.openTargets.contains($0.target.key) }.map { name($0.target) }
      if !open.isEmpty { lines.append(list(open) + (open.count == 1 ? " is" : " are") + " open for a moment.") }
    } else if let next = plan.segments.first(where: { $0.start > now && !$0.targets.isEmpty }) {
      lines.append("Free until \(when(next.start, now: now)). Next: \(next.targets[0].label).")
    } else {
      lines.append("Nothing is planned on this iPhone.")
    }
    if !authorized { lines.append("Screen Time isn't allowed for Bud, so nothing is blocked here yet.") }
    return lines.joined(separator: " ")
  }

  static func when(_ date: Date, now: Date) -> String {
    let time = date.formatted(date: .omitted, time: .shortened)
    if Calendar.current.isDate(date, inSameDayAs: now) { return time }
    return date.formatted(.dateTime.weekday(.wide)) + " " + time
  }
  static func list(_ items: [String]) -> String {
    let unique = items.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    guard unique.count > 1 else { return unique.first ?? "" }
    return unique.dropLast().joined(separator: ", ") + " and " + unique.last!
  }
}

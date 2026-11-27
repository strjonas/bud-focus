import Foundation
import ManagedSettings

/// The one enforcement path, run by the app after a sync and by the extensions
/// at boundaries and quick openings: read the shared plan, apply the state for
/// this moment, and register the next change points.
enum Runtime {
  static func plan() -> EnforcementPlan {
    SharedStore.read(SharedStore.plan, as: EnforcementPlan.self) ?? .empty
  }
  static func openings(now: Date) -> [QuickOpening] {
    QuickOpen.prune(SharedStore.read(SharedStore.openings, as: [QuickOpening].self) ?? [], now: now)
  }

  /// Applies the state for `now` (or for a boundary a moment away, when called
  /// by that boundary's activity) and rolls the registrations forward.
  @discardableResult
  static func refresh(by: String, activity: String? = nil, now: Date = Date()) -> AppliedState {
    SharedStore.withLock {
      let at = activity.map { ActivityWindows.evaluationTime(activity: $0, now: now) } ?? now
      let plan = plan()
      let openings = openings(now: now)
      try? SharedStore.write(openings, SharedStore.openings)
      let windows = ActivityWindows.plan(changes: plan.wakeTimes(after: at, openings: openings), now: now)
      let outcome = Scheduler.register(windows)
      // An exception (pause, emergency brake, quick opening) applies only if its
      // end is registered; otherwise stay blocked rather than open indefinitely.
      let unscheduled = plan.exceptionEnds(at: at, openings: openings).filter {
        $0 > now.addingTimeInterval(ActivityWindows.lead)
          && !outcome.registered.contains(ActivityWindow(start: $0, end: $0).name)
      }
      if !unscheduled.isEmpty {
        SharedStore.log(by, "Exception not applied: iOS did not register its end", at: now)
      }
      let state = plan.state(at: at, openings: openings, failClosed: !unscheduled.isEmpty)
      let result = Enforcer.apply(state, selections: Selections.all(), resolved: Selections.resolvedApps())
      let applied = AppliedState(
        version: plan.version, at: now, evaluatedFor: at, by: by, restricted: result.restricted,
        opened: result.opened, scheduled: outcome.registered.count, nextChangeAt: windows.first?.start,
        scheduleError: [
          outcome.error,
          unscheduled.isEmpty ? nil : "A pause or opening was withheld because its end could not be scheduled",
          result.overflow.isEmpty ? nil : "Web filter list full; not filtered: " + result.overflow.joined(separator: ", "),
        ].compactMap { $0 }.joined(separator: ". ").nilIfEmpty)
      try? SharedStore.write(applied, SharedStore.applied)
      SharedStore.log(
        by,
        (result.restricted.isEmpty ? "Nothing restricted" : "Restricting " + result.restricted.joined(separator: ", "))
          + (result.opened.isEmpty ? "" : "; open: " + result.opened.joined(separator: ", "))
          + "; \(outcome.registered.count) boundaries registered"
          + (outcome.error.map { "; error: " + $0 } ?? ""),
        at: now)
      return applied
    }
  }

  /// Every target in force now that restricts `ref`: a selection containing the
  /// token, a selection whose categories may cover the app, or a bundle id
  /// resolved to the same token.
  static func holders(of ref: TokenRef, state: ActiveState, selections: [StoredSelection],
    resolved: [String: ApplicationToken]) -> [PlannedTarget]
  {
    state.restricted.filter { planned in
      switch planned.target.kind {
      case .selection:
        guard let s = selections.first(where: { $0.alias == planned.target.value }) else { return false }
        if s.contains(ref) { return true }
        // The shield action receives the app's token even when its category
        // shields it, so every selection with categories may be holding it.
        if case .app = ref { return !s.selection.categoryTokens.isEmpty }
        return false
      case .app:
        if case .app(let token) = ref { return resolved[planned.target.value] == token }
        return false
      case .domain:
        return false
      }
    }
  }

  enum QuickResult: Equatable {
    case opened(until: Date)
    case coolingDown(until: Date)
    case notAllowed
    /// iOS would not register the re-block, so nothing was opened.
    case refused(String)
  }

  /// Opens `ref` (from the shield) or a whole target (`targetKey`, from the app)
  /// for its permitted minutes. The re-block is registered first; if iOS refuses
  /// it, the target stays blocked rather than opening without a way back.
  static func quickOpen(_ ref: TokenRef?, targetKeys: [String] = [], by: String, now: Date = Date())
    -> QuickResult
  {
    SharedStore.withLock {
      let plan = plan()
      var openings = openings(now: now)
      let state = plan.state(at: now, openings: openings)
      let holders: [PlannedTarget]
      if let ref {
        holders = Runtime.holders(of: ref, state: state, selections: Selections.all(),
          resolved: Selections.resolvedApps())
      } else {
        holders = state.restricted.filter { targetKeys.contains($0.target.key) }
      }
      switch QuickOpen.decide(holders: holders, openings: openings, token: ref?.data, now: now) {
      case .notAllowed: return .notAllowed
      case .coolingDown(let until): return .coolingDown(until: until)
      case .open(let template):
        let added = QuickOpen.openings(for: template, holders: holders)
        let candidate = openings + added
        let windows = ActivityWindows.plan(changes: plan.wakeTimes(after: now, openings: candidate), now: now)
        let outcome = Scheduler.register(windows)
        let reblock = ActivityWindow(start: template.openUntil, end: template.openUntil).name
        guard outcome.registered.contains(reblock) else {
          let reason = outcome.error ?? "The re-block was not registered"
          SharedStore.log(by, "Quick open refused: " + reason, at: now)
          return .refused(reason)
        }
        openings = candidate
        try? SharedStore.write(openings, SharedStore.openings)
        let result = Enforcer.apply(
          plan.state(at: now, openings: openings), selections: Selections.all(),
          resolved: Selections.resolvedApps())
        SharedStore.log(
          by, "Opened " + holders.map(\.target.key).joined(separator: ", ")
            + " until \(template.openUntil.formatted(date: .omitted, time: .standard)); open: "
            + result.opened.joined(separator: ", "), at: now)
        return .opened(until: template.openUntil)
      }
    }
  }
}

extension String {
  var nilIfEmpty: String? { isEmpty ? nil : self }
}

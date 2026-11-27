import AppIntents
import Foundation

// Siri and Shortcuts actions. They run in the app's process without opening it
// and use the same paths as the screens: the device API for new blocks, and
// the shared plan and Runtime for status and quick openings.

/// A selection or profile, offered as "what to block".
struct FocusChoiceEntity: AppEntity {
  static var typeDisplayRepresentation: TypeDisplayRepresentation = "Distractions"
  static var defaultQuery = FocusChoiceQuery()
  var id: String
  var name: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
  init(_ choice: FocusChoice) {
    id = choice.id
    name = choice.name
  }
}

struct FocusChoiceQuery: EntityQuery {
  @MainActor func entities(for identifiers: [String]) async throws -> [FocusChoiceEntity] {
    BudApp.engine.focusChoices.filter { identifiers.contains($0.id) }.map(FocusChoiceEntity.init)
  }
  @MainActor func suggestedEntities() async throws -> [FocusChoiceEntity] {
    BudApp.engine.focusChoices.map(FocusChoiceEntity.init)
  }
}

struct StartFocusIntent: AppIntent {
  static var title: LocalizedStringResource = "Start Focus"
  static var description = IntentDescription(
    "Blocks your iPhone distractions for a while. Bud records the block with your server; like any Bud block it can only end early with your weekly early end.")
  static var openAppWhenRun = false

  @Parameter(title: "Minutes", inclusiveRange: (5, 720)) var minutes: Int?
  @Parameter(title: "Until") var until: Date?
  @Parameter(title: "Goal", requestValueDialog: "What is this time for?") var goal: String?
  @Parameter(title: "What to block") var what: FocusChoiceEntity?

  static var parameterSummary: some ParameterSummary {
    Summary("Block \(\.$what) for \(\.$minutes) minutes") {
      \.$until
      \.$goal
    }
  }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let engine = BudApp.engine
    guard engine.credential != nil else {
      return .result(dialog: "Pair this iPhone with Bud first. Open Bud and follow the pairing steps.")
    }
    let choices = engine.focusChoices
    guard let choice = what.flatMap({ w in choices.first { $0.id == w.id } }) ?? choices.first else {
      return .result(dialog: "Choose your iPhone distractions in Bud first, then ask again.")
    }
    let now = Date()
    let end = until ?? now.addingTimeInterval(Double(minutes ?? 50) * 60)
    let length = end.timeIntervalSince(now)
    guard length >= 5 * 60, length <= 24 * 3600 else {
      return .result(dialog: "Choose between 5 minutes and 24 hours. Your assistant can plan longer or repeating blocks.")
    }
    SharedStore.log("siri", "Start Focus asked: \(choice.name) until \(Theme.clock(end))")
    let purpose = goal.map { " for \($0)" } ?? ""
    let question = "Block \(choice.name) until \(Coach.when(end, now: now))\(purpose)? It can only end early with your weekly early end."
    if #available(iOS 18.0, *) {
      try await requestConfirmation(actionName: .start, dialog: IntentDialog(stringLiteral: question))
    } else {
      try await requestConfirmation()
    }
    // "For 50 minutes" counts from the confirmation, not from the question.
    let confirmedEnd = until ?? Date().addingTimeInterval(Double(minutes ?? 50) * 60)
    try await engine.startFocus(choice, until: confirmedEnd, goal: goal)
    var answer = "Protected until \(Coach.when(confirmedEnd, now: Date()))\(purpose). You've got this."
    if engine.plan.segment(at: Date())?.targets.isEmpty ?? true {
      answer = "Your server recorded the block, but this iPhone hasn't installed it yet. Open Bud to finish."
    } else if !engine.authorized {
      answer += " Screen Time isn't allowed for Bud yet, so open Bud to allow it."
    }
    return .result(dialog: IntentDialog(stringLiteral: answer))
  }
}

struct FocusStatusIntent: AppIntent {
  static var title: LocalizedStringResource = "Focus Status"
  static var description = IntentDescription("Says what Bud protects on this iPhone now and until when.")
  static var openAppWhenRun = false

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let engine = BudApp.engine
    engine.reload()
    let now = Date()
    let text = Coach.status(
      plan: engine.plan, openings: Runtime.openings(now: now), authorized: engine.authorized, now: now,
      name: engine.name)
    SharedStore.log("siri", "Focus Status: " + text)
    return .result(dialog: IntentDialog(stringLiteral: text))
  }
}

struct RequestOpeningIntent: AppIntent {
  static var title: LocalizedStringResource = "Request an Opening"
  static var description = IntentDescription(
    "Asks Bud to open a blocked app or site briefly. Bud opens it only when the current block allows a quick opening; otherwise it reminds you what this time is for.")
  static var openAppWhenRun = false

  @Parameter(title: "App or site", requestValueDialog: "Which app or site?") var target: String
  @Parameter(title: "Reason", requestValueDialog: "What do you need it for?") var reason: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Open \(\.$target) because \(\.$reason)")
  }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let engine = BudApp.engine
    engine.reload()
    let now = Date()
    let answer = Coach.opening(
      target, reason: reason, plan: engine.plan, openings: Runtime.openings(now: now),
      openedToday: engine.openingsToday(now: now), now: now, name: engine.name)
    SharedStore.log("siri", "Opening asked for \(target) (\(reason ?? "no reason")): \(answer)")
    switch answer {
    case .open(let keys):
      switch engine.quickOpen(keys, by: "siri") {
      case .opened(let until):
        let minutes = Coach.minutesLeft(until, now: now)
        return .result(dialog: IntentDialog(stringLiteral: Coach.say(answer, spoken: target, now: now, minutes: minutes)))
      case .coolingDown(let until):
        return .result(dialog: IntentDialog(stringLiteral: Coach.say(.coolingDown(until: until), spoken: target, now: now)))
      case .refused:
        return .result(dialog: "iOS couldn't schedule the re-block, so Bud kept \(target) closed.")
      case .notAllowed:
        return .result(dialog: "Every block holding \(target) must allow a quick opening, so it stays closed.")
      }
    case .hold(_, _, .missing, _) where reason == nil:
      // Coach first: one short question before answering; an empty answer is not asked again.
      throw $reason.needsValueError("What do you need \(target) for?")
    default:
      return .result(dialog: IntentDialog(stringLiteral: Coach.say(answer, spoken: target, now: now)))
    }
  }
}

struct BudShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartFocusIntent(),
      phrases: [
        "Start focusing with \(.applicationName)", "Start a \(.applicationName) block",
        "Block \(\.$what) with \(.applicationName)", "Focus with \(.applicationName)",
      ], shortTitle: "Start Focus", systemImageName: "moon.stars")
    AppShortcut(
      intent: FocusStatusIntent(),
      phrases: [
        "What is \(.applicationName) blocking", "How long is my \(.applicationName) block",
        "\(.applicationName) status",
      ], shortTitle: "Focus Status", systemImageName: "clock")
    AppShortcut(
      intent: RequestOpeningIntent(),
      phrases: [
        "Ask \(.applicationName) to open an app", "Unblock something with \(.applicationName)",
        "Ask \(.applicationName) for a break",
      ], shortTitle: "Request an Opening", systemImageName: "lock.open")
  }
  static var shortcutTileColor: ShortcutTileColor = .navy
}

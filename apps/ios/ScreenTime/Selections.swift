import FamilyControls
import Foundation
import ManagedSettings

/// An opaque Screen Time token, as the shield and the picker hand them out.
enum TokenRef: Codable, Equatable {
  case app(ApplicationToken)
  case category(ActivityCategoryToken)
  case web(WebDomainToken)

  var data: Data? { try? JSONEncoder().encode(self) }
  static func from(_ data: Data) -> TokenRef? { try? JSONDecoder().decode(TokenRef.self, from: data) }
}

/// Apps, categories and sites the user picked once with FamilyActivityPicker.
/// The tokens never leave this iPhone; the server and assistants see only the
/// alias (`ios-selection:<alias>`) and the display name.
struct StoredSelection: Codable, Equatable, Identifiable {
  var alias: String
  var name: String
  var selection: FamilyActivitySelection
  var updatedAt: Date
  var id: String { alias }
  var targetString: String { IOSTarget.selection(alias).key }

  func contains(_ ref: TokenRef) -> Bool {
    switch ref {
    case .app(let t): return selection.applicationTokens.contains(t)
    case .category(let t): return selection.categoryTokens.contains(t)
    case .web(let t): return selection.webDomainTokens.contains(t)
    }
  }
  var summary: String {
    let parts = [
      (selection.applicationTokens.count, "app", "apps"),
      (selection.categoryTokens.count, "category", "categories"),
      (selection.webDomainTokens.count, "site", "sites"),
    ].filter { $0.0 > 0 }.map { "\($0.0) \($0.0 == 1 ? $0.1 : $0.2)" }
    return parts.isEmpty ? "Nothing chosen" : parts.joined(separator: ", ")
  }
}

enum Selections {
  static func all() -> [StoredSelection] {
    SharedStore.read(SharedStore.selections, as: [StoredSelection].self) ?? []
  }
  static func aliases() -> Set<String> { Set(all().map(\.alias)) }

  static func save(name: String, selection: FamilyActivitySelection, replacing alias: String? = nil) throws
    -> StoredSelection
  {
    try SharedStore.withLock {
      var list = all()
      let key = alias ?? uniqueAlias(Targets.alias(for: name), taken: Set(list.map(\.alias)))
      let stored = StoredSelection(
        alias: key, name: String(name.prefix(60)), selection: selection, updatedAt: Date())
      list.removeAll { $0.alias == key }
      list.append(stored)
      try SharedStore.write(list.sorted { $0.alias < $1.alias }, SharedStore.selections)
      return stored
    }
  }
  static func remove(_ alias: String) throws {
    try SharedStore.withLock {
      try SharedStore.write(all().filter { $0.alias != alias }, SharedStore.selections)
    }
  }
  private static func uniqueAlias(_ base: String, taken: Set<String>) -> String {
    if !taken.contains(base) { return base }
    for n in 2...99 where !taken.contains("\(base.prefix(36))-\(n)") { return "\(base.prefix(36))-\(n)" }
    return UUID().uuidString.lowercased().prefix(8).description
  }

  /// Tokens for iOS bundle ids, resolved with FamilyActivityData (iOS 26.4+,
  /// data access). Unresolved bundle ids fall back to `blockedApplications`.
  static func resolvedApps() -> [String: ApplicationToken] {
    (SharedStore.read(SharedStore.resolved, as: [String: Data].self) ?? [:]).compactMapValues {
      try? JSONDecoder().decode(ApplicationToken.self, from: $0)
    }
  }
  static func saveResolved(_ tokens: [String: ApplicationToken]) throws {
    try SharedStore.write(tokens.compactMapValues { try? JSONEncoder().encode($0) }, SharedStore.resolved)
  }
}

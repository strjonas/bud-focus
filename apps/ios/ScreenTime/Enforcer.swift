import Foundation
import ManagedSettings

/// Writes an ActiveState into Bud's named ManagedSettings store. The app and
/// every extension write the same store; the latest write wins, and each writer
/// computes it from the same shared plan.
enum Enforcer {
  static let store = ManagedSettingsStore(named: ManagedSettingsStore.Name("bud"))
  /// Apple's `.specific` web filter accepts a bounded list; extra domains are reported.
  static let maxFilteredDomains = 50

  struct Result: Equatable {
    var restricted: [String]
    var opened: [String]
    var overflow: [String]
  }

  static func apply(
    _ state: ActiveState, selections: [StoredSelection], resolved: [String: ApplicationToken]
  ) -> Result {
    var apps = Set<ApplicationToken>()
    var categories = Set<ActivityCategoryToken>()
    var webTokens = Set<WebDomainToken>()
    var exceptApps = Set<ApplicationToken>()
    var hidden = Set<Application>()
    var opened = Array(state.openTargets)

    for alias in state.aliases {
      guard let stored = selections.first(where: { $0.alias == alias }) else { continue }
      let key = IOSTarget.selection(alias).key
      let open = (state.openTokens[key] ?? []).compactMap(TokenRef.from)
      var s = stored.selection
      for ref in open {
        switch ref {
        case .app(let t):
          s.applicationTokens.remove(t)
          exceptApps.insert(t)
        case .category(let t): s.categoryTokens.remove(t)
        case .web(let t): s.webDomainTokens.remove(t)
        }
      }
      if !open.isEmpty { opened.append(key + " (\(open.count) item\(open.count == 1 ? "" : "s"))") }
      apps.formUnion(s.applicationTokens)
      categories.formUnion(s.categoryTokens)
      webTokens.formUnion(s.webDomainTokens)
    }
    for bundle in state.bundleIds {
      if let token = resolved[bundle] { apps.insert(token) } else { hidden.insert(Application(bundleIdentifier: bundle)) }
    }
    // Whole sites by name. Screen Time matches the listed host; add the www host too.
    var domains: [String] = []
    for d in state.domains {
      domains.append(d)
      if d.split(separator: ".").count == 2 { domains.append("www." + d) }
    }
    let filtered = Array(domains.prefix(maxFilteredDomains))

    store.shield.applications = apps.isEmpty ? nil : apps
    store.shield.applicationCategories =
      categories.isEmpty ? nil : .specific(categories, except: exceptApps)
    store.shield.webDomains = webTokens.isEmpty ? nil : webTokens
    store.shield.webDomainCategories = categories.isEmpty ? nil : .specific(categories)
    store.application.blockedApplications = hidden.isEmpty ? nil : hidden
    store.webContent.blockedByFilter =
      filtered.isEmpty ? nil : .specific(Set(filtered.map { WebDomain(domain: $0) }))

    return Result(
      restricted: state.restricted.map(\.target.key).sorted(), opened: opened.sorted(),
      overflow: Array(domains.dropFirst(maxFilteredDomains)))
  }

  static func clear() { store.clearAllSettings() }
}

import Foundation
import ManagedSettings

/// The shield's buttons: "Back to it" closes the app; the secondary button is a
/// quick opening when every holding commitment permits one.
final class BudShieldAction: ShieldActionDelegate {
  override func handle(
    action: ShieldAction, for application: ApplicationToken,
    completionHandler: @escaping (ShieldActionResponse) -> Void
  ) { respond(action, .app(application), completionHandler) }

  override func handle(
    action: ShieldAction, for category: ActivityCategoryToken,
    completionHandler: @escaping (ShieldActionResponse) -> Void
  ) { respond(action, .category(category), completionHandler) }

  override func handle(
    action: ShieldAction, for webDomain: WebDomainToken,
    completionHandler: @escaping (ShieldActionResponse) -> Void
  ) { respond(action, .web(webDomain), completionHandler) }

  private func respond(
    _ action: ShieldAction, _ ref: TokenRef, _ done: @escaping (ShieldActionResponse) -> Void
  ) {
    switch action {
    case .primaryButtonPressed:
      done(.close)
    case .secondaryButtonPressed:
      // `.defer` asks iOS to re-check the shield, which is gone once opened.
      if case .opened = Runtime.quickOpen(ref, by: "shield") { done(.defer) } else { done(.none) }
    default:
      done(.none)
    }
  }
}

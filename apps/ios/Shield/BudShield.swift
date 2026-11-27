import Foundation
import ManagedSettings
import ManagedSettingsUI
import UIKit

/// Bud's block screen within what iOS allows a shield to show: what this time
/// is for, when it is free again, and a quick opening when it is permitted.
final class BudShield: ShieldConfigurationDataSource {
  override func configuration(shielding application: Application) -> ShieldConfiguration {
    make(application.token.map(TokenRef.app), name: application.localizedDisplayName ?? "This app")
  }
  override func configuration(shielding application: Application, in category: ActivityCategory)
    -> ShieldConfiguration
  {
    make(application.token.map(TokenRef.app), name: application.localizedDisplayName ?? "This app")
  }
  override func configuration(shielding webDomain: WebDomain) -> ShieldConfiguration {
    make(webDomain.token.map(TokenRef.web), name: webDomain.domain ?? "This site")
  }
  override func configuration(shielding webDomain: WebDomain, in category: ActivityCategory)
    -> ShieldConfiguration
  {
    make(webDomain.token.map(TokenRef.web), name: webDomain.domain ?? "This site")
  }

  private func make(_ ref: TokenRef?, name: String) -> ShieldConfiguration {
    let now = Date()
    let plan = Runtime.plan()
    let openings = Runtime.openings(now: now)
    let state = plan.state(at: now, openings: openings)
    let holders = ref.map {
      Runtime.holders(of: $0, state: state, selections: Selections.all(), resolved: Selections.resolvedApps())
    } ?? []
    let theme = plan.blockScreen
    let background = color(theme["background"], fallback: 0x26345A)
    let ink = color(theme["ink"], fallback: 0xEEF1FF)
    let accent = color(theme["accent"], fallback: 0xD8F04A)

    let label = holders.first?.label
    let free = holders.compactMap { plan.freeAt($0.target, after: now) }.max()
    var subtitle = "\(name) is waiting."
    if let free { subtitle += " Free again " + Self.when(free, now: now) + "." }
    if let message = theme["message"], !message.isEmpty { subtitle += "\n\n" + message }

    var secondary: ShieldConfiguration.Label?
    switch QuickOpen.decide(holders: holders, openings: openings, token: ref?.data, now: now) {
    case .open(let o):
      let minutes = Int(o.openUntil.timeIntervalSince(o.openedAt) / 60)
      secondary = .init(text: "Open for \(minutes) min", color: ink)
    case .coolingDown(let until):
      let minutes = Int((until.timeIntervalSince(now) / 60).rounded(.up))
      secondary = .init(text: "Open again in \(minutes) min", color: ink.withAlphaComponent(0.7))
    case .notAllowed:
      secondary = nil
    }
    return ShieldConfiguration(
      backgroundBlurStyle: nil,
      backgroundColor: background,
      icon: UIImage(named: "ShieldMark"),
      title: .init(text: label.map { "This time is for \($0)." } ?? "This time is protected.", color: ink),
      subtitle: .init(text: subtitle, color: ink.withAlphaComponent(0.85)),
      primaryButtonLabel: .init(text: "Back to it", color: UIColor(red: 0x16 / 255, green: 0x1B / 255, blue: 0x19 / 255, alpha: 1)),
      primaryButtonBackgroundColor: accent,
      secondaryButtonLabel: secondary)
  }

  static func when(_ date: Date, now: Date) -> String {
    let time = date.formatted(date: .omitted, time: .shortened)
    if Calendar.current.isDate(date, inSameDayAs: now) { return "at " + time }
    return date.formatted(.dateTime.weekday(.abbreviated)) + " at " + time
  }

  private func color(_ hex: String?, fallback: Int) -> UIColor {
    var value = fallback
    if let hex, hex.count == 7, hex.hasPrefix("#"), let parsed = Int(hex.dropFirst(), radix: 16) { value = parsed }
    return UIColor(
      red: CGFloat(value >> 16 & 255) / 255, green: CGFloat(value >> 8 & 255) / 255,
      blue: CGFloat(value & 255) / 255, alpha: 1)
  }
}

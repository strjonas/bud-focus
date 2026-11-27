import SwiftUI
import UIKit

/// Bud's design language (docs/ARCHITECTURE.md): overcast paper, ink, night
/// indigo for protected time, highlighter lime for brief openings and now.
/// Dark mode inverts to night. One family, Recursive: casual sans for words,
/// its monospace for every time.
enum Theme {
  private static func dynamic(_ light: Int, _ dark: Int) -> Color {
    Color(
      UIColor { traits in
        let v = traits.userInterfaceStyle == .dark ? dark : light
        return UIColor(
          red: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255,
          blue: CGFloat(v & 255) / 255, alpha: 1)
      })
  }
  static let paper = dynamic(0xECEEE9, 0x0F1214)
  static let sheet = dynamic(0xF7F8F4, 0x171B1E)
  static let ink = dynamic(0x161B19, 0xE6E9E4)
  static let muted = dynamic(0x5D6762, 0x9AA39F)
  static let faint = dynamic(0x98A19C, 0x5D6662)
  static let rule = dynamic(0xD2D7D0, 0x272C2F)
  static let night = dynamic(0x26345A, 0x8C9EFF)
  static let onNight = dynamic(0xEEF1FF, 0x0F1214)
  static let lime = dynamic(0xD8F04A, 0xD8F04A)
  static let onLime = dynamic(0x161B19, 0x161B19)
  static let warn = dynamic(0xA8600C, 0xE2A24E)

  // Recursive's variation axes, as CoreText identifiers.
  private static let mono = 0x4D4F_4E4F  // 'MONO'
  private static let casual = 0x4341_534C  // 'CASL'
  private static let weight = 0x7767_6874  // 'wght'

  private static func recursive(size: CGFloat, weight w: CGFloat, casual c: CGFloat, mono m: CGFloat,
    style: UIFont.TextStyle) -> Font
  {
    let base = UIFont(name: "Recursive-SansLinearLight", size: size) ?? .systemFont(ofSize: size)
    let descriptor = base.fontDescriptor.addingAttributes([
      UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): [
        mono: m, casual: c, weight: w,
      ]
    ])
    let font = UIFont(descriptor: descriptor, size: size)
    return Font(UIFontMetrics(forTextStyle: style).scaledFont(for: font))
  }
  /// Words: casual sans, like the dashboard's body (CASL 0.15).
  static func text(_ size: CGFloat = 16, weight: CGFloat = 420, style: UIFont.TextStyle = .body) -> Font {
    recursive(size: size, weight: weight, casual: 0.15, mono: 0, style: style)
  }
  /// Headings lean more casual (CASL 0.65).
  static func heading(_ size: CGFloat = 30, style: UIFont.TextStyle = .title1) -> Font {
    recursive(size: size, weight: 560, casual: 0.65, mono: 0, style: style)
  }
  /// Every time, in Recursive's monospace.
  static func time(_ size: CGFloat = 15, weight: CGFloat = 480, style: UIFont.TextStyle = .body) -> Font {
    recursive(size: size, weight: weight, casual: 0, mono: 1, style: style)
  }

  static func clock(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }
}

/// A raised sheet on paper.
struct Card<Content: View>: View {
  @ViewBuilder var content: Content
  var body: some View {
    VStack(alignment: .leading, spacing: 10) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(16)
      .background(Theme.sheet, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.rule, lineWidth: 1))
  }
}

struct PrimaryButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Theme.text(16, weight: 600))
      .foregroundStyle(enabled ? Theme.onLime : Theme.muted)
      .padding(.vertical, 12).padding(.horizontal, 18)
      .frame(maxWidth: .infinity)
      .background(enabled ? Theme.lime : Theme.rule, in: Capsule())
      .opacity(configuration.isPressed ? 0.75 : 1)
  }
}

struct QuietButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Theme.text(15, weight: 520))
      .foregroundStyle(Theme.ink)
      .padding(.vertical, 10).padding(.horizontal, 16)
      .background(Capsule().stroke(Theme.rule, lineWidth: 1))
      .opacity(configuration.isPressed ? 0.6 : 1)
  }
}

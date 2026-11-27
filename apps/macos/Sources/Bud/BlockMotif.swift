import AppKit
import QuartzCore

/// A small native version of the block screen's day/breath motifs.
final class BlockMotif: NSView {
  let sessions: [FocusSession]
  let ink: NSColor
  let accent: NSColor
  let now: Date
  init(sessions: [FocusSession], ink: NSColor, accent: NSColor, now: Date, breath: Bool) {
    self.sessions = sessions; self.ink = ink; self.accent = accent; self.now = now
    super.init(frame: NSRect(x: 0, y: 0, width: breath ? 120 : 448, height: breath ? 120 : 44))
    widthAnchor.constraint(equalToConstant: breath ? 120 : 448).isActive = true
    heightAnchor.constraint(equalToConstant: breath ? 120 : 44).isActive = true
    if breath {
      wantsLayer = true
      layer?.backgroundColor = accent.withAlphaComponent(0.12).cgColor
      layer?.borderColor = accent.cgColor; layer?.borderWidth = 2; layer?.cornerRadius = 60
      let pulse = CABasicAnimation(keyPath: "transform.scale")
      pulse.fromValue = 0.8; pulse.toValue = 1; pulse.duration = 4
      pulse.autoreverses = true; pulse.repeatCount = .infinity
      layer?.add(pulse, forKey: "breath")
    }
  }
  required init?(coder: NSCoder) { nil }
  override func draw(_ dirtyRect: NSRect) {
    guard !wantsLayer, let day = Calendar.current.dateInterval(of: .day, for: now) else { return }
    let rail = NSRect(x: 0, y: 10, width: bounds.width, height: 24)
    ink.withAlphaComponent(0.1).setFill()
    NSBezierPath(roundedRect: rail, xRadius: 6, yRadius: 6).fill()
    func band(_ a: Date, _ b: Date, color: NSColor) {
      let start = max(a, day.start), end = min(b, day.end)
      guard end > start else { return }
      color.setFill()
      NSRect(x: start.timeIntervalSince(day.start) / day.duration * bounds.width, y: 10,
        width: end.timeIntervalSince(start) / day.duration * bounds.width, height: 24).fill()
    }
    for s in sessions where (s.status ?? "active") != "ended" {
      guard let a = try? Policy.date(s.startsAt), let b = try? Policy.date(s.endsAt) else { continue }
      band(a, b, color: ink.withAlphaComponent(0.35))
      for p in s.pauses ?? [] {
        if let a = try? Policy.date(p.startsAt), let b = try? Policy.date(p.endsAt) {
          band(a, b, color: accent)
        }
      }
    }
    accent.setFill()
    NSRect(x: now.timeIntervalSince(day.start) / day.duration * bounds.width, y: 4, width: 2, height: 36).fill()
  }
}

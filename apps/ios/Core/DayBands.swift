import Foundation

/// A local day as protected bands, like packages/core/day.ts. Fractions are of
/// the day (0 = 00:00, 1 = 24:00).
struct Band: Equatable {
  enum Kind { case protected, open }
  var from: Double
  var to: Double
  var kind: Kind
  var label: String
}

enum DayBands {
  static func bands(_ sessions: [FocusSession], day: Date, calendar: Calendar = .current) -> [Band] {
    guard let interval = calendar.dateInterval(of: .day, for: day) else { return [] }
    let span = interval.duration
    func frac(_ t: Date) -> Double { min(1, max(0, t.timeIntervalSince(interval.start) / span)) }
    var result: [Band] = []
    for s in sessions where (s.status ?? "active") != "ended" {
      guard let a = try? Policy.date(s.startsAt), let b = try? Policy.date(s.endsAt),
        b > interval.start, a < interval.end
      else { continue }
      result.append(Band(from: frac(a), to: frac(b), kind: .protected, label: s.goal ?? s.profileName ?? "Focus"))
      for p in s.pauses ?? [] {
        guard let pa = try? Policy.date(p.startsAt), let pb = try? Policy.date(p.endsAt) else { continue }
        let x = max(pa, a), y = min(pb, b)
        if y > interval.start, x < interval.end, y > x {
          result.append(Band(from: frac(x), to: frac(y), kind: .open, label: p.reason))
        }
      }
    }
    return result.sorted { $0.from < $1.from || ($0.from == $1.from && $0.kind == .protected) }
  }

  static func nowFraction(_ now: Date, calendar: Calendar = .current) -> Double {
    guard let interval = calendar.dateInterval(of: .day, for: now) else { return 0 }
    return now.timeIntervalSince(interval.start) / interval.duration
  }
}

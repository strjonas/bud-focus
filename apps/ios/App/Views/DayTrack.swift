import SwiftUI

/// The day as a 24-hour track: protected hours as night-indigo bands, brief
/// openings as lime marks, and a needle for now (as on Android and the web).
struct DayTrack: View {
  var bands: [Band]
  var now: Double?
  var height: CGFloat = 34

  var body: some View {
    GeometryReader { geo in
      let w = geo.size.width, h = geo.size.height
      ZStack(alignment: .topLeading) {
        Theme.rule.opacity(0.45)
        ForEach(1..<24, id: \.self) { i in
          Rectangle().fill(Theme.rule).frame(width: 1, height: h).offset(x: w * CGFloat(i) / 24)
        }
        ForEach(Array(bands.enumerated()), id: \.offset) { _, band in
          let inset = band.kind == .open ? h * 0.3 : 0
          Rectangle()
            .fill(band.kind == .open ? Theme.lime : Theme.night)
            .frame(width: max(w * CGFloat(band.to - band.from), 2), height: h - 2 * inset)
            .offset(x: w * CGFloat(band.from), y: inset)
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: min(h / 2, 10), style: .continuous))
      .overlay(alignment: .topLeading) {
        if let now {
          Rectangle().fill(Theme.ink).frame(width: 2, height: h + 6).offset(x: w * CGFloat(now) - 1, y: -3)
        }
      }
    }
    .frame(height: height)
    .accessibilityElement()
    .accessibilityLabel(accessibility)
  }

  private var accessibility: String {
    let protected = bands.filter { $0.kind == .protected }
    if protected.isEmpty { return "Nothing protected this day" }
    return "Protected: " + protected.map { band in
      "\(Self.hour(band.from)) to \(Self.hour(band.to)), \(band.label)"
    }.joined(separator: "; ")
  }
  private static func hour(_ fraction: Double) -> String {
    let minutes = Int((fraction * 24 * 60).rounded())
    return String(format: "%02d:%02d", minutes / 60, minutes % 60)
  }
}

/// Hour labels under a day track.
struct HourScale: View {
  var body: some View {
    HStack {
      ForEach(["00", "06", "12", "18", "24"], id: \.self) { label in
        Text(label).font(Theme.time(11)).foregroundStyle(Theme.faint)
        if label != "24" { Spacer() }
      }
    }
  }
}

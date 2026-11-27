import AppIntents
import SwiftUI

/// The day: one sentence, the 24-hour track, the current and next block, and
/// the week as thin tracks. Planning happens with the assistant.
struct TodayView: View {
  @EnvironmentObject var engine: Engine
  @State private var confirmBrake = false
  @State private var notice: String?
  @AppStorage("bud.siriTip") private var siriTip = true

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      let now = context.date
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          if !engine.authorized { authorizationBanner }
          Text(sentence(now)).font(Theme.heading(30)).foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
          VStack(spacing: 6) {
            DayTrack(bands: bands(for: now), now: DayBands.nowFraction(now))
            HourScale()
          }
          if let segment = engine.plan.segment(at: now), !segment.targets.isEmpty { current(segment, now: now) }
          if let next = engine.plan.segments.first(where: { $0.start > now && !$0.targets.isEmpty }) {
            Card {
              Text("Next").font(Theme.text(13)).foregroundStyle(Theme.muted)
              Text(next.targets.first?.label ?? "Focus").font(Theme.heading(20, style: .title3))
              Text(range(next)).font(Theme.time(14)).foregroundStyle(Theme.muted)
            }
          }
          week(now)
          if !engine.plan.unsupported.isEmpty {
            Text("Not on iPhone: " + engine.plan.unsupported.joined(separator: "; ") + ".")
              .font(Theme.text(13)).foregroundStyle(Theme.muted)
          }
          SiriTipView(intent: FocusStatusIntent(), isVisible: $siriTip)
          footer
        }
        .padding(20)
      }
      .refreshable { await engine.sync(reason: "pull") }
    }
    .background(Theme.paper.ignoresSafeArea())
    .confirmationDialog("Use your emergency brake?", isPresented: $confirmBrake, titleVisibility: .visible) {
      Button("Pause everything for 2 min") {
        Task {
          do { try await engine.emergencyBrake() } catch { notice = error.localizedDescription }
        }
      }
      Button("Keep focusing", role: .cancel) {}
    } message: {
      Text(
        "Every current block pauses on all your devices for two minutes as they sync, then resumes. You get one emergency brake every 24 hours."
      )
    }
    .alert("Bud", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(notice ?? "")
    }
  }

  private var authorizationBanner: some View {
    Card {
      Text("Allow Screen Time so Bud can block on this iPhone.").font(Theme.text(15, weight: 520))
      Button("Allow Screen Time") { Task { await engine.requestAuthorization() } }
        .buttonStyle(PrimaryButtonStyle())
    }
  }

  private func current(_ segment: Segment, now: Date) -> some View {
    let state = engine.plan.state(at: now, openings: Runtime.openings(now: now))
    return Card {
      Text("This time is for").font(Theme.text(13)).foregroundStyle(Theme.muted)
      Text(segment.targets.first?.label ?? "Focus").font(Theme.heading(24, style: .title2))
      if let until = runEnd(after: now) {
        Text("Until " + Theme.clock(until)).font(Theme.time(14)).foregroundStyle(Theme.muted)
      }
      Divider().overlay(Theme.rule)
      ForEach(segment.targets, id: \.target) { planned in
        HStack {
          Text(name(planned.target)).font(Theme.text(15))
          Spacer()
          if state.openTargets.contains(planned.target.key) {
            Text("open").font(Theme.time(13)).foregroundStyle(Theme.onLime)
              .padding(.horizontal, 8).padding(.vertical, 2).background(Theme.lime, in: Capsule())
          } else if let quick = planned.quick, planned.target.kind != .selection {
            Button("Open \(quick.minutes) min") { open(planned.target) }.buttonStyle(QuietButtonStyle())
          }
        }
      }
    }
  }

  private var footer: some View {
    HStack(alignment: .top) {
      Text("Your assistant plans and changes blocks. Ask it, then open Bud to install the change sooner.")
        .font(Theme.text(13)).foregroundStyle(Theme.muted)
      Spacer()
      Menu {
        Button("Emergency brake · 2 min, once a day") { confirmBrake = true }
          .disabled(engine.snapshot?.allowance?.pauseAvailable == false)
        Button("Sync now") { Task { await engine.sync(reason: "menu") } }
      } label: {
        Image(systemName: "ellipsis.circle").font(.title3).foregroundStyle(Theme.muted)
      }
      .accessibilityLabel("More")
    }
  }

  private func week(_ now: Date) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      ForEach(1..<7, id: \.self) { offset in
        let day = Calendar.current.date(byAdding: .day, value: offset, to: now) ?? now
        HStack(spacing: 10) {
          Text(day.formatted(.dateTime.weekday(.abbreviated))).font(Theme.time(12)).foregroundStyle(Theme.muted)
            .frame(width: 36, alignment: .leading)
          DayTrack(bands: bands(for: day), now: nil, height: 10)
        }
      }
    }
  }

  // MARK: Model helpers

  private func open(_ target: IOSTarget) {
    switch engine.quickOpen([target.key]) {
    case .opened(let until): notice = "\(name(target)) is open until \(Theme.clock(until))."
    case .coolingDown(let until): notice = "\(name(target)) can open again at \(Theme.clock(until))."
    case .notAllowed: notice = "Every block holding \(name(target)) must allow a quick opening."
    case .refused(let reason): notice = "iOS could not schedule the re-block, so nothing was opened. \(reason)"
    }
  }

  func name(_ target: IOSTarget) -> String { engine.name(target) }

  /// Bands from the plan, so they show what this iPhone actually restricts.
  private func bands(for day: Date) -> [Band] {
    guard let interval = Calendar.current.dateInterval(of: .day, for: day) else { return [] }
    func frac(_ t: Date) -> Double { min(1, max(0, t.timeIntervalSince(interval.start) / interval.duration)) }
    // A segment with an exception (pause, brake) shows as protected with a lime opening.
    return engine.plan.segments.flatMap { s -> [Band] in
      guard s.end > interval.start, s.start < interval.end else { return [] }
      let label = (s.strict ?? s.targets).first?.label ?? ""
      let protected = Band(from: frac(s.start), to: frac(s.end), kind: .protected, label: label)
      return s.strict == nil ? [protected] : [protected, Band(from: protected.from, to: protected.to, kind: .open, label: label)]
    } + bandsBeforePlan(interval, frac)
  }

  /// The plan starts at its build time; earlier hours of today come from the snapshot.
  private func bandsBeforePlan(_ day: DateInterval, _ frac: (Date) -> Double) -> [Band] {
    let start = engine.plan.builtAt
    guard start > day.start, let sessions = engine.snapshot?.sessions else { return [] }
    return DayBands.bands(sessions, day: day.start).compactMap { band in
      let cut = min(band.to, frac(start))
      return cut > band.from ? Band(from: band.from, to: cut, kind: band.kind, label: band.label) : nil
    }
  }

  private func runEnd(after now: Date) -> Date? {
    guard var index = engine.plan.segments.firstIndex(where: { $0.start <= now && now < $0.end }) else { return nil }
    let segments = engine.plan.segments
    while index + 1 < segments.count, segments[index + 1].start == segments[index].end,
      !segments[index + 1].targets.isEmpty
    {
      index += 1
    }
    return segments[index].end
  }

  private func sentence(_ now: Date) -> String {
    if engine.credential == nil && engine.plan.segments.isEmpty { return "Not paired yet." }
    if let segment = engine.plan.segment(at: now), !segment.targets.isEmpty, let end = runEnd(after: now) {
      return "Protected until \(Self.when(end, now: now))."
    }
    if let next = engine.plan.segments.first(where: { $0.start > now && !$0.targets.isEmpty }) {
      return "Free until \(Self.when(next.start, now: now))."
    }
    return "Free. Nothing is planned."
  }

  private func range(_ s: Segment) -> String {
    Self.when(s.start, now: Date()) + " – " + Theme.clock(s.end)
  }

  static func when(_ date: Date, now: Date) -> String {
    if Calendar.current.isDate(date, inSameDayAs: now) { return Theme.clock(date) }
    return date.formatted(.dateTime.weekday(.abbreviated)) + " " + Theme.clock(date)
  }
}

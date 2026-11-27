import DeviceActivity
import XCTest

/// Schedule → DeviceActivity windows within Apple's documented limits
/// (interval ≥ 15 minutes, ≤ one week, ≤ 20 monitored activities).
final class ActivityWindowsTests: XCTestCase {
  let now = Fixture.at("2026-10-09T08:00:00Z")

  func testEachChangePointIsOneShortActivityStartingThere() {
    let changes = [Fixture.at("2026-10-09T08:02:00Z"), Fixture.at("2026-10-09T09:00:00Z")]
    let windows = ActivityWindows.plan(changes: changes, now: now)
    XCTAssertEqual(windows.map(\.start), changes)
    for w in windows {
      XCTAssertGreaterThanOrEqual(w.end.timeIntervalSince(w.start), ActivityWindows.minimumInterval)
      XCTAssertLessThanOrEqual(w.end.timeIntervalSince(w.start), 7 * 86400)
      XCTAssertEqual(ActivityWindow.boundary(of: w.name), w.start)
    }
    // A two-minute emergency brake or quick opening is a change two minutes away,
    // not a two-minute interval, so it fits the 15-minute minimum.
    XCTAssertEqual(windows[0].name, "bud.at.1791532920")
  }

  func testOnlyTheNextChangesAreRegisteredAndPastOnesDropped() {
    let changes = (0..<1000).map { now.addingTimeInterval(Double($0) * 3600 - 7200) }
    let windows = ActivityWindows.plan(changes: changes + changes, now: now)
    XCTAssertEqual(windows.count, ActivityWindows.budget)
    XCTAssertLessThan(ActivityWindows.budget, ActivityWindows.appleLimit)
    XCTAssertEqual(windows.first?.start, now.addingTimeInterval(3600))
    XCTAssertEqual(Set(windows.map(\.name)).count, windows.count)
    XCTAssertTrue(ActivityWindows.plan(changes: [now.addingTimeInterval(3)], now: now).isEmpty)
  }

  func testLongAndShortBlocksAlike() {
    // A 30-day block and a 5-minute block each need only their two change points.
    let long = Fixture.session("l", "2026-10-10T08:00:00Z", "2026-11-09T08:00:00Z", rules: [Fixture.web("a.com")])
    let short = Fixture.session("s", "2026-10-09T09:00:00Z", "2026-10-09T09:05:00Z", rules: [Fixture.web("b.com")])
    let plan = EnforcementPlan.build(sessions: [long, short], version: 1, aliases: [], now: now)
    let windows = ActivityWindows.plan(changes: plan.wakeTimes(after: now, openings: []), now: now)
    XCTAssertEqual(windows.map(\.start), [
      Fixture.at("2026-10-09T09:00:00Z"), Fixture.at("2026-10-09T09:05:00Z"),
      Fixture.at("2026-10-10T08:00:00Z"), Fixture.at("2026-11-09T08:00:00Z"),
    ])
  }

  func testRecurringDailyBlocksRollForward() {
    let iso = ISO8601DateFormatter()
    let sessions = (0..<14).map { day -> FocusSession in
      let start = Fixture.at("2026-10-09T20:00:00Z").addingTimeInterval(Double(day) * 86400)
      return Fixture.session(
        "d\(day)", iso.string(from: start), iso.string(from: start.addingTimeInterval(9 * 3600)), rules: [Fixture.web("a.com")])
    }
    let plan = EnforcementPlan.build(sessions: sessions, version: 1, aliases: [], now: now)
    let first = ActivityWindows.plan(changes: plan.wakeTimes(after: now, openings: []), now: now)
    XCTAssertEqual(first.count, 18)
    // When the 18th change point fires, the monitor registers the next ones.
    let later = first.last!.start
    let next = ActivityWindows.plan(changes: plan.wakeTimes(after: later, openings: []), now: later)
    XCTAssertEqual(next.first?.start, Fixture.at("2026-10-18T20:00:00Z"))
    XCTAssertEqual(next.count, 10)
  }

  func testCallbacksSlightlyEarlyEvaluateTheirBoundary() {
    let boundary = Fixture.at("2026-10-09T09:00:00Z")
    let name = ActivityWindow(start: boundary, end: boundary).name
    XCTAssertEqual(ActivityWindows.evaluationTime(activity: name, now: boundary.addingTimeInterval(-20)), boundary)
    let early = boundary.addingTimeInterval(-3600)
    XCTAssertEqual(ActivityWindows.evaluationTime(activity: name, now: early), early)
    let late = boundary.addingTimeInterval(30)
    XCTAssertEqual(ActivityWindows.evaluationTime(activity: name, now: late), late)
    XCTAssertEqual(ActivityWindows.evaluationTime(activity: "other", now: late), late)
  }

  /// Daylight saving: 02:30 local happens twice on 2026-10-25 in Berlin. The
  /// components carry the zone and calendar; this checks that they still name
  /// one instant each, including the second 02:30 (UTC+1).
  func testComponentsNameExactInstantsAcrossDST() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
    for iso in [
      "2026-10-25T00:30:00Z",  // first 02:30 (CEST)
      "2026-10-25T01:30:00Z",  // second 02:30 (CET)
      "2026-03-29T01:30:00Z",  // 03:30 CEST, right after the spring gap
      "2026-10-09T08:00:07Z",
    ] {
      let instant = Fixture.at(iso)
      let components = ActivityWindows.components(instant, calendar: calendar)
      let resolved = try XCTUnwrap(calendar.date(from: components))
      XCTAssertEqual(resolved, instant, "Calendar \(iso)")
    }
  }

  /// What DeviceActivity itself computes for Bud's schedules: `nextInterval`
  /// runs in-process, so this is framework behavior observed in the Simulator,
  /// not proof that the system fires callbacks at that moment on a device.
  func testDeviceActivityReadsTheComponentsAsTheIntendedInstant() throws {
    let start = Date().addingTimeInterval(2 * 60).rounded()
    let window = ActivityWindow(start: start, end: start.addingTimeInterval(ActivityWindows.length))
    let schedule = Scheduler.schedule(for: window)
    XCTAssertFalse(schedule.repeats)
    let interval = try XCTUnwrap(schedule.nextInterval)
    XCTAssertEqual(interval.start.timeIntervalSince1970, start.timeIntervalSince1970, accuracy: 1)
    XCTAssertEqual(interval.end.timeIntervalSince1970, window.end.timeIntervalSince1970, accuracy: 1)
  }

  /// The same check in a zone other than the device's.
  func testDeviceActivityHonorsTheComponentsTimeZone() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
    let start = Date().addingTimeInterval(86400).rounded()
    let window = ActivityWindow(start: start, end: start.addingTimeInterval(ActivityWindows.length))
    let schedule = Scheduler.schedule(for: window, calendar: calendar)
    let interval = try XCTUnwrap(schedule.nextInterval)
    XCTAssertEqual(interval.start.timeIntervalSince1970, start.timeIntervalSince1970, accuracy: 1)
  }

  /// Both 02:30s of Berlin's 2026-10-25 fall-back night, as DeviceActivity reads them.
  func testDeviceActivityGetsBothOccurrencesOfTheRepeatedHour() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
    for iso in ["2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z", "2026-10-25T01:59:59Z", "2026-10-25T02:00:00Z"] {
      let start = Fixture.at(iso)
      guard start > Date() else { continue }  // nextInterval is only defined ahead of now
      let window = ActivityWindow(start: start, end: start.addingTimeInterval(ActivityWindows.length))
      let interval = try XCTUnwrap(Scheduler.schedule(for: window, calendar: calendar).nextInterval)
      XCTAssertEqual(interval.start, start, iso)
      XCTAssertEqual(interval.end, window.end, iso)
    }
  }
}

extension Date {
  fileprivate func rounded() -> Date { Date(timeIntervalSince1970: timeIntervalSince1970.rounded()) }
}

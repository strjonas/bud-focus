import XCTest

final class PlanTests: XCTestCase {
  let now = Fixture.at("2026-10-09T08:00:00Z")

  func testOverlappingBlocksBecomeNonOverlappingSegments() {
    let a = Fixture.session("a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.web("tiktok.com")], goal: "Essay")
    let b = Fixture.session("b", "2026-10-09T10:00:00Z", "2026-10-09T12:00:00Z", rules: [Fixture.app("com.reddit.Reddit")])
    let plan = EnforcementPlan.build(sessions: [a, b], version: 7, aliases: [], now: now)
    XCTAssertEqual(plan.segments.map(\.start), [
      Fixture.at("2026-10-09T09:00:00Z"), Fixture.at("2026-10-09T10:00:00Z"), Fixture.at("2026-10-09T11:00:00Z"),
    ])
    XCTAssertEqual(plan.segments[1].targets.map(\.target.key), ["ios:com.reddit.Reddit", "ios:com.zhiliaoapp.musically", "tiktok.com"])
    XCTAssertEqual(plan.segments[0].targets.first?.label, "Essay")
    XCTAssertEqual(plan.boundaries(after: now).count, 4)
    let state = plan.state(at: Fixture.at("2026-10-09T10:30:00Z"), openings: [])
    XCTAssertEqual(state.bundleIds.sorted(), ["com.reddit.Reddit", "com.zhiliaoapp.musically"])
    XCTAssertEqual(state.domains, ["tiktok.com"])
  }

  func testBackToBackBlocksWithTheSameTargetsNeedNoBoundaryBetween() {
    let a = Fixture.session("a", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z", rules: [Fixture.web("tiktok.com")], goal: "Deep work")
    let b = Fixture.session("b", "2026-10-09T10:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.web("tiktok.com")], goal: "Deep work")
    let plan = EnforcementPlan.build(sessions: [a, b], version: 1, aliases: [], now: now)
    XCTAssertEqual(plan.segments.count, 1)
    XCTAssertEqual(plan.boundaries(after: now), [Fixture.at("2026-10-09T09:00:00Z"), Fixture.at("2026-10-09T11:00:00Z")])
    XCTAssertEqual(plan.freeAt(.domain("tiktok.com"), after: Fixture.at("2026-10-09T09:30:00Z")), Fixture.at("2026-10-09T11:00:00Z"))
  }

  func testEndedSessionsAndOtherPlatformsAreIgnored() {
    let ended = Fixture.session("a", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z", rules: [Fixture.web("tiktok.com")], status: "ended")
    let android = Fixture.session("b", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z", rules: [Rule(kind: "android_app", packageId: "x.y")])
    XCTAssertTrue(EnforcementPlan.build(sessions: [ended, android], version: 1, aliases: [], now: now).segments.isEmpty)
  }

  func testEmergencyBrakeIsAnExceptionWithAnEndToRegister() {
    let brake = FocusPause(
      id: "p", startsAt: "2026-10-09T09:30:00Z", endsAt: "2026-10-09T09:32:00Z", reason: "Two-minute emergency brake",
      source: "dashboard")
    let s = Fixture.session(
      "a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.web("tiktok.com")], pauses: [brake])
    let plan = EnforcementPlan.build(sessions: [s], version: 1, aliases: [], now: Fixture.at("2026-10-09T09:30:10Z"))
    let t = Fixture.at("2026-10-09T09:31:00Z")
    XCTAssertTrue(plan.state(at: t, openings: []).restricted.isEmpty)
    XCTAssertEqual(plan.exceptionEnds(at: t, openings: []), [Fixture.at("2026-10-09T09:32:00Z")])
    // Failing closed restores the commitment while the brake's end is not registered.
    XCTAssertEqual(plan.state(at: t, openings: [], failClosed: true).domains, ["tiktok.com"])
    XCTAssertEqual(plan.state(at: Fixture.at("2026-10-09T09:32:00Z"), openings: []).domains, ["tiktok.com"])
    XCTAssertEqual(plan.wakeTimes(after: t, openings: []).first, Fixture.at("2026-10-09T09:32:00Z"))
  }

  func testTargetedExceptionRemovesOnlyItsRule() {
    let pause = FocusPause(
      id: "p", startsAt: "2026-10-09T09:30:00Z", endsAt: "2026-10-09T09:40:00Z", reason: "Message a friend",
      source: "assistant", rules: [Fixture.web("tiktok.com")])
    let s = Fixture.session(
      "a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z",
      rules: [Fixture.web("tiktok.com"), Fixture.app("com.reddit.Reddit")], pauses: [pause])
    let plan = EnforcementPlan.build(sessions: [s], version: 1, aliases: [], now: now)
    let during = plan.state(at: Fixture.at("2026-10-09T09:35:00Z"), openings: [])
    XCTAssertEqual(during.bundleIds, ["com.reddit.Reddit"])
    XCTAssertEqual(during.domains, [])
  }

  func testQuickOpeningClosesOnTimeAndCoolsDown() {
    let quick = Quick(minutes: 2, cooldown: 10)
    let s = Fixture.session(
      "a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.app("com.reddit.Reddit", quick: quick)])
    let plan = EnforcementPlan.build(sessions: [s], version: 1, aliases: [], now: now)
    let t = Fixture.at("2026-10-09T09:10:00Z")
    let holders = plan.state(at: t, openings: []).restricted
    guard case .open(let template) = QuickOpen.decide(holders: holders, openings: [], token: nil, now: t) else {
      return XCTFail("quick open should be permitted")
    }
    XCTAssertEqual(template.openUntil, t.addingTimeInterval(120))
    XCTAssertEqual(template.cooldownUntil, t.addingTimeInterval(720))
    let openings = QuickOpen.openings(for: template, holders: holders)
    XCTAssertTrue(plan.state(at: t.addingTimeInterval(60), openings: openings).restricted.isEmpty)
    XCTAssertEqual(plan.state(at: t.addingTimeInterval(120), openings: openings).bundleIds, ["com.reddit.Reddit"])
    XCTAssertEqual(plan.exceptionEnds(at: t.addingTimeInterval(60), openings: openings), [t.addingTimeInterval(120)])
    XCTAssertEqual(plan.wakeTimes(after: t, openings: openings).first, t.addingTimeInterval(120))
    XCTAssertEqual(
      QuickOpen.decide(holders: holders, openings: openings, token: nil, now: t.addingTimeInterval(300)),
      .coolingDown(until: t.addingTimeInterval(720)))
    XCTAssertTrue(QuickOpen.prune(openings, now: t.addingTimeInterval(721)).isEmpty)
  }

  func testStrictCommitmentWinsOverAQuickOpening() {
    let quick = Quick(minutes: 5, cooldown: 0)
    let flexible = Fixture.session(
      "a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.app("com.reddit.Reddit", quick: quick)])
    let strict = Fixture.session("b", "2026-10-09T09:12:00Z", "2026-10-09T10:00:00Z", rules: [Fixture.app("com.reddit.Reddit")])
    let plan = EnforcementPlan.build(sessions: [flexible, strict], version: 1, aliases: [], now: now)
    let t = Fixture.at("2026-10-09T09:10:00Z")
    guard case .open(let template) = QuickOpen.decide(
      holders: plan.state(at: t, openings: []).restricted, openings: [], token: nil, now: t)
    else { return XCTFail() }
    let openings = [template]
    XCTAssertTrue(plan.state(at: Fixture.at("2026-10-09T09:11:00Z"), openings: openings).restricted.isEmpty)
    // The strict block installed during the opening closes it at once.
    XCTAssertEqual(plan.state(at: Fixture.at("2026-10-09T09:12:00Z"), openings: openings).bundleIds, ["com.reddit.Reddit"])
    XCTAssertEqual(
      QuickOpen.decide(
        holders: plan.state(at: Fixture.at("2026-10-09T09:20:00Z"), openings: []).restricted, openings: [], token: nil,
        now: Fixture.at("2026-10-09T09:20:00Z")), .notAllowed)
  }

  func testSelectionOpeningOpensOnlyItsToken() {
    let s = Fixture.session(
      "a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z",
      rules: [Fixture.selection("distractions", quick: Quick(minutes: 2, cooldown: 5))])
    let plan = EnforcementPlan.build(sessions: [s], version: 1, aliases: ["distractions"], now: now)
    let t = Fixture.at("2026-10-09T09:10:00Z")
    let holders = plan.state(at: t, openings: []).restricted
    guard case .open(let template) = QuickOpen.decide(holders: holders, openings: [], token: Data([1, 2, 3]), now: t)
    else { return XCTFail() }
    let state = plan.state(at: t, openings: QuickOpen.openings(for: template, holders: holders))
    XCTAssertEqual(state.aliases, ["distractions"])
    XCTAssertEqual(state.openTokens["ios-selection:distractions"], [Data([1, 2, 3])])
  }

  func testUnknownSelectionIsReportedUntilChosen() {
    let s = Fixture.session("a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.selection("distractions")])
    XCTAssertTrue(EnforcementPlan.build(sessions: [s], version: 1, aliases: [], now: now).segments.isEmpty)
    XCTAssertEqual(
      EnforcementPlan.build(sessions: [s], version: 1, aliases: [], now: now).unsupported,
      ["ios-selection:distractions (not chosen on this iPhone yet)"])
    XCTAssertEqual(EnforcementPlan.build(sessions: [s], version: 1, aliases: ["distractions"], now: now).segments.count, 1)
  }

  func testPlanRoundTripsThroughTheAppGroupEncoding() throws {
    let s = Fixture.session("a", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.web("tiktok.com")])
    let plan = EnforcementPlan.build(sessions: [s], version: 3, blockScreen: ["accent": "#d8f04a"], aliases: [], now: now)
    try SharedStore.write(plan, "test-plan.json")
    XCTAssertEqual(SharedStore.read("test-plan.json", as: EnforcementPlan.self), plan)
    SharedStore.remove("test-plan.json")
  }

  func testAThousandIntervalsBuildQuickly() {
    let base = Fixture.at("2026-10-09T09:00:00Z")
    let iso = ISO8601DateFormatter()
    let sessions = (0..<1000).map { i -> FocusSession in
      let start = base.addingTimeInterval(Double(i) * 3 * 3600)
      return Fixture.session(
        "s\(i)", iso.string(from: start), iso.string(from: start.addingTimeInterval(3600)),
        rules: [Fixture.web("tiktok.com"), Fixture.selection("distractions")])
    }
    let options = XCTMeasureOptions()
    options.iterationCount = 3
    measure(options: options) {
      let plan = EnforcementPlan.build(sessions: sessions, version: 1, aliases: ["distractions"], now: now)
      XCTAssertEqual(plan.segments.count, 1000)
    }
  }
}

import XCTest

/// Siri/Shortcuts decisions: open only what the block allows, otherwise coach.
final class CoachTests: XCTestCase {
  let now = Fixture.at("2026-10-09T09:20:00Z")
  func name(_ t: IOSTarget) -> String {
    switch t.kind {
    case .app: return Targets.appNames[t.value] ?? t.value
    case .domain: return t.value
    case .selection: return "Distractions"
    }
  }
  func plan(_ rules: [Rule], goal: String = "Thesis chapter 3") -> EnforcementPlan {
    let s = Fixture.session("a", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z", rules: rules, goal: goal)
    return EnforcementPlan.build(sessions: [s], version: 1, aliases: ["distractions"], now: Fixture.at("2026-10-09T08:00:00Z"))
  }

  func testReasonsAreClassifiedConservatively() {
    XCTAssertEqual(Coach.classify(nil), .missing)
    XCTAssertEqual(Coach.classify("  "), .missing)
    XCTAssertEqual(Coach.classify("I'm bored"), .impulse)
    XCTAssertEqual(Coach.classify("just scrolling"), .impulse)
    XCTAssertEqual(Coach.classify("why not"), .impulse)
    XCTAssertEqual(Coach.classify("I need to reply to a message from my mom"), .need)
    XCTAssertEqual(Coach.classify("Nachricht von Mama beantworten"), .need)
    XCTAssertEqual(Coach.classify("looking up tonight's dinner recipe"), .unclear)
  }

  func testSpokenNamesMatchAppsAndSites() {
    let held = plan([Fixture.web("tiktok.com"), Fixture.app("com.reddit.Reddit")]).state(at: now, openings: []).restricted
    XCTAssertEqual(Coach.match("TikTok", in: held, name: name).map(\.target.key).sorted(), ["ios:com.zhiliaoapp.musically", "tiktok.com"])
    XCTAssertEqual(Coach.match("reddit", in: held, name: name).map(\.target.key), ["ios:com.reddit.Reddit"])
    XCTAssertTrue(Coach.match("Instagram", in: held, name: name).isEmpty)
    XCTAssertTrue(Coach.match("computer", in: held, name: name).isEmpty)
    XCTAssertTrue(Coach.match("", in: held, name: name).isEmpty)
  }

  func testOpensOnlyWhatTheBlockAllows() {
    let quick = plan([Fixture.web("tiktok.com", quick: Quick(minutes: 2, cooldown: 30))])
    XCTAssertEqual(
      Coach.opening("TikTok", reason: nil, plan: quick, openings: [], openedToday: 0, now: now, name: name),
      .open(keys: ["ios:com.zhiliaoapp.musically", "tiktok.com"]))
    let strict = plan([Fixture.web("tiktok.com")])
    let answer = Coach.opening("TikTok", reason: "bored", plan: strict, openings: [], openedToday: 2, now: now, name: name)
    XCTAssertEqual(answer, .hold(goal: "Thesis chapter 3", until: Fixture.at("2026-10-09T10:00:00Z"), reason: .impulse, openedToday: 2))
    let text = Coach.say(answer, spoken: "TikTok", now: now)
    XCTAssertTrue(text.contains("Thesis chapter 3"))
    XCTAssertTrue(text.contains("40 minutes left"))
    XCTAssertTrue(text.contains("opening number 3 today"))
    XCTAssertTrue(
      Coach.say(
        Coach.opening("TikTok", reason: "reply to my boss's message", plan: strict, openings: [], openedToday: 0, now: now, name: name),
        spoken: "TikTok", now: now).contains("emergency brake"))
    XCTAssertEqual(
      Coach.opening("YouTube", reason: nil, plan: strict, openings: [], openedToday: 0, now: now, name: name), .notBlocked)
  }

  func testCooldownIsRespected() {
    let quick = plan([Fixture.web("tiktok.com", quick: Quick(minutes: 2, cooldown: 30))])
    let opened = QuickOpening(
      targetKey: "tiktok.com", token: nil, openedAt: now.addingTimeInterval(-300), openUntil: now.addingTimeInterval(-180),
      cooldownUntil: now.addingTimeInterval(1620))
    guard case .coolingDown = Coach.opening("tiktok", reason: nil, plan: quick, openings: [opened], openedToday: 1, now: now, name: name)
    else { return XCTFail("cooldown expected") }
  }

  func testSelectionAppsOpenFromTheirShield() {
    let flexible = plan([Fixture.selection("distractions", quick: Quick(minutes: 2, cooldown: 10))])
    XCTAssertEqual(
      Coach.opening("Instagram", reason: nil, plan: flexible, openings: [], openedToday: 0, now: now, name: name),
      .useShield(selection: "Distractions"))
    let strict = plan([Fixture.selection("distractions")])
    guard case .hold = Coach.opening("Instagram", reason: "bored", plan: strict, openings: [], openedToday: 0, now: now, name: name)
    else { return XCTFail("hold expected") }
  }

  func testStatusSaysWhatAndUntilWhen() {
    let p = plan([Fixture.web("tiktok.com"), Fixture.selection("distractions")])
    let active = Coach.status(plan: p, openings: [], authorized: true, now: now, name: name)
    XCTAssertTrue(active.hasPrefix("Protected until"))
    XCTAssertTrue(active.contains("for Thesis chapter 3"))
    XCTAssertTrue(active.contains("Distractions"))
    XCTAssertTrue(active.contains("TikTok"))
    let before = Coach.status(plan: p, openings: [], authorized: false, now: Fixture.at("2026-10-09T08:30:00Z"), name: name)
    XCTAssertTrue(before.hasPrefix("Free until"))
    XCTAssertTrue(before.contains("Screen Time isn't allowed"))
    XCTAssertEqual(
      Coach.status(plan: .empty, openings: [], authorized: true, now: now, name: name), "Nothing is planned on this iPhone.")
  }

  func testFocusChoicesAndRequests() throws {
    let profiles = [
      ServerProfile(id: "android-only", name: "Phone apps", rules: [Rule(kind: "android_app", packageId: "a.b")]),
      ServerProfile(id: "social", name: "Social", rules: [Fixture.web("tiktok.com")]),
    ]
    let choices = FocusChoice.all(selections: [("distractions", "Distractions")], profiles: profiles)
    XCTAssertEqual(choices.map(\.id), ["selection:distractions", "profile:social"])
    let start = Fixture.at("2026-10-09T09:00:00Z")
    let zone = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
    let selection = choices[0].sessionRequest(
      deviceId: "iphone-1", start: start, end: start.addingTimeInterval(3000), goal: " Thesis ", key: "k", zone: zone)
    XCTAssertEqual(selection["targets"] as? [String], ["ios-selection:distractions"])
    XCTAssertNil(selection["profileId"])
    XCTAssertEqual(selection["goal"] as? String, "Thesis")
    XCTAssertEqual(selection["deviceIds"] as? [String], ["iphone-1"])
    XCTAssertEqual(selection["endsAt"] as? String, "2026-10-09T09:50:00Z")
    let profile = choices[1].sessionRequest(deviceId: "iphone-1", start: start, end: start, goal: nil, key: "k", zone: zone)
    XCTAssertEqual(profile["profileId"] as? String, "social")
    XCTAssertNil(profile["goal"])
    XCTAssertEqual(profile["timeZone"] as? String, "Europe/Berlin")
  }
}

import XCTest

final class PolicyTests: XCTestCase {
  /// The shape `GET /device/state` returns (apps/server/user-state.ts deviceState),
  /// including fields the iPhone ignores.
  let serverJSON = """
    {
      "version": 42, "policyVersion": 3, "serverTime": "2026-10-09T10:00:00.000Z",
      "deviceId": "iphone-1",
      "blockScreen": {"background": "#26345a", "motif": "day", "message": "Breathe."},
      "limits": {"maxSessionMs": 31622400000, "maxBlockedPerDayMs": 86400000},
      "profiles": [{"id": "social", "name": "Social", "rules": [], "canDeleteOnDevice": false}],
      "allowance": {"pauseAvailable": true, "endAvailable": false, "pauseResetsAt": null, "endResetsAt": "2026-10-12T08:00:00.000Z"},
      "sessions": [{
        "id": "s1", "profileId": "social", "startsAt": "2026-10-09T09:00:00.000Z",
        "endsAt": "2026-10-09T12:00:00.000Z", "timeZone": "Europe/Berlin", "deviceIds": ["iphone-1", "mac-1"],
        "idempotencyKey": "k1", "createdAt": "2026-10-08T20:00:00.000Z", "locked": true,
        "profileName": "Social", "goal": "Thesis chapter 3", "revision": 2, "status": "active",
        "seriesId": "series-1", "tag": "calendar",
        "rules": [
          {"kind": "web_domain", "domain": "tiktok.com", "includeSubdomains": true, "quick": {"minutes": 2, "cooldown": 30}},
          {"kind": "web_path", "domain": "instagram.com", "pathPrefix": "/reels", "includeSubdomains": true},
          {"kind": "android_feature", "packageId": "com.instagram.android", "feature": "instagram_reels"},
          {"kind": "android_app", "packageId": "com.zhiliaoapp.musically"},
          {"kind": "ios_selection", "alias": "distractions"},
          {"kind": "ios_app", "bundleId": "com.reddit.Reddit"}
        ],
        "pauses": [{"id": "p1", "startsAt": "2026-10-09T10:00:00.000Z", "endsAt": "2026-10-09T10:02:00.000Z",
                    "reason": "Two-minute emergency brake", "source": "dashboard"}]
      }]
    }
    """

  func testDecodesAndInstallsServerState() throws {
    let snapshot = try JSONDecoder().decode(Snapshot.self, from: Data(serverJSON.utf8))
    XCTAssertEqual(snapshot.allowance?.pauseAvailable, true)
    XCTAssertEqual(snapshot.blockScreen?["message"], "Breathe.")
    let installed = try Policy.install(
      snapshot, old: nil, deviceId: "iphone-1", now: Fixture.at("2026-10-09T09:30:00Z"),
      controlDomain: "bud.example.workers.dev")
    XCTAssertEqual(installed.sessions.count, 1)
    XCTAssertEqual(installed.sessions[0].rules.count, 6)
    XCTAssertEqual(installed.sessions[0].seriesId, "series-1")
  }

  func testRefusesForeignOlderAndPrePolicy3State() throws {
    let s = Fixture.session("s", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z", rules: [Fixture.web("tiktok.com")])
    let now = Fixture.at("2026-10-09T08:00:00Z")
    let installed = try Policy.install(Fixture.snapshot(5, [s]), old: nil, deviceId: Fixture.device, now: now)
    XCTAssertThrowsError(try Policy.install(Fixture.snapshot(4, [s]), old: installed, deviceId: Fixture.device, now: now))
    XCTAssertThrowsError(try Policy.install(Fixture.snapshot(6, [s]), old: installed, deviceId: "other", now: now))
    var legacy = Fixture.snapshot(6, [s])
    legacy.policyVersion = 2
    XCTAssertThrowsError(try Policy.install(legacy, old: installed, deviceId: Fixture.device, now: now))
  }

  func testCommittedSessionChangesNeedAHigherRevision() throws {
    let now = Fixture.at("2026-10-09T08:00:00Z")
    var s = Fixture.session("s", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.web("tiktok.com")])
    let first = try Policy.install(Fixture.snapshot(1, [s]), old: nil, deviceId: Fixture.device, now: now)
    s.endsAt = "2026-10-09T09:30:00Z"
    XCTAssertThrowsError(try Policy.install(Fixture.snapshot(2, [s]), old: first, deviceId: Fixture.device, now: now))
    s.revision = 2
    let second = try Policy.install(Fixture.snapshot(2, [s]), old: first, deviceId: Fixture.device, now: now)
    XCTAssertEqual(second.sessions[0].endsAt, "2026-10-09T09:30:00Z")
    s.revision = 1
    XCTAssertThrowsError(try Policy.install(Fixture.snapshot(3, [s]), old: second, deviceId: Fixture.device, now: now))
  }

  func testOmissionDoesNotCancelACachedCommitment() throws {
    let now = Fixture.at("2026-10-09T08:00:00Z")
    let s = Fixture.session("s", "2026-10-09T09:00:00Z", "2026-10-09T11:00:00Z", rules: [Fixture.web("tiktok.com")])
    let first = try Policy.install(Fixture.snapshot(1, [s]), old: nil, deviceId: Fixture.device, now: now)
    let second = try Policy.install(Fixture.snapshot(2, []), old: first, deviceId: Fixture.device, now: now)
    XCTAssertEqual(second.sessions.map(\.id), ["s"])
  }

  func testProtectedAndInvalidTargetsAreRefused() {
    let now = Fixture.at("2026-10-09T08:00:00Z")
    for rule in [
      Fixture.app("com.apple.Preferences"), Fixture.app("com.anthropic.claude"), Fixture.web("claude.ai"),
      Fixture.web("bud.example.workers.dev"), Fixture.web("Upper.com"), Fixture.selection("Not An Alias"),
      Rule(kind: "web_domain", domain: "tiktok.com", includeSubdomains: true, quick: Quick(minutes: 31, cooldown: 0)),
    ] {
      let s = Fixture.session("s", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z", rules: [rule])
      XCTAssertThrowsError(
        try Policy.install(
          Fixture.snapshot(1, [s]), old: nil, deviceId: Fixture.device, now: now,
          controlDomain: "bud.example.workers.dev"), "\(rule)")
    }
  }

  func testUnknownRuleKindsAreKeptAndReportedNotFatal() throws {
    let s = Fixture.session(
      "s", "2026-10-09T09:00:00Z", "2026-10-09T10:00:00Z",
      rules: [Rule(kind: "windows_app"), Fixture.web("tiktok.com")])
    let installed = try Policy.install(
      Fixture.snapshot(1, [s]), old: nil, deviceId: Fixture.device, now: Fixture.at("2026-10-09T08:00:00Z"))
    let plan = EnforcementPlan.build(
      sessions: installed.sessions, version: 1, aliases: [], now: Fixture.at("2026-10-09T08:00:00Z"))
    XCTAssertEqual(plan.unsupported, ["windows_app (unknown to this version of Bud for iPhone)"])
  }

  func testSanityBoundsMatchPolicy3() {
    let now = Fixture.at("2026-10-09T08:00:00Z")
    let tooLong = Fixture.session("s", "2026-10-09T09:00:00Z", "2027-10-11T09:00:00Z", rules: [Fixture.web("a.com")])
    XCTAssertThrowsError(try Policy.install(Fixture.snapshot(1, [tooLong]), old: nil, deviceId: Fixture.device, now: now))
    let longButFine = Fixture.session("s", "2026-10-09T09:00:00Z", "2027-03-01T09:00:00Z", rules: [Fixture.web("a.com")])
    XCTAssertNoThrow(try Policy.install(Fixture.snapshot(1, [longButFine]), old: nil, deviceId: Fixture.device, now: now))
    let longPause = Fixture.session(
      "s", "2026-10-09T09:00:00Z", "2026-10-09T12:00:00Z", rules: [Fixture.web("a.com")],
      pauses: [FocusPause(id: "p", startsAt: "2026-10-09T09:00:00Z", endsAt: "2026-10-09T10:30:00Z", reason: "x", source: "assistant")])
    XCTAssertThrowsError(try Policy.install(Fixture.snapshot(1, [longPause]), old: nil, deviceId: Fixture.device, now: now))
  }

  func testPermittedQuickNeedsEveryHolder() {
    XCTAssertNil(Policy.permittedQuick([Quick(minutes: 2, cooldown: 10), nil]))
    XCTAssertNil(Policy.permittedQuick([]))
    XCTAssertEqual(
      Policy.permittedQuick([Quick(minutes: 2, cooldown: 10), Quick(minutes: 5, cooldown: 30)]),
      Quick(minutes: 2, cooldown: 30))
  }

  func testBasicReceiptUsesOnlyFieldsTheServerAccepts() {
    // apps/server/user-state.ts acknowledge() is .strict(); unknown keys are a 400.
    let accepted: Set<String> = [
      "version", "accessibilityEnabled", "exactAlarms", "chromeConnected", "webBlocking", "systemWebFilter",
      "chromeAppliedVersion", "policyVersion", "chromePolicyVersion", "lastPushReceivedAt", "pushToken",
    ]
    let health = DeviceHealth(
      screenTime: "approved", appliedVersion: 3, selections: ["distractions"], unsupported: ["instagram-reels"],
      scheduled: 4, scheduleError: nil, nextChangeAt: Fixture.at("2026-10-09T09:00:00Z"), backgroundRefresh: true)
    XCTAssertTrue(Set(Receipt.basic(version: 3, health: health).keys).isSubset(of: accepted))
    XCTAssertEqual(Receipt.basic(version: 3, health: health)["webBlocking"] as? Bool, true)
    let ios = Receipt.extended(version: 3, health: health)["ios"] as? [String: Any]
    XCTAssertEqual(ios?["selections"] as? [String], ["distractions"])
    XCTAssertEqual(ios?["nextChangeAt"] as? String, "2026-10-09T09:00:00Z")
  }
}

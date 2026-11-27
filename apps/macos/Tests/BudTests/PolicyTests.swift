import XCTest

@testable import Bud

final class PolicyTests: XCTestCase {
  func testNewCooldownKeepsEarlierOpening() {
    let start = Date(timeIntervalSince1970: 1000)
    XCTAssertEqual(Policy.quickCooldownUntil(openedAt: start, storedUntil: start.addingTimeInterval(300), permission: Quick(minutes: 2, cooldown: 20)), start.addingTimeInterval(1320))
    XCTAssertEqual(Policy.quickCooldownUntil(openedAt: start, storedUntil: start.addingTimeInterval(720), permission: Quick(minutes: 1, cooldown: 1)), start.addingTimeInterval(720))
  }
  func testQuickOpenRespectsOverlappingCommitmentsAndLocalBounds() throws {
    let strict = Rule(kind: "mac_app", bundleId: "dev.bud.fixture")
    var flexible = strict
    flexible.quick = Quick(minutes: 2, cooldown: 10)
    var short = strict
    short.quick = Quick(minutes: 1, cooldown: 20)
    XCTAssertNil(Policy.permittedQuick([strict, flexible]))
    XCTAssertNil(Policy.permittedQuick([flexible, strict]))
    XCTAssertEqual(Policy.permittedQuick([flexible, short])?.minutes, 1)
    XCTAssertEqual(Policy.permittedQuick([flexible, short])?.cooldown, 20)
    let now = try Policy.date("2026-10-08T12:00:00Z")
    flexible.quick = Quick(minutes: 31, cooldown: 10)
    let s = FocusSession(id: "q", profileId: "p", startsAt: "2026-10-08T12:00:00Z",
      endsAt: "2026-10-08T13:00:00Z", timeZone: "UTC", deviceIds: ["mac"],
      idempotencyKey: "q", createdAt: "2026-10-08T12:00:00Z", locked: true, rules: [flexible])
    XCTAssertThrowsError(try Policy.install(Snapshot(version: 1, serverTime: s.createdAt,
      deviceId: "mac", sessions: [s], policyVersion: 3), old: nil, deviceId: "mac", now: now))
  }
  func testAuthorizedExceptionResumesOfflineAndRejectsRevisionRollback() throws {
    let now = try Policy.date("2026-10-02T12:00:00Z")
    var s = FocusSession(
      id: "revision", profileId: "test", startsAt: "2026-10-02T12:00:00Z",
      endsAt: "2026-10-07T12:00:00Z", timeZone: "Europe/Berlin", deviceIds: ["mac"],
      idempotencyKey: "revision", createdAt: "2026-10-02T12:00:00Z", locked: true,
      rules: [Rule(kind: "web_domain", domain: "example.com", includeSubdomains: true)])
    s.revision = 1
    let original = Snapshot(
      version: 1, serverTime: s.createdAt, deviceId: "mac", sessions: [s], policyVersion: 2)
    s.revision = 2
    s.pauses = [
      FocusPause(
        id: "pause", startsAt: "2026-10-02T12:00:00Z", endsAt: "2026-10-02T12:10:00Z",
        reason: "Urgent task", source: "assistant")
    ]
    let received = Snapshot(
      version: 2, serverTime: s.createdAt, deviceId: "mac", sessions: [s], policyVersion: 2)
    let installed = try Policy.install(received, old: original, deviceId: "mac", now: now)
    XCTAssertTrue(Policy.rules(installed, now: now).isEmpty)
    XCTAssertEqual(Policy.rules(installed, now: now.addingTimeInterval(600)).count, 1)
    var rollback = original
    rollback.version = 3
    XCTAssertThrowsError(try Policy.install(rollback, old: installed, deviceId: "mac", now: now))
    s.status = "ended"
    s.revision = 3
    let ended = Snapshot(
      version: 3, serverTime: s.createdAt, deviceId: "mac", sessions: [s], policyVersion: 2)
    XCTAssertTrue(
      Policy.rules(
        try Policy.install(ended, old: installed, deviceId: "mac", now: now),
        now: now.addingTimeInterval(600)
      ).isEmpty)
  }
  func testFilterPlanKeepsWholeSitesAndTheirExceptions() throws {
    let now = try Policy.date("2026-10-02T12:00:00Z")
    let tiktok = Rule(kind: "web_domain", domain: "tiktok.com", includeSubdomains: true)
    var s = FocusSession(
      id: "web", profileId: "social", startsAt: "2026-10-02T12:00:00Z",
      endsAt: "2026-10-02T13:00:00Z", timeZone: "Europe/Berlin", deviceIds: ["mac"],
      idempotencyKey: "web", createdAt: "2026-10-02T12:00:00Z", locked: true,
      rules: [
        tiktok,
        Rule(kind: "web_path", domain: "instagram.com", pathPrefix: "/reels", includeSubdomains: true),
        Rule(kind: "mac_app", bundleId: "com.example.game"),
      ])
    s.pauses = [
      FocusPause(
        id: "p", startsAt: "2026-10-02T12:10:00Z", endsAt: "2026-10-02T12:20:00Z",
        reason: "Group chat", source: "assistant", rules: [tiktok])
    ]
    var ended = s
    ended.id = "ended"
    ended.status = "ended"
    let plan = Policy.filterPlan(
      Snapshot(version: 4, serverTime: s.createdAt, deviceId: "mac", sessions: [s, ended]))
    XCTAssertEqual(plan.sessions.count, 1, "Ended sessions do not filter")
    XCTAssertEqual(plan.sessions[0].domains.map(\.domain), ["tiktok.com"], "Sections stay with Chrome")
    XCTAssertTrue(plan.blocks(host: "www.tiktok.com", at: now))
    XCTAssertFalse(plan.blocks(host: "tiktok.com", at: now.addingTimeInterval(900)))
    XCTAssertFalse(plan.blocks(host: "instagram.com", at: now))
  }
  func testRollingLimitCrossesMidnightAndMergesOverlaps() {
    let h = Policy.hour
    XCTAssertEqual(
      Policy.maxWithinDay([(22 * h, 26 * h), (26 * h, 30 * h), (23 * h, 24 * h)]), 8 * h)
    XCTAssertEqual(Policy.maxWithinDay([(0, 4 * h), (4 * h, 8 * h), (8 * h, 9 * h)]), 9 * h)
  }
  func testExpiryAndImmutableSnapshot() throws {
    let now = try Policy.date("2026-10-02T12:00:00Z")
    let session = FocusSession(
      id: "one", profileId: "social", startsAt: "2026-10-02T12:00:00Z",
      endsAt: "2026-10-02T13:00:00Z", timeZone: "Europe/Berlin", deviceIds: ["mac"],
      idempotencyKey: "one", createdAt: "2026-10-02T12:00:00Z", locked: true,
      rules: [Rule(kind: "web_domain", domain: "tiktok.com", includeSubdomains: true)])
    let state = Snapshot(
      version: 1, serverTime: session.createdAt, deviceId: "mac", sessions: [session])
    XCTAssertEqual(Policy.rules(state, now: now).count, 1)
    XCTAssertEqual(Policy.rules(state, now: now.addingTimeInterval(3600)).count, 0)
    var edit = state
    edit.version = 2
    edit.sessions[0].endsAt = "2026-10-02T14:00:00Z"
    XCTAssertThrowsError(try Policy.install(edit, old: state, deviceId: "mac", now: now))
    let deleted = Snapshot(version: 2, serverTime: session.createdAt, deviceId: "mac", sessions: [])
    XCTAssertEqual(
      try Policy.install(deleted, old: state, deviceId: "mac", now: now).sessions.count, 1)
    XCTAssertThrowsError(try Policy.install(state, old: nil, deviceId: "foreign", now: now))
    var recovery = state
    recovery.sessions[0].rules = [
      Rule(kind: "web_domain", domain: "github.com", includeSubdomains: true)
    ]
    XCTAssertThrowsError(try Policy.install(recovery, old: nil, deviceId: "mac", now: now))
    recovery.sessions[0].rules = [
      Rule(kind: "web_domain", domain: "example.com", includeSubdomains: true)
    ]
    XCTAssertThrowsError(
      try Policy.install(
        recovery, old: nil, deviceId: "mac", now: now, controlDomain: "bud.example.com"))
  }
}

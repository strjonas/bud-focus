import XCTest
@testable import Bud

final class NativeMessageTests: XCTestCase {
  func testSmallPolicyKeepsItsState() throws {
    let snapshot = Snapshot(version: 9, serverTime: "2026-10-08T12:00:00Z", deviceId: "fixture", sessions: [], policyVersion: 3)
    let data = try NativeMessage.state(snapshot, status: "Synced", server: "https://bud-test.example")
    let message = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertEqual((message["state"] as? [String: Any])?["version"] as? Int, 9)
    XCTAssertEqual(message["status"] as? String, "Synced")
  }

  func testOversizedPolicyReportsFailureWithoutReplacingCachedRules() throws {
    // A schema-valid, accepted large policy can exceed Chrome's wire limit.
    let rules = (0..<50).map { Rule(kind: "web_domain", domain: "distraction\($0).example", includeSubdomains: true) }
    let sessions = (0..<1000).map { index in
      FocusSession(id: "fixture-\(index)", profileId: "fixture", startsAt: "2026-10-09T12:00:00Z", endsAt: "2026-10-09T13:00:00Z", timeZone: "UTC", deviceIds: ["fixture"], idempotencyKey: "fixture-\(index)", createdAt: "2026-10-08T12:00:00Z", locked: true, rules: rules)
    }
    let snapshot = Snapshot(version: 10, serverTime: "2026-10-08T12:00:00Z", deviceId: "fixture", sessions: sessions, policyVersion: 3)
    XCTAssertGreaterThan(try JSONEncoder().encode(snapshot).count, NativeMessage.maxBytes)
    let data = try NativeMessage.state(snapshot, status: "Synced", server: "https://bud-test.example")
    XCTAssertLessThanOrEqual(data.count, NativeMessage.maxBytes)
    let message = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertTrue(message["state"] is NSNull)
    XCTAssertTrue((message["status"] as? String)?.contains("could not install") == true)
    XCTAssertEqual(message["server"] as? String, "https://bud-test.example")
  }
}

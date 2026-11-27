import XCTest

final class TargetsTests: XCTestCase {
  func testRulesMapToScreenTimeTargets() {
    XCTAssertEqual(
      Targets.map(Fixture.web("tiktok.com"), aliases: []),
      .enforced([.domain("tiktok.com"), .app("com.zhiliaoapp.musically")]))
    XCTAssertEqual(Targets.map(Fixture.web("example.org"), aliases: []), .enforced([.domain("example.org")]))
    // Only whole-site rules carry the app; a subdomain does not.
    XCTAssertEqual(Targets.map(Fixture.web("music.youtube.com"), aliases: []), .enforced([.domain("music.youtube.com")]))
    XCTAssertEqual(Targets.map(Fixture.app("com.reddit.Reddit"), aliases: []), .enforced([.app("com.reddit.Reddit")]))
    XCTAssertEqual(
      Targets.map(Fixture.selection("distractions"), aliases: ["distractions"]), .enforced([.selection("distractions")]))
  }

  func testWhatIOSCannotEnforceIsReportedNotWidened() {
    let reels = Rule(kind: "web_path", domain: "instagram.com", pathPrefix: "/reels", includeSubdomains: true)
    guard case .unsupported(let path) = Targets.map(reels, aliases: []) else { return XCTFail() }
    XCTAssertTrue(path.hasPrefix("instagram.com/reels"))
    let feature = Rule(kind: "android_feature", packageId: "com.instagram.android", feature: "instagram_reels")
    guard case .unsupported(let reason) = Targets.map(feature, aliases: []) else { return XCTFail() }
    XCTAssertTrue(reason.hasPrefix("instagram-reels"))
    guard case .unsupported = Targets.map(Fixture.selection("work"), aliases: ["distractions"]) else { return XCTFail() }
    XCTAssertEqual(Targets.map(Rule(kind: "android_app", packageId: "com.zhiliaoapp.musically"), aliases: []), .otherPlatform)
    XCTAssertEqual(Targets.map(Rule(kind: "mac_app", bundleId: "com.apple.Safari"), aliases: []), .otherPlatform)
  }

  func testProposedTargetStrings() {
    XCTAssertEqual(Targets.parse("ios:com.burbn.instagram"), Rule(kind: "ios_app", bundleId: "com.burbn.instagram"))
    XCTAssertEqual(Targets.parse("ios-selection:distractions"), Rule(kind: "ios_selection", alias: "distractions"))
    XCTAssertNil(Targets.parse("ios-selection:Bad Alias"))
    XCTAssertNil(Targets.parse("ios:notabundle"))
    XCTAssertNil(Targets.parse("tiktok.com"))
    XCTAssertEqual(Targets.format(Rule(kind: "ios_app", bundleId: "com.reddit.Reddit")), "ios:com.reddit.Reddit")
    XCTAssertEqual(IOSTarget.selection("distractions").key, "ios-selection:distractions")
    XCTAssertEqual(Targets.alias(for: "Distractions on iPhone"), "distractions-on-iphone")
    XCTAssertEqual(Targets.alias(for: "Spiele & Ärger"), "spiele-arger")
    XCTAssertEqual(Targets.alias(for: "!!!"), "selection")
    XCTAssertTrue(Policy.validAlias(Targets.alias(for: String(repeating: "long name ", count: 10))))
  }

  func testPairingAcceptsOnlyHTTPSOrigins() {
    XCTAssertEqual(Pairing.origin("bud.example.workers.dev"), "https://bud.example.workers.dev")
    XCTAssertEqual(Pairing.origin(" https://bud.example.workers.dev/ "), "https://bud.example.workers.dev")
    XCTAssertNil(Pairing.origin("http://bud.example.workers.dev"))
    XCTAssertNil(Pairing.origin("https://bud.example.workers.dev/path"))
    XCTAssertNil(Pairing.origin("https://user@bud.example.workers.dev"))
    XCTAssertNil(Pairing.origin("http://localhost:8787"))
    XCTAssertEqual(Pairing.origin("http://localhost:8787", allowLocalHTTP: true), "http://localhost:8787")
    XCTAssertNil(Pairing.origin("http://evil.example", allowLocalHTTP: true))

    let link = URL(string: "bud://pair?server=https%3A%2F%2Fbud.example.workers.dev&code=ABCD-EFGH-JK")!
    XCTAssertEqual(
      Pairing.invitation(from: link), Pairing.Invitation(server: "https://bud.example.workers.dev", code: "ABCD-EFGH-JK"))
    XCTAssertNil(Pairing.invitation(from: URL(string: "bud://pair?server=http%3A%2F%2Fevil.example&code=ABCDEFGHJK")!))
    XCTAssertNil(Pairing.invitation(from: URL(string: "bud://other?server=https%3A%2F%2Fa.example&code=ABCDEFGHJK")!))
    XCTAssertEqual(Pairing.normalize(code: "abcd-efgh jk"), "ABCDEFGHJK")
  }
}

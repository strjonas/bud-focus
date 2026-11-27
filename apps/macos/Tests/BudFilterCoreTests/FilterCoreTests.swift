import XCTest

@testable import BudFilterCore

final class FilterCoreTests: XCTestCase {
  let t0 = Date(timeIntervalSince1970: 1_800_000_000)
  let tiktok = FilterDomain(domain: "tiktok.com", includeSubdomains: true)
  let exact = FilterDomain(domain: "example.com", includeSubdomains: false)

  func plan(pauses: [FilterPause] = []) -> FilterPlan {
    FilterPlan(
      version: 3,
      sessions: [
        FilterSession(
          start: t0, end: t0.addingTimeInterval(3600), domains: [tiktok, exact], pauses: pauses)
      ])
  }

  func testMatchesDomainsAndSubdomainsOnlyDuringTheSession() {
    let p = plan()
    XCTAssertTrue(p.blocks(host: "www.TikTok.com.", at: t0.addingTimeInterval(10)))
    XCTAssertTrue(p.blocks(host: "example.com", at: t0))
    XCTAssertFalse(p.blocks(host: "sub.example.com", at: t0))
    XCTAssertFalse(p.blocks(host: "nottiktok.com", at: t0))
    XCTAssertFalse(p.blocks(host: "tiktok.com.evil.test", at: t0))
    XCTAssertFalse(p.blocks(host: "tiktok.com", at: t0.addingTimeInterval(-1)))
    XCTAssertFalse(p.blocks(host: "tiktok.com", at: t0.addingTimeInterval(3600)), "ends exactly")
  }

  func testTargetedAndFullExceptionsExpireLocally() {
    let p = plan(pauses: [
      FilterPause(start: t0.addingTimeInterval(60), end: t0.addingTimeInterval(660), domains: [tiktok]),
      FilterPause(start: t0.addingTimeInterval(1000), end: t0.addingTimeInterval(1300), domains: nil),
    ])
    XCTAssertFalse(p.blocks(host: "tiktok.com", at: t0.addingTimeInterval(100)))
    XCTAssertTrue(p.blocks(host: "example.com", at: t0.addingTimeInterval(100)))
    XCTAssertTrue(p.blocks(host: "tiktok.com", at: t0.addingTimeInterval(660)), "exception ended")
    XCTAssertFalse(p.blocks(host: "example.com", at: t0.addingTimeInterval(1100)))
  }

  func testPlanSurvivesEncoding() throws {
    let p = plan()
    XCTAssertEqual(FilterPlan.decode(try p.encoded()), p)
    XCTAssertNil(FilterPlan.decode(Data("nonsense".utf8)))
  }

  /// A minimal TLS 1.3 ClientHello naming `host`, with one extension before SNI.
  func clientHello(_ host: String) -> Data {
    let name = [UInt8](host.utf8)
    var sni: [UInt8] = [0x00, 0x00]
    let entry: [UInt8] = [0x00] + [UInt8(name.count >> 8), UInt8(name.count & 0xff)] + name
    let list: [UInt8] = [UInt8(entry.count >> 8), UInt8(entry.count & 0xff)] + entry
    sni += [UInt8(list.count >> 8), UInt8(list.count & 0xff)] + list
    let other: [UInt8] = [0x00, 0x2b, 0x00, 0x03, 0x02, 0x03, 0x04]
    let extensions = other + sni
    var body: [UInt8] = [0x03, 0x03] + [UInt8](repeating: 7, count: 32)
    body += [0x00]  // session id
    body += [0x00, 0x02, 0x13, 0x01]  // one cipher suite
    body += [0x01, 0x00]  // null compression
    body += [UInt8(extensions.count >> 8), UInt8(extensions.count & 0xff)] + extensions
    let handshake: [UInt8] =
      [0x01, 0x00, UInt8(body.count >> 8), UInt8(body.count & 0xff)] + body
    return Data([0x16, 0x03, 0x01, UInt8(handshake.count >> 8), UInt8(handshake.count & 0xff)] + handshake)
  }

  func testReadsServerNameFromClientHello() {
    XCTAssertEqual(ServerName.fromClientHello(clientHello("www.TikTok.com")), "www.tiktok.com")
  }

  func testRejectsTruncatedOrNonTLSData() {
    let full = clientHello("tiktok.com")
    XCTAssertNil(ServerName.fromClientHello(full.prefix(30)))
    XCTAssertNil(ServerName.fromClientHello(Data("GET / HTTP/1.1\r\n".utf8)))
    XCTAssertNil(ServerName.fromClientHello(Data()))
    XCTAssertNil(ServerName.fromClientHello(clientHello("bad name/../x")))
  }
}

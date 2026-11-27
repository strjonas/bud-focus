import Foundation
import XCTest
@testable import Bud

private final class DeferredRequest: URLProtocol {
    static var handle: ((DeferredRequest) -> Void)?
    override class func canInit(with request: URLRequest) -> Bool {true}
    override class func canonicalRequest(for request: URLRequest) -> URLRequest {request}
    override func startLoading() {Self.handle?(self)}
    override func stopLoading() {}
    func respond(_ body: Data,status: Int = 200) {
        client?.urlProtocol(self,didReceive:HTTPURLResponse(url:request.url!,statusCode:status,httpVersion:nil,headerFields:["Content-Type":"application/json"])!,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:body)
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class EngineTests: XCTestCase {
    func testUpdateDuringFetchIsInstalledWithoutWaitingForPeriodicPoll() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("bud-sync-test-"+UUID().uuidString)
        let config = URLSessionConfiguration.ephemeral;config.protocolClasses = [DeferredRequest.self]
        let network = URLSession(configuration:config)
        defer {network.invalidateAndCancel();DeferredRequest.handle = nil;try? FileManager.default.removeItem(at:folder)}
        let engine = try Engine(credential:Credential(server:"https://bud-test.example",deviceId:"mac-test",token:"test-only"),cacheDirectory:folder,network:network)
        let firstStarted = expectation(description:"First fetch is held in flight")
        let initialFinished = expectation(description:"Initial sync completes")
        let updatesFinished = expectation(description:"Both queued sync callers observe the newer version");updatesFinished.expectedFulfillmentCount = 2
        let receipts = expectation(description:"Both installed versions are acknowledged");receipts.expectedFulfillmentCount = 2
        let lock = NSLock();var count = 0;var first: DeferredRequest?
        DeferredRequest.handle = {request in
            if request.request.url?.path == "/device/ack" {
                request.respond(Data("{}".utf8));receipts.fulfill();return
            }
            lock.lock();count += 1;let version = count
            if version == 1 {first = request;lock.unlock();firstStarted.fulfill();return}
            lock.unlock()
            let state = Snapshot(version:version,serverTime:"2026-10-03T10:00:00Z",deviceId:"mac-test",sessions:[])
            request.respond(try! JSONEncoder().encode(state))
        }
        engine.sync {error in XCTAssertNil(error);initialFinished.fulfill()}
        wait(for:[firstStarted],timeout:5)
        for _ in 0..<2 {
            engine.sync {error in
                XCTAssertNil(error);XCTAssertEqual(engine.current()?.version,2);updatesFinished.fulfill()
            }
        }
        lock.lock();let held = first;lock.unlock()
        let old = Snapshot(version:1,serverTime:"2026-10-03T10:00:00Z",deviceId:"mac-test",sessions:[])
        try XCTUnwrap(held).respond(JSONEncoder().encode(old))
        wait(for:[initialFinished,updatesFinished,receipts],timeout:5)
        lock.lock();let actualCount = count;lock.unlock()
        XCTAssertEqual(actualCount,2,"Concurrent notifications should produce one follow-up fetch")
        let cached = try JSONDecoder().decode(Snapshot.self,from:Data(contentsOf:folder.appendingPathComponent("schedules.json")))
        XCTAssertEqual(cached.version,2)
    }
    func testOnlyTheGUIReportsFilterStateAndExplicitlyReportsDisabled() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("bud-filter-receipt-"+UUID().uuidString)
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [DeferredRequest.self]
        let network = URLSession(configuration: config)
        defer { network.invalidateAndCancel(); DeferredRequest.handle = nil; try? FileManager.default.removeItem(at: folder) }
        let engine = try Engine(credential: Credential(server: "https://bud-test.example", deviceId: "mac-test", token: "test-only"), cacheDirectory: folder, network: network)
        for (i, expected) in [true, false, nil].enumerated() {
            let synced = expectation(description: "State installed"), received = expectation(description: "Accurate filter receipt")
            engine.systemWebFilter = expected
            DeferredRequest.handle = { request in
                if request.request.url?.path == "/device/ack" {
                    var data = request.request.httpBody ?? Data()
                    if data.isEmpty, let stream = request.request.httpBodyStream {
                        stream.open(); defer { stream.close() }
                        var buffer = [UInt8](repeating: 0, count: 1024)
                        while stream.hasBytesAvailable {
                            let count = stream.read(&buffer, maxLength: buffer.count)
                            if count <= 0 { break }; data.append(contentsOf: buffer.prefix(count))
                        }
                    }
                    let body = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
                    XCTAssertEqual(body["systemWebFilter"] as? Bool, expected, "Native host omits this GUI-owned flag; GUI reports both true and false")
                    request.respond(Data("{}".utf8)); received.fulfill()
                } else {
                    request.respond(try! JSONEncoder().encode(Snapshot(version: i+1, serverTime: "2026-10-08T16:00:00Z", deviceId: "mac-test", sessions: [])))
                }
            }
            engine.sync { error in XCTAssertNil(error); synced.fulfill() }
            wait(for: [synced, received], timeout: 5)
        }
    }

}

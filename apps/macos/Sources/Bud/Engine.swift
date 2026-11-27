import Darwin
import Foundation
import LocalAuthentication
import Security

struct Credential: Codable {
  var server: String
  var deviceId: String
  var token: String
}
final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}
enum Vault {
  static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "dev.bud.device",
    kSecAttrAccount as String: "default",
  ]
  static func load() throws -> Credential? {
    var q = query
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    if CommandLine.arguments.contains(where: {
      ["--native-host", "--status", "--sync", "--pair-stdin"].contains($0)
    }) {
      let context = LAContext()
      context.interactionNotAllowed = true
      q[kSecUseAuthenticationContext as String] = context
    }
    var result: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    if status == errSecInteractionNotAllowed {
      throw Failure(
        "Keychain authorization is needed. Open Bud and allow this build to use its stored device credential."
      )
    }
    guard status == errSecSuccess, let data = result as? Data else {
      throw Failure("Keychain access failed: \(status)")
    }
    return try JSONDecoder().decode(Credential.self, from: data)
  }
  static func save(_ credential: Credential) throws {
    let data = try JSONEncoder().encode(credential)
    var q = query
    q[kSecValueData as String] = data
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let result = SecItemAdd(q as CFDictionary, nil)
    if result == errSecDuplicateItem {
      guard
        SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
          == errSecSuccess
      else { throw Failure("Could not update Keychain credential") }
    } else if result != errSecSuccess {
      throw Failure("Could not save Keychain credential: \(result)")
    }
  }
}
final class Engine {
  private let network: URLSession
  private let lock = NSRecursiveLock()
  private var credential: Credential?
  private(set) var snapshot: Snapshot?
  private(set) var status = "Not paired"
  var onUpdate: (() -> Void)?
  private var socket: URLSessionWebSocketTask?
  private var reconnect: DispatchWorkItem?
  private var timer: DispatchSourceTimer?
  private var syncing = false
  private var syncAgain = false
  private var waitingSyncs: [(Error?) -> Void] = []
  private var chromeConnected = false
  private var chromeAppliedVersion = 0
  private var chromePolicyVersion = 1
  private var catalogSharing = false
  /// Set by the app when its system-wide website filter is running.
  var systemWebFilter: Bool? = nil
  private var catalogSignature = ""
  private let cache: URL
  convenience init() throws {
    let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Bud", isDirectory: true)
    try self.init(
      credential: Vault.load(), cacheDirectory: folder,
      network: URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil))
    catalogSharing = UserDefaults.standard.bool(forKey: "bud.catalogSharing")
  }
  // Tests intercept this session's requests without accessing the owner's Keychain.
  init(credential: Credential?, cacheDirectory folder: URL, network: URLSession) throws {
    self.credential = credential
    self.network = network
    if credential != nil { status = "Paired; waiting for first schedule sync" }
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    cache = folder.appendingPathComponent("schedules.json")
    if let data = try? Data(contentsOf: cache), let c = credential {
      do {
        let stored = try JSONDecoder().decode(Snapshot.self, from: data)
        snapshot = try Policy.install(
          stored, old: nil, deviceId: c.deviceId, now: Date(),
          controlDomain: URL(string: c.server)?.host)
        status = "Cached schedule installed"
      } catch { status = "Saved schedule could not be restored; a sync is required" }
    }
  }
  var server: String? {
    lock.lock()
    defer { lock.unlock() }
    return credential?.server
  }
  func current() -> Snapshot? {
    lock.lock()
    defer { lock.unlock() }
    return snapshot
  }
  func start(chrome: Bool = false) {
    chromeConnected = chrome
    sync()
    connect()
    let periodic = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
    // Recover promptly if a live WebSocket silently stops delivering updates.
    periodic.schedule(deadline: .now() + 30, repeating: 30)
    periodic.setEventHandler { [weak self] in self?.sync() }
    periodic.resume()
    timer = periodic
  }
  func pair(server typed: String, code: String, name: String, completion: @escaping (Error?) -> Void) {
    // The dashboard shows just the host for typing; only HTTPS is accepted.
    let trimmed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    let server = trimmed.contains("://") ? trimmed : "https://" + trimmed
    guard let url = URL(string: server), url.scheme == "https", url.host != nil, url.user == nil,
      url.query == nil, url.fragment == nil, url.path == "" || url.path == "/"
    else {
      completion(Failure("Use an HTTPS server origin"))
      return
    }
    let origin = server.hasSuffix("/") ? String(server.dropLast()) : server
    request(
      origin: origin, path: "/device/pair", body: ["code": code, "name": name, "platform": "macos"]
    ) { [weak self] result in
      do {
        let data = try result.get()
        let object = try JSONSerialization.jsonObject(with: data) as? [String: String]
        guard let id = object?["deviceId"], let token = object?["token"] else {
          throw Failure("Invalid pairing response")
        }
        let value = Credential(server: origin, deviceId: id, token: token)
        try Vault.save(value)
        self?.lock.lock()
        self?.credential = value
        self?.snapshot = nil
        self?.chromeAppliedVersion = 0
        self?.status = "Paired; waiting for first schedule sync"
        self?.lock.unlock()
        guard let self = self else { throw Failure("Pairing was interrupted") }
        self.sync { error in
          self.connect()
          completion(error)
        }
      } catch { completion(error) }
    }
  }
  private func request(
    origin: String, path: String, token: String? = nil, body: [String: Any]? = nil,
    completion: @escaping (Result<Data, Error>) -> Void
  ) {
    var req = URLRequest(url: URL(string: origin + path)!)
    req.timeoutInterval = 15
    if let token = token { req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    if let body = body {
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    }
    network.dataTask(with: req) { data, response, error in
      if let error = error {
        completion(.failure(error))
        return
      }
      guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
        let data = data
      else {
        completion(.failure(Failure("Server refused request")))
        return
      }
      completion(.success(data))
    }.resume()
  }
  func sync(completion: ((Error?) -> Void)? = nil) {
    lock.lock()
    guard let c = credential else {
      lock.unlock()
      completion?(Failure("Pair this Mac first"))
      return
    }
    if syncing {
      // An event can arrive after the server took the in-flight snapshot.
      // Coalesce events into one further fetch instead of discarding them.
      syncAgain = true
      if let completion = completion { waitingSyncs.append(completion) }
      lock.unlock()
      return
    }
    syncing = true
    lock.unlock()
    request(origin: c.server, path: "/device/state", token: c.token) { [weak self] result in
      guard let self = self else { return }
      var failure: Error?
      self.lock.lock()
      defer {
        self.syncing = false
        let again = self.syncAgain
        let waiting = self.waitingSyncs
        self.syncAgain = false
        self.waitingSyncs = []
        self.lock.unlock()
        self.onUpdate?()
        completion?(failure)
        if again { self.sync { error in waiting.forEach { $0(error) } } }
      }
      guard self.credential?.deviceId == c.deviceId, self.credential?.server == c.server else {
        failure = Failure("Pairing changed while this sync was running")
        return
      }
      do {
        let data = try result.get()
        let incoming = try JSONDecoder().decode(Snapshot.self, from: data)
        let descriptor = Darwin.open(
          self.cache.appendingPathExtension("lock").path, O_CREAT | O_RDWR, 0o600)
        guard descriptor >= 0, flock(descriptor, LOCK_EX) == 0 else {
          throw Failure("Could not lock schedule cache")
        }
        defer {
          flock(descriptor, LOCK_UN)
          Darwin.close(descriptor)
        }
        let decoded = (try? Data(contentsOf: self.cache)).flatMap {
          try? JSONDecoder().decode(Snapshot.self, from: $0)
        }
        let disk = decoded?.deviceId == c.deviceId ? decoded : nil
        let memory = self.snapshot?.deviceId == c.deviceId ? self.snapshot : nil
        let previous = (disk?.version ?? 0) > (memory?.version ?? 0) ? disk : memory
        let installed = try Policy.install(
          incoming, old: previous, deviceId: c.deviceId, now: Date(),
          controlDomain: URL(string: c.server)?.host)
        try JSONEncoder().encode(installed).write(to: self.cache, options: .atomic)
        try FileManager.default.setAttributes(
          [.posixPermissions: 0o600], ofItemAtPath: self.cache.path)
        self.snapshot = installed
        self.status =
          "Synced · "
          + DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .short)
        var receipt: [String: Any] = ["version": installed.version, "policyVersion": 3]
        if let enabled = self.systemWebFilter { receipt["systemWebFilter"] = enabled }
        if self.chromeConnected {
          receipt["chromeConnected"] = true
          receipt["chromeAppliedVersion"] = self.chromeAppliedVersion
          receipt["chromePolicyVersion"] = self.chromePolicyVersion
        }
        self.request(origin: c.server, path: "/device/ack", token: c.token, body: receipt) { _ in }
        if self.catalogSharing { self.publishCatalog() }
      } catch {
        failure = error
        self.status = "Sync failed; cached sessions still apply: " + error.localizedDescription
      }
    }
  }
  var sharesCatalog: Bool {
    lock.lock()
    defer { lock.unlock() }
    return catalogSharing
  }
  func setCatalogSharing(_ enabled: Bool) {
    lock.lock()
    catalogSharing = enabled
    catalogSignature = ""
    lock.unlock()
    UserDefaults.standard.set(enabled, forKey: "bud.catalogSharing")
    publishCatalog()
  }
  private func publishCatalog() {
    guard let c = credential else { return }
    var apps: [String: String] = [:]
    if catalogSharing {
      let directories = [
        URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"),
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
        URL(fileURLWithPath: "/Applications/Utilities"),
        URL(fileURLWithPath: "/System/Applications/Utilities"),
      ]
      for directory in directories {
        for url
          in (try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: nil)) ?? [] where url.pathExtension == "app"
        {
          guard let bundle = Bundle(url: url), let id = bundle.bundleIdentifier,
            id.range(of: "^[a-zA-Z0-9_.-]+$", options: .regularExpression) != nil
          else { continue }
          let name =
            (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
            ?? (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String)
            ?? url.deletingPathExtension().lastPathComponent
          apps[id] = String(
            name.replacingOccurrences(
              of: "[\\x00-\\x1f\\x7f]", with: " ", options: .regularExpression
            ).prefix(80))
        }
      }
    }
    let list = apps.sorted { $0.key < $1.key }.prefix(400).map { ["id": $0.key, "name": $0.value] }
    guard let encoded = try? JSONSerialization.data(withJSONObject: list, options: .sortedKeys),
      let signature = String(data: encoded, encoding: .utf8), signature != catalogSignature
    else { return }
    request(origin: c.server, path: "/device/catalog", token: c.token, body: ["apps": list]) {
      [weak self] result in
      if case .success = result {
        self?.lock.lock()
        self?.catalogSignature = signature
        self?.lock.unlock()
      }
    }
  }
  func chromeApplied(_ version: Int, policyVersion: Int = 1) {
    lock.lock()
    defer { lock.unlock() }
    guard let c = credential, let state = snapshot, version == state.version else { return }
    chromeAppliedVersion = version
    chromePolicyVersion = policyVersion == 2 ? 2 : 1
    request(
      origin: c.server, path: "/device/ack", token: c.token,
      body: [
        "version": version, "policyVersion": 3, "chromeConnected": true,
        "chromeAppliedVersion": version, "chromePolicyVersion": chromePolicyVersion,
      ]
    ) { _ in }
  }
  private func connect() {
    lock.lock()
    defer { lock.unlock() }
    guard let c = credential else { return }
    socket?.cancel(with: .goingAway, reason: nil)
    reconnect?.cancel()
    var url = URLComponents(string: c.server + "/device/events")!
    url.scheme = "wss"
    var request = URLRequest(url: url.url!)
    request.setValue("Bearer " + c.token, forHTTPHeaderField: "Authorization")
    let task = network.webSocketTask(with: request)
    socket = task
    task.resume()
    receive(task)
  }
  private func receive(_ task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self = self else { return }
      switch result {
      case .success:
        self.sync()
        self.receive(task)
      case .failure:
        self.lock.lock()
        guard self.socket === task else {
          self.lock.unlock()
          return
        }
        let work = DispatchWorkItem { [weak self] in
          self?.connect()
          self?.sync()
        }
        self.reconnect = work
        self.lock.unlock()
        DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: work)
      }
    }
  }
}

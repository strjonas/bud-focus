import BackgroundTasks
import Combine
import FamilyControls
import Foundation
import ManagedSettings
import Security
import UIKit

struct Credential: Codable, Equatable {
  var server: String
  var deviceId: String
  var token: String
}

/// The device token lives in the Keychain, readable after first unlock and never synced.
enum Vault {
  static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "dev.bud.device",
    kSecAttrAccount as String: "default",
  ]
  static func load() -> Credential? {
    var q = query
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess, let data = result as? Data else {
      return nil
    }
    return try? JSONDecoder().decode(Credential.self, from: data)
  }
  static func save(_ credential: Credential) throws {
    let data = try JSONEncoder().encode(credential)
    var q = query
    q[kSecValueData as String] = data
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(q as CFDictionary, nil)
    if status == errSecDuplicateItem {
      guard SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecSuccess
      else { throw Failure("Could not update the Keychain credential") }
    } else if status != errSecSuccess {
      throw Failure("Could not save the Keychain credential (\(status))")
    }
  }
  static func delete() { SecItemDelete(query as CFDictionary) }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

struct HTTPFailure: LocalizedError {
  var status: Int
  var code: String?
  var message: String?
  var errorDescription: String? { message ?? "The server refused the request (\(status))." }
}

@MainActor
final class Engine: ObservableObject {
  static let refreshTask = "dev.bud.app.ios.refresh"
  /// Local HTTP is accepted only by debug builds in the Simulator, for tests against a local server.
  #if DEBUG && targetEnvironment(simulator)
    static let allowLocalHTTP = true
  #else
    static let allowLocalHTTP = false
  #endif

  @Published private(set) var credential: Credential?
  @Published private(set) var snapshot: Snapshot?
  @Published private(set) var plan = Runtime.plan()
  @Published private(set) var applied = SharedStore.read(SharedStore.applied, as: AppliedState.self)
  @Published private(set) var events: [SharedStore.Event] = []
  @Published private(set) var selections = Selections.all()
  @Published private(set) var authorization = AuthorizationCenter.shared.authorizationStatus
  @Published private(set) var lastSync: Date?
  @Published private(set) var syncing = false
  @Published var status = "Not paired"
  /// A `bud://pair` link waiting for the user's confirmation.
  @Published var invitation: Pairing.Invitation?

  private let network = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
  private var watchers: Set<AnyCancellable> = []
  private var refreshFailureLogged = false
  /// Extended receipts until the server refuses them; then basic ones, retrying
  /// the extended form daily so an updated server receives it without re-pairing.
  private var receiptMode: String {
    get {
      let since = UserDefaults.standard.double(forKey: "bud.basicReceiptSince")
      return since > 0 && Date().timeIntervalSince1970 - since < 86400 ? "basic" : "extended"
    }
    set {
      UserDefaults.standard.set(newValue == "basic" ? Date().timeIntervalSince1970 : 0, forKey: "bud.basicReceiptSince")
    }
  }

  init() {
    credential = Vault.load()
    if let c = credential {
      let cached = SharedStore.read(SharedStore.snapshot, as: Snapshot.self)
      snapshot = cached?.deviceId == c.deviceId ? cached : nil
      status = snapshot == nil ? "Paired; waiting for the first sync" : "Installed plan from the last sync"
    }
    AuthorizationCenter.shared.$authorizationStatus.receive(on: RunLoop.main).sink { [weak self] value in
      guard let self, value != self.authorization else { return }
      self.authorization = value
      SharedStore.log("app", "Screen Time authorization: \(value)")
      self.installPlan(reason: "authorization changed")
    }.store(in: &watchers)
    reload()
  }

  var host: String? { credential.flatMap { URL(string: $0.server)?.host } }
  var authorized: Bool { screenTimeCode.hasPrefix("approved") }
  /// Stable receipt values, independent of the status's display text.
  var screenTimeCode: String {
    if #available(iOS 26.4, *), authorization == .approvedWithDataAccess { return "approvedWithDataAccess" }
    switch authorization {
    case .approved: return "approved"
    case .denied: return "denied"
    case .notDetermined: return "notDetermined"
    @unknown default: return "unknown"
    }
  }

  /// Re-reads what the extensions may have changed meanwhile.
  func reload() {
    plan = Runtime.plan()
    applied = SharedStore.read(SharedStore.applied, as: AppliedState.self)
    events = (SharedStore.read(SharedStore.events, as: [SharedStore.Event].self) ?? []).reversed()
    selections = Selections.all()
    authorization = AuthorizationCenter.shared.authorizationStatus
  }

  // MARK: Pairing

  func pair(server typed: String, code: String, name: String) async throws {
    guard credential == nil else { throw Failure("This iPhone is already paired with \(host ?? "a server").") }
    guard let origin = Pairing.origin(typed, allowLocalHTTP: Self.allowLocalHTTP) else {
      throw Failure("Use the HTTPS address of your Bud server, such as bud.example.workers.dev.")
    }
    let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let body: [String: Any] = [
      "code": code.trimmingCharacters(in: .whitespacesAndNewlines),
      "name": String((trimmedName.isEmpty ? "iPhone" : trimmedName).prefix(80)), "platform": "ios",
    ]
    let data: Data
    do {
      data = try await request(origin: origin, path: "/device/pair", body: body)
    } catch let failure as HTTPFailure where failure.status == 400 {
      // Servers from before Bud for iPhone reject `platform: "ios"`.
      throw Failure(
        (failure.message ?? "The server refused the pairing.")
          + " If your Bud server predates iPhone support, update it and pair again.")
    }
    guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      let id = object["deviceId"] as? String, let token = object["token"] as? String
    else { throw Failure("The server's pairing response was not understood.") }
    let value = Credential(server: origin, deviceId: id, token: token)
    try Vault.save(value)
    credential = value
    snapshot = nil
    invitation = nil
    receiptMode = "extended"
    status = "Paired; waiting for the first sync"
    SharedStore.log("app", "Paired with \(URL(string: origin)?.host ?? origin)")
    await sync(reason: "pairing")
  }

  /// Forgets the server here. Installed commitments stay frozen until they end.
  func unpair() {
    Vault.delete()
    SharedStore.remove(SharedStore.snapshot)
    credential = nil
    snapshot = nil
    status = "Not paired. Installed blocks still run until they end."
    SharedStore.log("app", "Unpaired; the installed plan keeps running")
  }

  // MARK: Sync

  func sync(reason: String) async {
    guard let c = credential, !syncing else { return }
    syncing = true
    defer {
      syncing = false
      reload()
    }
    do {
      let data = try await request(origin: c.server, path: "/device/state", token: c.token)
      let incoming = try JSONDecoder().decode(Snapshot.self, from: data)
      let previous = snapshot?.deviceId == c.deviceId ? snapshot : nil
      let installed = try Policy.install(
        incoming, old: previous, deviceId: c.deviceId, now: Date(), controlDomain: URL(string: c.server)?.host)
      try SharedStore.write(installed, SharedStore.snapshot)
      snapshot = installed
      await resolveApps()
      installPlan(reason: reason)
      if installed.profiles != previous?.profiles { BudShortcuts.updateAppShortcutParameters() }
      lastSync = Date()
      status = "Synced at " + Date().formatted(date: .omitted, time: .shortened)
      await acknowledge(version: installed.version)
    } catch let failure as HTTPFailure where failure.status == 401 {
      status = "This iPhone's pairing was revoked. Installed blocks still run until they end."
    } catch {
      status = "Sync failed; the installed plan still applies. " + error.localizedDescription
    }
    scheduleRefresh()
  }

  /// Rebuilds the extensions' plan from the installed snapshot and applies it now.
  func installPlan(reason: String) {
    if let s = snapshot {
      let plan = EnforcementPlan.build(
        sessions: s.sessions, version: s.version, blockScreen: s.blockScreen ?? [:],
        aliases: Selections.aliases(), now: Date())
      try? SharedStore.write(plan, SharedStore.plan)
    }
    Runtime.refresh(by: "app." + reason.replacingOccurrences(of: " ", with: "-"))
    reload()
  }

  var health: DeviceHealth {
    DeviceHealth(
      screenTime: screenTimeCode, appliedVersion: applied?.version ?? 0,
      selections: selections.map(\.alias), unsupported: plan.unsupported,
      scheduled: applied?.scheduled ?? 0, scheduleError: applied?.scheduleError,
      nextChangeAt: applied?.nextChangeAt,
      backgroundRefresh: UIApplication.shared.backgroundRefreshStatus == .available)
  }

  /// Sends the extended receipt; falls back to the fields today's server accepts.
  private func acknowledge(version: Int) async {
    guard let c = credential else { return }
    let health = health
    if receiptMode == "extended" {
      do {
        _ = try await request(
          origin: c.server, path: "/device/ack", token: c.token, body: Receipt.extended(version: version, health: health))
        return
      } catch let failure as HTTPFailure where failure.status == 400 {
        receiptMode = "basic"
        SharedStore.log("app", "Server accepts only the basic receipt")
      } catch { return }
    }
    _ = try? await request(
      origin: c.server, path: "/device/ack", token: c.token, body: Receipt.basic(version: version, health: health))
  }

  // MARK: Background

  func scheduleRefresh() {
    guard credential != nil else { return }
    let request = BGAppRefreshTaskRequest(identifier: Self.refreshTask)
    request.earliestBeginDate = Date().addingTimeInterval(15 * 60)
    do { try BGTaskScheduler.shared.submit(request) } catch {
      // Logged once per launch (the Simulator always reports it unavailable).
      if !refreshFailureLogged {
        SharedStore.log("app", "Background refresh not scheduled: \(error.localizedDescription)")
        refreshFailureLogged = true
      }
    }
  }

  // MARK: Screen Time

  func requestAuthorization() async {
    do {
      try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
      SharedStore.log("app", "Screen Time authorization granted")
    } catch {
      status = "Screen Time was not allowed: " + error.localizedDescription
      SharedStore.log("app", "Screen Time authorization failed: \(error)")
    }
    authorization = AuthorizationCenter.shared.authorizationStatus
    await resolveApps()
    installPlan(reason: "authorization")
    await sync(reason: "authorization")
  }

  /// iOS 26.4+ with data access: resolve blocked bundle ids to tokens, so they
  /// get Bud's shield (with quick open) instead of being hidden.
  func resolveApps() async {
    guard #available(iOS 26.4, *), authorization == .approvedWithDataAccess, let s = snapshot else { return }
    let wanted = Set(
      s.sessions.flatMap(\.rules).flatMap { rule -> [String] in
        if case .enforced(let targets) = Targets.map(rule, aliases: []) {
          return targets.filter { $0.kind == .app }.map(\.value)
        }
        return []
      })
    guard !wanted.isEmpty else { return }
    do {
      var tokens: [String: ApplicationToken] = [:]
      for app in try await FamilyActivityData.shared.installedApplications {
        if let bundle = app.bundleIdentifier, wanted.contains(bundle), let token = app.token { tokens[bundle] = token }
      }
      try Selections.saveResolved(tokens)
    } catch {
      SharedStore.log("app", "Installed apps unavailable: \(error.localizedDescription)")
    }
  }

  func saveSelection(name: String, selection: FamilyActivitySelection, replacing alias: String?) {
    do {
      let stored = try Selections.save(name: name, selection: selection, replacing: alias)
      SharedStore.log("app", "Saved \(stored.targetString): \(stored.summary)")
    } catch {
      status = "Could not save the selection: " + error.localizedDescription
    }
    installPlan(reason: "selection")
    BudShortcuts.updateAppShortcutParameters()
    Task { await sync(reason: "selection") }
  }

  func removeSelection(_ alias: String) {
    try? Selections.remove(alias)
    installPlan(reason: "selection removed")
  }

  // MARK: Actions

  /// The quick opening for a whole app or site, from the Today screen.
  func quickOpen(_ keys: [String], by: String = "app") -> Runtime.QuickResult {
    let result = Runtime.quickOpen(nil, targetKeys: keys, by: by)
    reload()
    return result
  }

  /// A target's name for people: app name, domain, or the selection's name.
  func name(_ target: IOSTarget) -> String {
    switch target.kind {
    case .app: return Targets.appNames[target.value] ?? target.value
    case .domain: return target.value
    case .selection: return selections.first { $0.alias == target.value }?.name ?? target.value
    }
  }

  /// Quick openings in the last 24 hours, from the local event log.
  func openingsToday(now: Date) -> Int {
    (SharedStore.read(SharedStore.events, as: [SharedStore.Event].self) ?? []).filter {
      $0.text.hasPrefix("Opened ") && $0.at > now.addingTimeInterval(-86400)
    }.count
  }

  var focusChoices: [FocusChoice] {
    FocusChoice.all(selections: selections.map { ($0.alias, $0.name) }, profiles: snapshot?.profiles ?? [])
  }

  /// Records a block on this iPhone with the server, then installs it. The
  /// server keeps the commitment; nothing is enforced from a local-only block.
  func startFocus(_ choice: FocusChoice, until end: Date, goal: String?) async throws {
    guard let c = credential else { throw Failure("Pair this iPhone with Bud first.") }
    let body = choice.sessionRequest(
      deviceId: c.deviceId, start: Date(), end: end, goal: goal, key: "ios-" + UUID().uuidString.lowercased(),
      zone: .current)
    do {
      _ = try await request(origin: c.server, path: "/device/sessions", token: c.token, body: body)
    } catch let failure as HTTPFailure where choice.kind == .selection && failure.status == 400 {
      throw Failure(
        "Your Bud server can't record iPhone selections yet. Ask your assistant, or choose a profile instead.")
    }
    SharedStore.log("siri", "Started \(choice.name) until \(Theme.clock(end))")
    await sync(reason: "focus started")
  }

  /// The shared two-minute emergency brake (once a day, all devices).
  func emergencyBrake() async throws {
    guard let c = credential else { throw Failure("Pair this iPhone first.") }
    let now = Date()
    guard
      let session = snapshot?.sessions.first(where: {
        ($0.status ?? "active") != "ended" && ((try? Policy.date($0.startsAt)) ?? .distantFuture) <= now
          && ((try? Policy.date($0.endsAt)) ?? .distantPast) > now
      })
    else { throw Failure("Nothing is blocked right now.") }
    _ = try await request(
      origin: c.server, path: "/device/change-session", token: c.token,
      body: ["sessionId": session.id, "action": "pause", "reason": "Owner requested a short break", "minutes": 2])
    SharedStore.log("app", "Emergency brake requested")
    await sync(reason: "brake")
  }

  // MARK: HTTP

  private func request(origin: String, path: String, token: String? = nil, body: [String: Any]? = nil)
    async throws -> Data
  {
    guard let url = URL(string: origin + path) else { throw Failure("Invalid server address") }
    var req = URLRequest(url: url)
    req.timeoutInterval = 15
    if let token { req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    if let body {
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, response) = try await network.data(for: req)
    guard let http = response as? HTTPURLResponse else { throw Failure("No response from the server") }
    guard (200..<300).contains(http.statusCode) else {
      // The server answers `{ error: code, message }`.
      let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      throw HTTPFailure(status: http.statusCode, code: body?["error"] as? String, message: body?["message"] as? String)
    }
    return data
  }
}

import BudFilterCore
import Foundation
import NetworkExtension
import SystemExtensions

extension Policy {
  /// The system filter's share of the schedule: whole-site rules with their
  /// time windows and exceptions. Section rules (web_path) stay with Chrome.
  static func filterPlan(_ snapshot: Snapshot?) -> FilterPlan {
    func domains(_ rules: [Rule]) -> [FilterDomain] {
      rules.compactMap { r in
        guard r.kind == "web_domain", let d = r.domain else { return nil }
        return FilterDomain(domain: d, includeSubdomains: r.includeSubdomains ?? true)
      }
    }
    let sessions = (snapshot?.sessions ?? []).compactMap { s -> FilterSession? in
      guard (s.status ?? "active") != "ended", let start = try? date(s.startsAt),
        let end = try? date(s.endsAt), !domains(s.rules).isEmpty
      else { return nil }
      let pauses = (s.pauses ?? []).compactMap { p -> FilterPause? in
        guard let a = try? date(p.startsAt), let b = try? date(p.endsAt) else { return nil }
        return FilterPause(start: a, end: b, domains: p.rules.map(domains))
      }
      return FilterSession(start: start, end: end, domains: domains(s.rules), pauses: pauses)
    }
    return FilterPlan(version: snapshot?.version ?? 0, sessions: sessions)
  }
}

/// Opt-in website blocking in every browser and app, through Bud's content
/// filter system extension. Only builds signed with a Developer ID and the
/// Network Extension entitlement contain the extension (see
/// scripts/package-macos-signed.py); other builds never show the option.
final class SystemFilter: NSObject, OSSystemExtensionRequestDelegate {
  static let extensionId = (Bundle.main.bundleIdentifier ?? "dev.bud.app") + ".filter"
  private let defaultsKey = "bud.systemFilter"
  private var plan: FilterPlan?
  private var saved: Data?
  private var configuring = false
  private var configureAgain = false
  private var disablePending = false
  private(set) var status = ""
  private(set) var active = false
  var onChange: (() -> Void)?

  var bundled: Bool {
    FileManager.default.fileExists(
      atPath: Bundle.main.bundleURL.appendingPathComponent(
        "Contents/Library/SystemExtensions/\(Self.extensionId).systemextension"
      ).path)
  }
  var wanted: Bool { UserDefaults.standard.bool(forKey: defaultsKey) }

  func enable() {
    guard bundled else { return report("This build of Bud has no system-wide filter.") }
    // macOS activates system extensions only from apps in /Applications.
    guard Bundle.main.bundleURL.path.hasPrefix("/Applications/") else {
      return report("Move Bud to the Applications folder, open it again, then try once more.")
    }
    UserDefaults.standard.set(true, forKey: defaultsKey)
    let request = OSSystemExtensionRequest.activationRequest(
      forExtensionWithIdentifier: Self.extensionId, queue: .main)
    request.delegate = self
    OSSystemExtensionManager.shared.submitRequest(request)
    report("Waiting for macOS to allow Bud’s website filter…")
  }

  func disable() {
    UserDefaults.standard.set(false, forKey: defaultsKey)
    if configuring { disablePending = true; return }
    configureAgain = false
    let manager = NEFilterManager.shared()
    manager.loadFromPreferences { error in
      if let error { return self.report("Filter settings unavailable: \(error.localizedDescription)") }
      manager.isEnabled = false
      manager.saveToPreferences { error in
        if let error {
          UserDefaults.standard.set(true, forKey: self.defaultsKey)
          return self.report("macOS did not turn the filter off: \(error.localizedDescription)")
        }
        self.active = false
        self.saved = nil
        self.report("Website filter is off. Chrome still blocks through its extension.")
      }
    }
  }

  /// Called after every schedule install; saves only when the plan changed.
  func update(_ plan: FilterPlan) {
    self.plan = plan
    if wanted { configure() }
  }

  private func configure() {
    guard let data = try? (plan ?? FilterPlan(version: 0, sessions: [])).encoded() else { return }
    guard wanted else { return }
    if configuring { configureAgain = true; return }
    configuring = true
    let manager = NEFilterManager.shared()
    manager.loadFromPreferences { error in
      guard self.wanted else { return self.finishedConfiguration() }
      if let error {
        self.report("Filter settings unavailable: \(error.localizedDescription)")
        return self.finishedConfiguration()
      }
      if manager.isEnabled, data == self.saved { return self.finishedConfiguration() }
      let config = manager.providerConfiguration ?? NEFilterProviderConfiguration()
      config.filterSockets = true
      config.filterPackets = false
      config.filterDataProviderBundleIdentifier = Self.extensionId
      config.vendorConfiguration = [FilterPlan.configurationKey: data]
      manager.providerConfiguration = config
      manager.localizedDescription = "Bud"
      manager.isEnabled = true
      manager.saveToPreferences { error in
        defer { self.finishedConfiguration() }
        if let error {
          self.active = false
          return self.report("macOS did not enable the filter: \(error.localizedDescription)")
        }
        self.saved = data
        self.active = true
        self.report("Websites are blocked in every browser on this Mac.")
      }
    }
  }

  private func finishedConfiguration() {
    configuring = false
    if disablePending { disablePending = false; disable(); return }
    if configureAgain { configureAgain = false; configure() }
  }

  private func report(_ text: String) {
    DispatchQueue.main.async {
      self.status = text
      self.onChange?()
    }
  }

  func request(
    _ request: OSSystemExtensionRequest,
    actionForReplacingExtension existing: OSSystemExtensionProperties,
    withExtension ext: OSSystemExtensionProperties
  ) -> OSSystemExtensionRequest.ReplacementAction { .replace }

  func requestNeedsUserApproval(_ request: OSSystemExtensionRequest) {
    report("Allow Bud in System Settings → General → Login Items & Extensions → Network Extensions.")
  }

  func request(
    _ request: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result
  ) { configure() }

  func request(_ request: OSSystemExtensionRequest, didFailWithError error: Error) {
    UserDefaults.standard.set(false, forKey: defaultsKey)
    report("The website filter could not start: \(error.localizedDescription)")
  }
}

import AppKit
import Foundation

final class NativeHost {
  let engine: Engine
  let output = NSLock()
  init(engine: Engine) { self.engine = engine }
  func send() {
    let data: Data
    do {
      data = try NativeMessage.state(engine.current(), status: engine.status, server: engine.server)
    } catch { return }
    guard data.count <= 1_048_576 else { return }
    output.lock()
    defer { output.unlock() }
    var length = UInt32(data.count).littleEndian
    FileHandle.standardOutput.write(Data(bytes: &length, count: 4))
    FileHandle.standardOutput.write(data)
  }
  func run() {
    engine.onUpdate = { [weak self] in self?.send() }
    engine.start(chrome: true)
    let input = FileHandle.standardInput
    func read(_ count: Int) -> Data? {
      var data = Data()
      while data.count < count {
        guard let part = try? input.read(upToCount: count - data.count), !part.isEmpty else {
          return nil
        }
        data.append(part)
      }
      return data
    }
    while let header = read(4) {
      let length = header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian }
      guard length > 0, length <= 65536, let data = read(Int(length)),
        let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else { return }
      switch message["type"] as? String {
      case "get_state": send()
      case "sync": engine.sync()
      case "chrome_applied":
        if let version = message["version"] as? Int {
          engine.chromeApplied(version, policyVersion: message["policyVersion"] as? Int ?? 1)
        }
      default: break  // Browser cannot pair devices, read credentials, or alter schedules.
      }
    }
  }
}
final class App: NSObject, NSApplicationDelegate {
  let engine: Engine
  var item: NSStatusItem!
  var blockWindow: NSWindow?
  var blockContext: (app: NSRunningApplication, bundle: String)?
  var blockSignature = ""
  var timer: Timer?
  var statusEntry: NSMenuItem?
  let filter = SystemFilter()
  // True while the user is turning the filter on or off, so its steps are shown.
  var filterFlow = false
  init(engine: Engine) { self.engine = engine }
  func applicationDidFinishLaunching(_ notification: Notification) {
    item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.button?.title = "◒ Bud"
    let menu = NSMenu()
    let summary = NSMenuItem(title: "Loading focus…", action: nil, keyEquivalent: "")
    summary.isEnabled = false
    menu.addItem(summary)
    menu.addItem(.separator())
    statusEntry = summary
    for (title, action) in [
      ("Open dashboard", #selector(openDashboard)),
      ("Talk to your assistant…", #selector(openAssistant)),
      ("Setup & permissions…", #selector(openSetup)), ("Pair this Mac…", #selector(pairFromMenu)),
      ("Sync now", #selector(sync)), ("Share app names…", #selector(shareCatalog)),
      ("Quit", #selector(quit)),
    ] {
      let entry = NSMenuItem(title: title, action: action, keyEquivalent: "")
      entry.target = self
      menu.addItem(entry)
    }
    if filter.bundled {
      let entry = NSMenuItem(
        title: "Block websites in every browser…", action: #selector(toggleFilter),
        keyEquivalent: "")
      entry.target = self
      menu.insertItem(entry, at: menu.items.count - 1)
    }
    item.menu = menu
    engine.systemWebFilter = false
    filter.onChange = { [weak self] in
      guard let self else { return }
      let changed = self.engine.systemWebFilter != self.filter.active
      self.engine.systemWebFilter = self.filter.active
      self.menuFilterState()
      if changed { self.engine.sync() }
      if self.filterFlow {
        let alert = NSAlert()
        alert.messageText = self.filter.status
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        // Stop narrating once the filter settled on or off, or failed.
        if self.filter.active || !self.filter.wanted { self.filterFlow = false }
      }
    }
    if filter.wanted {
      filter.update(Policy.filterPlan(engine.current()))
      filter.enable() // Activate an updated bundled extension using the existing approval.
    }
    do { try Installation.register() } catch {
      let alert = NSAlert()
      alert.messageText = "Bud setup needs attention"
      alert.informativeText = error.localizedDescription
      alert.runModal()
    }
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(activated), name: NSWorkspace.didActivateApplicationNotification,
      object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(wake), name: NSWorkspace.didWakeNotification, object: nil)
    engine.onUpdate = { [weak self] in
      DispatchQueue.main.async {
        guard let self else { return }
        self.enforce()
        self.filter.update(Policy.filterPlan(self.engine.current()))
      }
    }
    engine.start()
    timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      self?.enforce()
    }
    // A pairing link that launched the app arrives separately; give it a moment.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
      if self?.engine.server == nil && self?.pairing == false { self?.pair() }
    }
  }
  // bud://pair?server=…&code=… from the dashboard's "Pair this Mac" button. Any
  // website can open such a link, so the dialog shows the server for review and
  // pairs only after the user clicks Pair.
  func application(_ application: NSApplication, open urls: [URL]) {
    guard let url = urls.first, url.scheme == "bud", url.host == "pair",
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let server = items.first(where: { $0.name == "server" })?.value,
      let code = items.first(where: { $0.name == "code" })?.value,
      server.hasPrefix("https://")
    else { return }
    if let current = engine.server {
      let alert = NSAlert()
      alert.messageText = "Already paired"
      alert.informativeText = "This Mac is paired with \(current). Nothing was changed."
      NSApp.activate(ignoringOtherApps: true)
      alert.runModal()
      return
    }
    pair(server: server, code: code)
  }
  private func menuFilterState() {
    item.menu?.items.first { $0.action == #selector(toggleFilter) }?.state =
      filter.active ? .on : .off
  }
  @objc func toggleFilter() {
    let alert = NSAlert()
    if filter.wanted {
      alert.messageText = "Stop blocking websites in every browser?"
      alert.informativeText =
        "Website blocks then apply only in Chrome, through the Bud extension. Running commitments stay committed."
      alert.addButton(withTitle: "Turn off")
    } else {
      alert.messageText = "Block websites in every browser?"
      alert.informativeText =
        "Bud adds a network filter to macOS. During a commitment it blocks the listed sites in Safari, Chrome, Firefox and apps; it looks only at which site a connection goes to, never at content. macOS asks you to allow it once. Website sections such as instagram.com/reels still need the Chrome extension."
      alert.addButton(withTitle: "Continue")
    }
    alert.addButton(withTitle: "Cancel")
    NSApp.activate(ignoringOtherApps: true)
    guard alert.runModal() == .alertFirstButtonReturn else { return }
    filterFlow = true
    if filter.wanted { filter.disable() } else {
      filter.update(Policy.filterPlan(engine.current()))
      filter.enable()
    }
  }
  @objc func openAssistant() {
    if let server = engine.server, let url = URL(string: server + "/#assistant") { NSWorkspace.shared.open(url) }
  }
  @objc func openSetup() {
    if let server = engine.server, let url = URL(string: server + "/#devices") { NSWorkspace.shared.open(url) }
    else { pair() }
  }
  @objc func openDashboard() {
    if let server = engine.server, let url = URL(string: server) { NSWorkspace.shared.open(url) }
  }
  @objc func sync() { engine.sync() }
  @objc func quit() { NSApp.terminate(nil) }
  @objc func shareCatalog() {
    let alert = NSAlert()
    alert.messageText =
      engine.sharesCatalog ? "Stop sharing Mac app names?" : "Share Mac app names with Bud?"
    alert.informativeText =
      engine.sharesCatalog
      ? "The server catalog will be cleared. Existing profiles and commitments keep their selected targets."
      : "Bud will share installed app names and bundle IDs from your Applications folders with your private server, dashboard and authorized assistants. No usage history, file contents or icons are uploaded."
    alert.addButton(withTitle: engine.sharesCatalog ? "Stop sharing" : "Share app names")
    alert.addButton(withTitle: "Cancel")
    if alert.runModal() == .alertFirstButtonReturn {
      engine.setCatalogSharing(!engine.sharesCatalog)
    }
  }
  @objc func wake() {
    engine.sync()
    enforce()
  }
  @objc func activated() { enforce() }
  func enforce() {
    let rules = Policy.rules(engine.current(), now: Date())
    let active = (engine.current()?.sessions ?? []).filter {
      ($0.status ?? "active") != "ended"
        && ((try? Policy.date($0.startsAt)) ?? .distantFuture) <= Date()
        && ((try? Policy.date($0.endsAt)) ?? .distantPast) > Date()
    }
    statusEntry?.title =
      active.isEmpty
      ? "No active focus · \(engine.status)"
      : (rules.isEmpty
        ? "Focus paused"
        : "Focusing · " + (active.first?.profileName ?? active.first?.profileId ?? "Session"))
    let now = Date()
    if blockWindow?.isVisible == true, let context = blockContext {
      let matching = rules.filter { $0.kind == "mac_app" && $0.bundleId == context.bundle }
      if var rule = matching.first {
        rule.quick = Policy.permittedQuick(matching)
        showBlock(app: context.app, bundle: context.bundle, rule: rule, sessions: active, now: now, present: false)
      } else { closeBlock() }
    }
    guard let app = NSWorkspace.shared.frontmostApplication, let bundle = app.bundleIdentifier,
      var rule = rules.first(where: { $0.kind == "mac_app" && $0.bundleId == bundle })
    else {
      if rules.isEmpty { blockWindow?.orderOut(nil) }
      return
    }
    rule.quick = Policy.permittedQuick(rules.filter { $0.kind == "mac_app" && $0.bundleId == bundle })
    if let permission = rule.quick, let opening = quickOpen[bundle],
      min(opening.openUntil, opening.openedAt.addingTimeInterval(Double(permission.minutes) * 60)) > now { return }
    app.hide()  // Preserve app state and unsaved work.
    showBlock(app: app, bundle: bundle, rule: rule, sessions: active, now: now)
  }
  func cooldownUntil(_ bundle: String, permission: Quick?) -> Date {
    guard let opening = quickOpen[bundle], let permission else { return .distantPast }
    return Policy.quickCooldownUntil(openedAt: opening.openedAt, storedUntil: opening.cooldownUntil, permission: permission)
  }
  // Quick open per app on this Mac: opened until, then cooling down until.
  var quickOpen: [String: (openedAt: Date, openUntil: Date, cooldownUntil: Date)] = [:]
  /// The block screen: the same layout and style tokens as the web and Android.
  func showBlock(
    app: NSRunningApplication, bundle: String, rule: Rule, sessions: [FocusSession], now: Date,
    present: Bool = true
  ) {
    let theme = engine.current()?.blockScreen ?? [:]
    let color = { (key: String, fallback: String) -> NSColor in
      let hex = theme[key] ?? fallback
      guard hex.count == 7, let v = Int(hex.dropFirst(), radix: 16) else { return .black }
      return NSColor(
        srgbRed: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255,
        blue: CGFloat(v & 255) / 255, alpha: 1)
    }
    let background = color("background", "#26345a"), ink = color("ink", "#eef1ff"),
      accent = color("accent", "#d8f04a")
    let holding = sessions.filter {
      Policy.rules(Snapshot(version: 0, serverTime: "", deviceId: "", sessions: [$0]), now: now)
        .contains(where: { $0.kind == "mac_app" && $0.bundleId == bundle })
    }
      .max { ($0.endsAt) < ($1.endsAt) }
    let until = (try? Policy.date(holding?.endsAt ?? "")) ?? now
    let clock = DateFormatter()
    clock.dateFormat = "HH:mm"
    let signature = "\(bundle)|\(holding?.id ?? "")|\(holding?.revision ?? 0)|\(holding?.goal ?? "")|\(until)|\(rule.quick?.minutes ?? 0)|\(rule.quick?.cooldown ?? 0)|\(Int(ceil(max(now, cooldownUntil(bundle, permission: rule.quick)).timeIntervalSince(now) / 60)))|\(theme)"
    if !present && signature == blockSignature { return }
    blockSignature = signature
    blockContext = (app, bundle)
    let w =
      blockWindow
      ?? NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 520, height: 300), styleMask: [.titled, .fullSizeContentView],
        backing: .buffered, defer: false)
    w.titlebarAppearsTransparent = true
    w.title = ""
    w.level = .floating
    w.backgroundColor = background
    let label = { (text: String, size: CGFloat, weight: NSFont.Weight, alpha: CGFloat) -> NSTextField in
      let t = NSTextField(wrappingLabelWithString: text)
      switch theme["font"] ?? "grotesk" {
      case "serif": t.font = NSFont(name: "Georgia", size: size) ?? .systemFont(ofSize: size, weight: weight)
      case "mono": t.font = .monospacedSystemFont(ofSize: size, weight: weight)
      case "rounded":
        let base = NSFont.systemFont(ofSize: size, weight: weight)
        t.font = base.fontDescriptor.withDesign(.rounded).flatMap { NSFont(descriptor: $0, size: size) } ?? base
      default: t.font = .systemFont(ofSize: size, weight: weight)
      }
      t.preferredMaxLayoutWidth = 448
      t.textColor = ink.withAlphaComponent(alpha)
      return t
    }
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 12
    stack.edgeInsets = NSEdgeInsets(top: 34, left: 36, bottom: 30, right: 36)
    stack.widthAnchor.constraint(equalToConstant: 520).isActive = true
    stack.addArrangedSubview(
      label("\(app.localizedName ?? "This app") is waiting. This time is for", 15, .regular, 0.75))
    stack.addArrangedSubview(
      label(holding?.goal ?? holding?.profileName ?? "Focus", 34, .semibold, 1))
    if (theme["motif"] ?? "day") != "plain" {
      stack.addArrangedSubview(BlockMotif(sessions: engine.current()?.sessions ?? [], ink: ink,
        accent: accent, now: now, breath: theme["motif"] == "breath"))
    }
    stack.addArrangedSubview(
      label("Free again at \(clock.string(from: until)).", 16, .regular, 1))
    if let message = theme["message"], !message.isEmpty {
      stack.addArrangedSubview(label(message, 15, .regular, 0.9))
    }
    let buttons = NSStackView()
    buttons.spacing = 10
    let back = NSButton(title: "Back to it", target: self, action: #selector(closeBlock))
    back.bezelColor = accent
    back.keyEquivalent = "\r"
    buttons.addArrangedSubview(back)
    if let quick = rule.quick {
      let cooling = cooldownUntil(bundle, permission: quick) > now
      let wait = Int((max(now, cooldownUntil(bundle, permission: rule.quick)).timeIntervalSince(now) / 60).rounded(.up))
      let open = NSButton(
        title: cooling ? "Open again in \(wait) min" : "Open for \(quick.minutes) min", target: self,
        action: #selector(quickOpenApp(_:)))
      open.isEnabled = !cooling
      open.identifier = NSUserInterfaceItemIdentifier(bundle)
      open.tag = quick.minutes * 1000 + quick.cooldown
      buttons.addArrangedSubview(open)
    }
    stack.addArrangedSubview(buttons)
    w.contentView = stack
    w.setContentSize(stack.fittingSize)
    if blockWindow == nil { w.center() }
    blockWindow = w
    if present {
      NSApp.activate(ignoringOtherApps: true)
      w.makeKeyAndOrderFront(nil)
    }
  }
  @objc func closeBlock() { blockWindow?.orderOut(nil); blockContext = nil; blockSignature = "" }
  @objc func quickOpenApp(_ sender: NSButton) {
    guard let bundle = sender.identifier?.rawValue else { return }
    let now = Date()
    guard let permission = Policy.permittedQuick(Policy.rules(engine.current(), now: now).filter {
      $0.kind == "mac_app" && $0.bundleId == bundle
    }), cooldownUntil(bundle, permission: permission) <= now else { return }
    let openUntil = now.addingTimeInterval(Double(permission.minutes) * 60)
    quickOpen[bundle] = (now, openUntil, openUntil.addingTimeInterval(Double(permission.cooldown) * 60))
    blockWindow?.orderOut(nil)
    NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first?.activate()
  }
  var pairing = false
  @objc func pairFromMenu() { pair() }
  func pair(server invited: String? = nil, code invitedCode: String? = nil) {
    if pairing { return }
    pairing = true
    defer { pairing = false }
    let alert = NSAlert()
    alert.messageText = "Pair this Mac with Bud"
    alert.informativeText =
      invited.map {
        "Pair with \(URL(string: $0)?.host ?? $0)? Only continue if you just created this code in your own Bud dashboard."
      }
      ?? "Create a pairing code under Devices in your Bud dashboard, then type the server and code here. The device credential is stored in Keychain."
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.spacing = 10
    stack.frame = NSRect(x: 0, y: 0, width: 420, height: 105)
    let server = NSTextField(string: invited ?? engine.server ?? "")
    server.placeholderString = "Server (e.g. bud.example.workers.dev)"
    let code = NSTextField(string: invitedCode ?? "")
    code.placeholderString = "Pairing code"
    let name = NSTextField(string: Host.current().localizedName ?? "My Mac")
    [server, code, name].forEach { stack.addArrangedSubview($0) }
    alert.accessoryView = stack
    alert.addButton(withTitle: "Pair")
    alert.addButton(withTitle: "Cancel")
    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn {
      engine.pair(
        server: server.stringValue.trimmingCharacters(in: .whitespacesAndNewlines),
        code: code.stringValue.trimmingCharacters(in: .whitespacesAndNewlines),
        name: name.stringValue
      ) { error in
        DispatchQueue.main.async {
          let result = NSAlert()
          result.messageText =
            error?.localizedDescription
            ?? "Mac paired. Load the Bud Chrome extension to block TikTok and Instagram Reels in Chrome."
          result.runModal()
        }
      }
    }
  }
}
do {
  let engine = try Engine()
  if CommandLine.arguments.contains("--pair-stdin") {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let input = try JSONSerialization.jsonObject(with: data) as? [String: String],
      let server = input["server"], let code = input["code"]
    else { throw Failure("Provide JSON with server, code, and optional name on stdin") }
    let finished = DispatchSemaphore(value: 0)
    var failure: Error?
    engine.pair(server: server, code: code, name: input["name"] ?? "My Mac") { error in
      failure = error
      finished.signal()
    }
    guard finished.wait(timeout: .now() + 30) == .success else {
      throw Failure("Pairing timed out")
    }
    if let error = failure { throw error }
    print("Mac paired. Restart the Bud menu app to use the new Keychain credential.")
  } else if CommandLine.arguments.contains("--sync") {
    let finished = DispatchSemaphore(value: 0)
    var failure: Error?
    engine.sync { error in
      failure = error
      finished.signal()
    }
    guard finished.wait(timeout: .now() + 30) == .success else { throw Failure("Sync timed out") }
    if let error = failure { throw error }
    print(engine.status)
    if let state = engine.current() {
      print("Installed version: \(state.version), sessions: \(state.sessions.count)")
    }
  } else if CommandLine.arguments.contains("--status") {
    print(engine.status)
    if let state = engine.current() {
      print("Cached version: \(state.version), sessions: \(state.sessions.count)")
    }
  } else if CommandLine.arguments.contains("--native-host") {
    let host = NativeHost(engine: engine)
    withExtendedLifetime(host) { host.run() }
  } else {
    let app = NSApplication.shared
    let delegate = App(engine: engine)
    app.setActivationPolicy(.accessory)
    app.delegate = delegate
    app.run()
    withExtendedLifetime(delegate) {}
  }
} catch {
  FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
  exit(1)
}

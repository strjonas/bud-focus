import XCTest

/// Drives the prototype in the Simulator against a local device API
/// (BUD_TEST_SERVER, default http://localhost:8787; debug Simulator builds only)
/// and keeps screenshots as test attachments. It records what the Simulator
/// does; Screen Time enforcement itself needs a physical iPhone.
final class BudFlowUITests: XCTestCase {
  let app = XCUIApplication()
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  override func setUp() {
    continueAfterFailure = true
  }

  private func snap(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
  private func confirmSystemPrompt(_ labels: [String], timeout: TimeInterval = 4) -> String? {
    for label in labels where springboard.buttons[label].waitForExistence(timeout: timeout) {
      springboard.buttons[label].tap()
      return label
    }
    return nil
  }
  private func note(_ text: String) {
    let a = XCTAttachment(string: text)
    a.name = "observation"
    a.lifetime = .keepAlways
    add(a)
  }

  func test1PairByLinkTodayDistractionsStatus() {
    app.launch()
    let server = ProcessInfo.processInfo.environment["BUD_TEST_SERVER"] ?? "http://localhost:8787"
    if app.staticTexts["Pair this iPhone"].waitForExistence(timeout: 5) {
      snap("01-pair")
      let encoded = server.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
      app.open(URL(string: "bud://pair?server=\(encoded)&code=ABCD-EFGH-JK")!)
      _ = confirmSystemPrompt(["Open"])
      XCTAssertTrue(app.staticTexts["Pair with localhost?"].waitForExistence(timeout: 5))
      snap("02-confirm-host")
      app.buttons["Pair"].tap()
    }
    XCTAssertTrue(app.staticTexts["This time is for"].waitForExistence(timeout: 15), "Today after pairing")
    sleep(1)
    snap("03-today")

    // Quick open of a whole site/app from Today (tiktok.com allows 2 minutes in the fixture).
    let open = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Open 2 min'")).firstMatch
    if open.waitForExistence(timeout: 3) {
      open.tap()
      if app.alerts.firstMatch.waitForExistence(timeout: 5) {
        snap("04-quick-open-result")
        note("Quick open result: " + app.alerts.firstMatch.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " | "))
        app.alerts.firstMatch.buttons["OK"].tap()
      }
    }

    app.tabBars.buttons["Distractions"].tap()
    sleep(1)
    snap("05-distractions")

    app.tabBars.buttons["Status"].tap()
    sleep(1)
    snap("06-status")

    // Screen Time authorization as the Simulator handles it.
    let allow = app.buttons["Allow Screen Time"].firstMatch
    if allow.waitForExistence(timeout: 3) {
      allow.tap()
      let tapped = confirmSystemPrompt(["Continue", "Allow", "OK"], timeout: 6)
      sleep(3)
      snap("07-after-authorization-request")
      note("Authorization prompt button tapped: \(tapped ?? "none appeared")")
    }
    app.swipeUp()
    sleep(1)
    snap("08-status-events")
  }

  /// Exploratory: Bud's App Shortcuts as the Shortcuts app shows and runs them.
  func test3AppShortcutsInShortcutsApp() {
    app.launch()  // registers the App Shortcuts
    sleep(2)
    let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
    shortcuts.launch()
    sleep(3)
    for label in ["Continue", "Get Started", "Not Now", "OK"] where shortcuts.buttons[label].exists {
      shortcuts.buttons[label].tap()
      sleep(1)
    }
    snap("20-shortcuts")
    func tapFirst(_ label: String) -> Bool {
      for query in [shortcuts.buttons, shortcuts.cells, shortcuts.staticTexts, shortcuts.otherElements] {
        let element = query.matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
        if element.waitForExistence(timeout: 2), element.isHittable {
          element.tap()
          return true
        }
      }
      return false
    }
    var log = "Bud found: \(tapFirst("Bud"))\n"
    sleep(2)
    snap("21-bud-shortcuts")
    for element in shortcuts.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS[c] 'Focus' OR label CONTAINS[c] 'Opening'")
    ).allElementsBoundByIndex {
      log += "\(element.elementType.rawValue) '\(element.label)' \(element.frame) hittable=\(element.isHittable)\n"
    }
    // Tile icons, in points, from the 402-point-wide screenshot of this screen.
    func tapPoint(_ x: CGFloat, _ y: CGFloat) {
      shortcuts.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
    }
    tapPoint(60, 272)  // Focus Status
    for second in 1...4 {
      sleep(1)
      snap("22-focus-status-after-\(second)s")
    }
    note(log)
    for label in ["Done", "OK", "Close"] where shortcuts.buttons[label].exists { shortcuts.buttons[label].tap() }
    sleep(2)
    tapPoint(60, 418)  // Start Focus
    var start = ""
    sleep(2)
    snap("23-start-focus-prompt")
    for root in [shortcuts, springboard] {
      let confirm = root.buttons.matching(NSPredicate(format: "label IN %@", ["Start", "Continue", "Done"])).firstMatch
      if confirm.waitForExistence(timeout: 3) {
        start += "Confirmed with: \(confirm.label) in \(root == shortcuts ? "Shortcuts" : "SpringBoard")\n"
        confirm.tap()
        break
      }
    }
    sleep(4)
    snap("24-start-focus-result")
    start += String(shortcuts.debugDescription.suffix(3000))
    note(start)
  }

  /// Focus Status and Request an Opening run from their Shortcuts tiles.
  func test5StatusAndOpeningFromShortcuts() {
    app.launch()
    sleep(2)
    let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
    shortcuts.launch()
    sleep(2)
    let budTile = shortcuts.otherElements.matching(NSPredicate(format: "label == 'Bud'")).firstMatch
    if budTile.waitForExistence(timeout: 2), budTile.isHittable { budTile.tap() }
    else { shortcuts.staticTexts["Bud"].firstMatch.tap() }
    sleep(2)
    func tile(_ label: String) -> XCUIElement {
      shortcuts.otherElements.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    func dismiss() {
      for root in [shortcuts, springboard] where root.buttons["Done"].exists { root.buttons["Done"].tap() }
      sleep(1)
    }
    func answer(_ text: String) -> Bool {
      for root in [springboard, shortcuts] {
        let field = root.textFields.firstMatch
        if field.waitForExistence(timeout: 3) {
          field.tap()
          field.typeText(text + "\n")
          return true
        }
      }
      return false
    }
    var log = ""
    tile("Focus Status").tap()
    sleep(3)
    snap("30-focus-status-dialog")
    dismiss()
    tile("Request an Opening").tap()
    log += "asked for target: \(answer("YouTube"))\n"
    sleep(2)
    snap("31-opening-reason-prompt")
    log += "asked for reason: \(answer("just bored"))\n"
    sleep(3)
    snap("32-opening-youtube-bored")
    dismiss()
    tile("Request an Opening").tap()
    log += "TikTok target: \(answer("TikTok"))\n"
    sleep(3)
    snap("33-opening-tiktok")
    dismiss()
    note(log)
  }

  /// Exploratory: how far individual authorization and the picker get in the Simulator.
  func test4ScreenTimeAuthorizationAndPickerInSimulator() {
    app.launch()
    guard app.tabBars.buttons["Status"].waitForExistence(timeout: 10) else {
      return XCTFail("Run test1PairByLinkTodayDistractionsStatus first")
    }
    app.tabBars.buttons["Status"].tap()
    let allow = app.buttons["Allow Screen Time"].firstMatch
    if allow.waitForExistence(timeout: 3) {
      allow.tap()
      _ = confirmSystemPrompt(["Continue"], timeout: 4)
      var pressed = "not found"
      for (name, root) in [("app", app), ("springboard", springboard)] {
        let button = root.buttons["Allow with Passcode"]
        if button.waitForExistence(timeout: 5) {
          button.tap()
          pressed = name
          break
        }
      }
      sleep(3)
      snap("11-after-allow-with-passcode")
      note("'Allow with Passcode' found in: \(pressed)\n" + String(springboard.debugDescription.prefix(3000)))
    }
    sleep(2)
    app.activate()
    snap("12-status-after-authorization")
    note("Approved shown: \(app.staticTexts["Approved"].exists); Not Determined shown: \(app.staticTexts["Not Determined"].exists)")
    app.swipeUp()
    sleep(1)
    snap("13-status-enforcement-after-authorization")

    app.tabBars.buttons["Distractions"].tap()
    let choose = app.buttons["Choose distractions"]
    if choose.waitForExistence(timeout: 3), choose.isEnabled {
      choose.tap()
      sleep(4)
      snap("14-picker")
      note(String(app.debugDescription.prefix(6000)))
    } else {
      note("Choose distractions disabled: Screen Time not authorized")
    }
  }

  func test2EmergencyBrakeAndFailClosed() {
    app.launch()
    guard app.tabBars.buttons["Today"].waitForExistence(timeout: 10) else {
      return XCTFail("Run test1PairByLinkTodayDistractionsStatus first")
    }
    app.tabBars.buttons["Today"].tap()
    app.swipeUp()
    app.buttons["More"].tap()
    app.buttons["Emergency brake · 2 min, once a day"].tap()
    app.buttons["Pause everything for 2 min"].tap()
    sleep(4)
    app.swipeDown()
    sleep(1)
    snap("09-today-after-brake")
    app.tabBars.buttons["Status"].tap()
    sleep(1)
    snap("10-status-after-brake")
  }
}

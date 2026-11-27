import Darwin
import Foundation

/// The App Group container shared by the app and its Screen Time extensions.
/// Files are small JSON documents written atomically; read-modify-write cycles
/// that two processes may run at once (quick openings, refresh) hold a file lock.
enum SharedStore {
  static let appGroup = "group.dev.bud.app.ios"

  static let plan = "plan.json"
  static let openings = "openings.json"
  static let selections = "selections.json"
  static let resolved = "resolved-apps.json"
  static let applied = "applied.json"
  static let events = "events.json"
  static let snapshot = "snapshot.json"

  static var folder: URL {
    if let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) {
      return group
    }
    // Unit tests run without the App Group entitlement.
    let fallback = FileManager.default.temporaryDirectory.appendingPathComponent("bud-shared", isDirectory: true)
    try? FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
    return fallback
  }
  static var hasAppGroup: Bool {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) != nil
  }

  static func read<T: Decodable>(_ name: String, as type: T.Type) -> T? {
    guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)) else { return nil }
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .secondsSince1970
    return try? decoder.decode(type, from: data)
  }
  static func write<T: Encodable>(_ value: T, _ name: String) throws {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .secondsSince1970
    let url = folder.appendingPathComponent(name)
    try encoder.encode(value).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
  static func remove(_ name: String) {
    try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
  }

  /// Serializes read-modify-write cycles across the app and extension processes.
  static func withLock<T>(_ body: () throws -> T) rethrows -> T {
    let descriptor = Darwin.open(folder.appendingPathComponent(".lock").path, O_CREAT | O_RDWR, 0o600)
    if descriptor >= 0 { flock(descriptor, LOCK_EX) }
    defer {
      if descriptor >= 0 {
        flock(descriptor, LOCK_UN)
        Darwin.close(descriptor)
      }
    }
    return try body()
  }

  // MARK: Diagnostics

  struct Event: Codable, Equatable {
    var at: Date
    var by: String
    var text: String
  }
  /// Keeps the last 60 events for the Status screen; never sent to the server.
  static func log(_ by: String, _ text: String, at: Date = Date()) {
    var list = read(events, as: [Event].self) ?? []
    list.append(Event(at: at, by: by, text: text))
    try? write(Array(list.suffix(60)), events)
  }
}

/// What was last written to the Screen Time store, and by whom.
struct AppliedState: Codable, Equatable {
  var version: Int
  var at: Date
  var evaluatedFor: Date
  var by: String
  var restricted: [String]
  var opened: [String]
  var scheduled: Int
  var nextChangeAt: Date?
  var scheduleError: String?
}

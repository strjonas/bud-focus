import Foundation

enum NativeMessage {
  static let maxBytes = 1_048_576
  static func state(_ snapshot: Snapshot?, status: String, server: String?) throws -> Data {
    let data = try JSONSerialization.data(withJSONObject: [
      "type": "state",
      "state": try snapshot.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull(),
      "status": status, "server": server as Any? ?? NSNull(),
    ])
    if data.count <= maxBytes { return data }
    // Chrome caps native-host messages at 1 MiB. Never silently drop the
    // update or send a truncated policy; retain Chrome's installed cache and
    // make the failed installation visible without acknowledging it.
    return try JSONSerialization.data(withJSONObject: [
      "type": "state", "state": NSNull(), "server": server as Any? ?? NSNull(),
      "status": "Chrome could not install this schedule: its message is too large. Cached website blocks still apply. Reduce planned intervals or targets, then sync.",
    ])
  }
}

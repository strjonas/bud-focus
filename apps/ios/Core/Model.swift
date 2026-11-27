import Foundation

// The device API's shapes (apps/server/user-state.ts deviceState, packages/core/policy.ts).
// Optional fields tolerate older and newer servers; unknown keys are ignored.

struct Rule: Codable, Equatable, Hashable {
  var kind: String
  var domain: String?
  var pathPrefix: String?
  var includeSubdomains: Bool?
  var packageId: String?
  var feature: String?
  var bundleId: String?
  /// `ios_selection` (proposed): the name of a picker selection kept on the iPhone.
  var alias: String?
  var quick: Quick?
}
/// Quick open: the target may be opened for `minutes`, then cools down.
struct Quick: Codable, Equatable, Hashable {
  var minutes: Int
  var cooldown: Int
}
struct FocusPause: Codable, Equatable {
  var id: String
  var startsAt: String
  var endsAt: String
  var reason: String
  var source: String
  var rules: [Rule]?
}
struct FocusSession: Codable, Equatable {
  var id: String
  var profileId: String
  var startsAt: String
  var endsAt: String
  var timeZone: String
  var deviceIds: [String]
  var idempotencyKey: String
  var createdAt: String
  var locked: Bool
  var rules: [Rule]
  var profileName: String?
  var goal: String?
  var revision: Int?
  var status: String?
  var pauses: [FocusPause]?
  var updatedAt: String?
  var seriesId: String?
  var tag: String?
}
struct Allowance: Codable, Equatable {
  var pauseAvailable: Bool
  var endAvailable: Bool
  var pauseResetsAt: String?
  var endResetsAt: String?
}
/// A server profile: named targets the owner or an assistant saved.
struct ServerProfile: Codable, Equatable {
  var id: String
  var name: String
  var rules: [Rule]
}
struct Snapshot: Codable {
  var version: Int
  var serverTime: String
  var deviceId: String
  var sessions: [FocusSession]
  var policyVersion: Int?
  /// Block-screen style tokens (background, ink, accent, font, motif, message).
  var blockScreen: [String: String]?
  var allowance: Allowance?
  var profiles: [ServerProfile]?
}
struct Failure: LocalizedError, Equatable {
  var text: String
  init(_ text: String) { self.text = text }
  var errorDescription: String? { text }
}

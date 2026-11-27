import Foundation

/// What the system-wide website filter needs: domain rules with their own
/// time windows and exceptions, so the extension decides locally at the time
/// of each connection. Website sections (web_path) cannot be seen in encrypted
/// traffic and stay with the Chrome extension.
public struct FilterDomain: Codable, Equatable, Hashable, Sendable {
  public var domain: String
  public var includeSubdomains: Bool
  public init(domain: String, includeSubdomains: Bool) {
    self.domain = domain.lowercased()
    self.includeSubdomains = includeSubdomains
  }
  public func matches(_ host: String) -> Bool {
    let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
    return host == domain || (includeSubdomains && host.hasSuffix("." + domain))
  }
}
public struct FilterPause: Codable, Equatable, Sendable {
  public var start: Date
  public var end: Date
  /// nil pauses every domain of the session.
  public var domains: [FilterDomain]?
  public init(start: Date, end: Date, domains: [FilterDomain]?) {
    self.start = start
    self.end = end
    self.domains = domains
  }
}
public struct FilterSession: Codable, Equatable, Sendable {
  public var start: Date
  public var end: Date
  public var domains: [FilterDomain]
  public var pauses: [FilterPause]
  public init(start: Date, end: Date, domains: [FilterDomain], pauses: [FilterPause]) {
    self.start = start
    self.end = end
    self.domains = domains
    self.pauses = pauses
  }
}
public struct FilterPlan: Codable, Equatable, Sendable {
  public static let configurationKey = "plan"
  public var version: Int
  public var sessions: [FilterSession]
  public init(version: Int, sessions: [FilterSession]) {
    self.version = version
    self.sessions = sessions
  }
  /// Domains blocked at a moment, after timed exceptions.
  public func domains(at now: Date) -> [FilterDomain] {
    var result: [FilterDomain] = []
    for s in sessions where s.start <= now && now < s.end {
      let open = s.pauses.filter { $0.start <= now && now < $0.end }
      if open.contains(where: { $0.domains == nil }) { continue }
      let excepted = Set(open.flatMap { $0.domains ?? [] })
      result += s.domains.filter { !excepted.contains($0) }
    }
    return result
  }
  public func blocks(host: String, at now: Date) -> Bool {
    domains(at: now).contains { $0.matches(host) }
  }
  public func encoded() throws -> Data { try JSONEncoder().encode(self) }
  public static func decode(_ data: Data) -> FilterPlan? {
    try? JSONDecoder().decode(FilterPlan.self, from: data)
  }
}

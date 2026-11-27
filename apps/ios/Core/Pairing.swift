import Foundation

/// Pairing input rules shared with the Mac and Android apps: only HTTPS origins,
/// hosts may be typed without a scheme, and a `bud://pair` link only prefills
/// the form; the user confirms the server host before anything is sent.
enum Pairing {
  struct Invitation: Equatable {
    var server: String
    var code: String
  }

  /// `bud://pair?server=<https origin>&code=<code>`
  static func invitation(from url: URL, allowLocalHTTP: Bool = false) -> Invitation? {
    guard url.scheme?.lowercased() == "bud", url.host?.lowercased() == "pair",
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let server = items.first(where: { $0.name == "server" })?.value,
      let code = items.first(where: { $0.name == "code" })?.value,
      server.contains("://"), let origin = origin(server, allowLocalHTTP: allowLocalHTTP), !code.isEmpty,
      code.count <= 100
    else { return nil }
    return Invitation(server: origin, code: code)
  }

  /// A server origin without trailing slash, or nil unless it is a plain HTTPS
  /// origin. `allowLocalHTTP` exists only for simulator tests against a local server.
  static func origin(_ typed: String, allowLocalHTTP: Bool = false) -> String? {
    let trimmed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    let server = trimmed.contains("://") ? trimmed : "https://" + trimmed
    guard let url = URL(string: server), let host = url.host, !host.isEmpty, url.user == nil,
      url.password == nil, url.query == nil, url.fragment == nil, url.path == "" || url.path == "/"
    else { return nil }
    let local = ["localhost", "127.0.0.1"].contains(host)
    guard url.scheme == "https" || (allowLocalHTTP && local && url.scheme == "http") else { return nil }
    return server.hasSuffix("/") ? String(server.dropLast()) : server
  }

  /// The dashboard's code alphabet ignores case, spaces and dashes.
  static func normalize(code: String) -> String {
    code.uppercased().filter { !$0.isWhitespace && $0 != "-" }
  }
}

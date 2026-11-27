import Foundation

/// Something this iPhone can restrict with Screen Time.
struct IOSTarget: Codable, Hashable, Comparable {
  enum Kind: String, Codable { case app, domain, selection }
  var kind: Kind
  /// Bundle id, domain, or selection alias.
  var value: String

  static func app(_ bundle: String) -> IOSTarget { IOSTarget(kind: .app, value: bundle) }
  static func domain(_ domain: String) -> IOSTarget { IOSTarget(kind: .domain, value: domain) }
  static func selection(_ alias: String) -> IOSTarget { IOSTarget(kind: .selection, value: alias) }

  /// The server's target string (proposed `ios:` and `ios-selection:` forms).
  var key: String {
    switch kind {
    case .app: return "ios:" + value
    case .domain: return value
    case .selection: return "ios-selection:" + value
    }
  }
  static func < (a: IOSTarget, b: IOSTarget) -> Bool { a.key < b.key }
}

enum Targets {
  /// Well-known sites whose phone app is the main surface. A whole-site rule
  /// (never a path rule) also restricts these apps by bundle id. Bundle ids are
  /// public App Store metadata; confirm each on a device before relying on it.
  static let appsForSites: [String: [String]] = [
    "tiktok.com": ["com.zhiliaoapp.musically"],
    "instagram.com": ["com.burbn.instagram"],
    "youtube.com": ["com.google.ios.youtube"],
    "facebook.com": ["com.facebook.Facebook"],
    "x.com": ["com.atebits.Tweetie2"],
    "twitter.com": ["com.atebits.Tweetie2"],
    "reddit.com": ["com.reddit.Reddit"],
    "snapchat.com": ["com.toyopagroup.picaboo"],
    "threads.net": ["com.burbn.barcelona"],
    "threads.com": ["com.burbn.barcelona"],
    "netflix.com": ["com.netflix.Netflix"],
    "twitch.tv": ["tv.twitch"],
  ]
  static let appNames: [String: String] = [
    "com.zhiliaoapp.musically": "TikTok", "com.burbn.instagram": "Instagram",
    "com.google.ios.youtube": "YouTube", "com.facebook.Facebook": "Facebook",
    "com.atebits.Tweetie2": "X", "com.reddit.Reddit": "Reddit",
    "com.toyopagroup.picaboo": "Snapchat", "com.burbn.barcelona": "Threads",
    "com.netflix.Netflix": "Netflix", "tv.twitch": "Twitch",
  ]

  enum Mapping: Equatable {
    /// Enforced here, by these Screen Time targets.
    case enforced([IOSTarget])
    /// Meant for this iPhone but not enforceable with Screen Time.
    case unsupported(String)
    /// Another platform's rule (Android app, Mac app); other devices enforce it.
    case otherPlatform
  }

  /// How one server rule becomes Screen Time targets. `aliases` are the picker
  /// selections set up on this iPhone.
  static func map(_ rule: Rule, aliases: Set<String>) -> Mapping {
    switch rule.kind {
    case "web_domain":
      guard let domain = rule.domain else { return .unsupported("website without a domain") }
      return .enforced([.domain(domain)] + (appsForSites[domain] ?? []).map(IOSTarget.app))
    case "web_path":
      return .unsupported(format(rule) + " (iOS restricts whole sites, not sections)")
    case "android_feature":
      return .unsupported(format(rule) + " (iOS cannot block one feature inside an app)")
    case "ios_app":
      guard let bundle = rule.bundleId else { return .unsupported("iPhone app without a bundle id") }
      return .enforced([.app(bundle)])
    case "ios_selection":
      guard let alias = rule.alias, aliases.contains(alias) else {
        return .unsupported(format(rule) + " (not chosen on this iPhone yet)")
      }
      return .enforced([.selection(alias)])
    case "android_app", "mac_app":
      return .otherPlatform
    default:
      return .unsupported(rule.kind + " (unknown to this version of Bud for iPhone)")
    }
  }

  /// Server target strings, as in packages/core/schedule.ts plus the iOS proposals.
  static func format(_ rule: Rule) -> String {
    switch rule.kind {
    case "web_domain": return rule.domain ?? "?"
    case "web_path": return (rule.domain ?? "?") + (rule.pathPrefix ?? "")
    case "android_app": return "android:" + (rule.packageId ?? "?")
    case "mac_app": return "mac:" + (rule.bundleId ?? "?")
    case "android_feature": return "instagram-reels"
    case "ios_app": return "ios:" + (rule.bundleId ?? "?")
    case "ios_selection": return "ios-selection:" + (rule.alias ?? "?")
    default: return rule.kind
    }
  }

  /// Parses the proposed iOS target strings; websites follow the shared parser.
  static func parse(_ value: String) -> Rule? {
    let v = value.trimmingCharacters(in: .whitespaces)
    if v.lowercased().hasPrefix("ios-selection:") {
      let alias = String(v.dropFirst("ios-selection:".count))
      return Policy.validAlias(alias) ? Rule(kind: "ios_selection", alias: alias) : nil
    }
    if v.lowercased().hasPrefix("ios:") {
      let bundle = String(v.dropFirst(4))
      return Policy.validBundleId(bundle) ? Rule(kind: "ios_app", bundleId: bundle) : nil
    }
    return nil
  }

  /// Lowercase slug for a selection's display name: "Distractions on iPhone" → "distractions-on-iphone".
  static func alias(for name: String) -> String {
    let slug = name.lowercased().folding(options: .diacriticInsensitive, locale: nil)
      .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
      .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    let short = String(slug.prefix(40)).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    return short.isEmpty ? "selection" : short
  }
}

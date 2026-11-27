import Foundation

/// Reads the server name (SNI) from the start of a TLS connection: the one
/// part of an encrypted web request that names the site. Returns nil for
/// anything that is not a complete-enough ClientHello.
public enum ServerName {
  public static func fromClientHello(_ data: Data) -> String? {
    let b = [UInt8](data)
    var i = 0
    func byte() -> Int? {
      guard i < b.count else { return nil }
      defer { i += 1 }
      return Int(b[i])
    }
    func number(_ size: Int) -> Int? {
      var value = 0
      for _ in 0..<size {
        guard let next = byte() else { return nil }
        value = value << 8 | next
      }
      return value
    }
    func skip(_ count: Int) -> Bool {
      guard count >= 0, i + count <= b.count else { return false }
      i += count
      return true
    }
    // Record header: handshake (22), version, length.
    guard byte() == 22, skip(2), number(2) != nil else { return nil }
    // Handshake header: ClientHello (1), 24-bit length.
    guard byte() == 1, number(3) != nil else { return nil }
    // Version and random.
    guard skip(2 + 32) else { return nil }
    guard let session = byte(), skip(session) else { return nil }
    guard let ciphers = number(2), skip(ciphers) else { return nil }
    guard let compression = byte(), skip(compression) else { return nil }
    guard let extensionsLength = number(2) else { return nil }
    let end = min(b.count, i + extensionsLength)
    while i + 4 <= end {
      guard let type = number(2), let length = number(2) else { return nil }
      if type == 0 {
        // server_name: list length, then entries of (type, length, name).
        guard number(2) != nil, byte() == 0, let nameLength = number(2), nameLength > 0,
          i + nameLength <= b.count
        else { return nil }
        let name = String(decoding: b[i..<(i + nameLength)], as: UTF8.self)
        guard name.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" }) else {
          return nil
        }
        return name.lowercased()
      }
      guard skip(length) else { return nil }
    }
    return nil
  }
}

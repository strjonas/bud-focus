import SwiftUI

/// Pair by a `bud://pair` link (QR code or "Pair this phone") or by typing the
/// server host and code. Any website can open such a link, so the host is
/// always shown for confirmation and nothing is sent until the user taps Pair.
struct PairView: View {
  @EnvironmentObject var engine: Engine
  @State private var server = ""
  @State private var code = ""
  @State private var name = "iPhone"
  @State private var error: String?
  @State private var working = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        Text("Pair this iPhone").font(Theme.heading(32))
        if let invitation = engine.invitation {
          Card {
            Text("Pair with \(URL(string: invitation.server)?.host ?? invitation.server)?")
              .font(Theme.heading(20, style: .title3))
            Text("Only continue if you just created this code in your own Bud dashboard or asked your assistant to set up this iPhone.")
              .font(Theme.text(14)).foregroundStyle(Theme.muted)
            field("Device name", text: $name)
            Button(working ? "Pairing…" : "Pair") {
              submit(server: invitation.server, code: invitation.code)
            }
            .buttonStyle(PrimaryButtonStyle()).disabled(working)
            Button("Not now") { engine.invitation = nil }.buttonStyle(QuietButtonStyle())
          }
        } else {
          Text("Create a pairing code under Devices in your Bud dashboard, or ask your assistant to set up this iPhone. Then type the server and code here, or open the pairing link on this iPhone.")
            .font(Theme.text(15)).foregroundStyle(Theme.muted)
          Card {
            field("Server, e.g. bud.example.workers.dev", text: $server)
              .textContentType(.URL).keyboardType(.URL)
            field("Pairing code", text: $code)
            field("Device name", text: $name)
            Button(working ? "Pairing…" : "Pair") { submit(server: server, code: code) }
              .buttonStyle(PrimaryButtonStyle())
              .disabled(working || server.isEmpty || code.count < 8)
          }
        }
        if let error {
          Text(error).font(Theme.text(14)).foregroundStyle(Theme.warn)
        }
        Text("Bud keeps the device key in this iPhone's Keychain and talks only to the HTTPS server you pair with.")
          .font(Theme.text(13)).foregroundStyle(Theme.faint)
      }
      .padding(20)
    }
    .background(Theme.paper.ignoresSafeArea())
  }

  private func field(_ title: String, text: Binding<String>) -> some View {
    TextField(title, text: text)
      .font(Theme.text(16))
      .autocorrectionDisabled()
      .textInputAutocapitalization(.never)
      .padding(12)
      .background(Theme.paper, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }

  private func submit(server: String, code: String) {
    working = true
    error = nil
    Task {
      do { try await engine.pair(server: server, code: code, name: name) } catch {
        self.error = error.localizedDescription
      }
      working = false
    }
  }
}

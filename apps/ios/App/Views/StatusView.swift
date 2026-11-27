import SwiftUI

/// What is installed and what iOS allows, stated plainly: permissions, the
/// last sync and receipt, the registered boundaries and recent events.
struct StatusView: View {
  @EnvironmentObject var engine: Engine
  @State private var confirmUnpair = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        Text("Status").font(Theme.heading(32))
        Card {
          row("Server", engine.host ?? "Not paired")
          row("Sync", engine.syncing ? "Syncing…" : engine.status)
          row("Installed version", engine.snapshot.map { "\($0.version)" } ?? "none")
          HStack {
            Button("Sync now") { Task { await engine.sync(reason: "status") } }.buttonStyle(QuietButtonStyle())
            if engine.credential != nil {
              Button("Unpair") { confirmUnpair = true }.buttonStyle(QuietButtonStyle())
            }
          }
        }
        Card {
          Text("Screen Time").font(Theme.heading(20, style: .title3))
          row("Permission", "\(engine.authorization)")
          if !engine.authorized {
            Button("Allow Screen Time") { Task { await engine.requestAuthorization() } }
              .buttonStyle(PrimaryButtonStyle())
          }
          row("Background refresh", UIApplication.shared.backgroundRefreshStatus == .available ? "on" : "off")
          Text("Without Screen Time permission nothing is blocked here. Turning it off in Settings ends Bud's blocking on this iPhone.")
            .font(Theme.text(13)).foregroundStyle(Theme.muted)
        }
        Card {
          Text("Enforcement").font(Theme.heading(20, style: .title3))
          if let applied = engine.applied {
            row("Applied", "\(Theme.clock(applied.at)) by \(applied.by)")
            row(
              engine.authorized ? "Restricting" : "Planned now (not enforced without Screen Time)",
              applied.restricted.isEmpty ? "nothing" : applied.restricted.joined(separator: ", "))
            if !applied.opened.isEmpty { row("Open", applied.opened.joined(separator: ", ")) }
            row("Boundaries registered", "\(applied.scheduled)")
            row("Next change", applied.nextChangeAt.map { TodayView.when($0, now: Date()) } ?? "none")
            if let error = applied.scheduleError {
              Text(error).font(Theme.text(13)).foregroundStyle(Theme.warn)
            }
          } else {
            Text("Nothing applied yet.").font(Theme.text(14)).foregroundStyle(Theme.muted)
          }
          if !engine.plan.unsupported.isEmpty {
            row("Not on iPhone", engine.plan.unsupported.joined(separator: "; "))
          }
        }
        Card {
          Text("Recent events").font(Theme.heading(20, style: .title3))
          ForEach(Array(engine.events.prefix(15).enumerated()), id: \.offset) { _, event in
            VStack(alignment: .leading, spacing: 2) {
              Text("\(event.at.formatted(date: .omitted, time: .standard)) · \(event.by)")
                .font(Theme.time(12)).foregroundStyle(Theme.muted)
              Text(event.text).font(Theme.text(13))
            }
          }
        }
      }
      .padding(20)
    }
    .background(Theme.paper.ignoresSafeArea())
    .refreshable { await engine.sync(reason: "pull") }
    .confirmationDialog("Unpair this iPhone?", isPresented: $confirmUnpair, titleVisibility: .visible) {
      Button("Unpair", role: .destructive) { engine.unpair() }
    } message: {
      Text("Blocks already installed keep running until they end. Revoke the device in your dashboard as well.")
    }
  }

  private func row(_ label: String, _ value: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(label).font(Theme.text(12)).foregroundStyle(Theme.muted)
      Text(value).font(Theme.text(15)).foregroundStyle(Theme.ink).textSelection(.enabled)
    }
  }
}

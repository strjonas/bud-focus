import SwiftUI
import UIKit

/// Silent push is a stub: the server sends no APNs hint yet (see README). When
/// it does, a delivered notification only triggers the authenticated fetch.
final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(
    _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    SharedStore.log("push", "Silent push received")
    Task {
      await BudApp.engine.sync(reason: "push")
      completionHandler(.newData)
    }
  }
}

@main
struct BudApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) var delegate
  @MainActor static let engine = Engine()
  @StateObject private var engine = BudApp.engine
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      Root()
        .environmentObject(engine)
        .tint(Theme.night)
        .onOpenURL { url in
          // Links only prefill; the user confirms the host in PairView.
          guard let invitation = Pairing.invitation(from: url, allowLocalHTTP: Engine.allowLocalHTTP) else { return }
          if engine.credential == nil { engine.invitation = invitation }
          else { engine.status = "Already paired with \(engine.host ?? "a server"). The link was ignored." }
        }
    }
    .onChange(of: phase) { _, now in
      if now == .active { Task { await engine.sync(reason: "foreground") } }
      if now == .background { engine.scheduleRefresh() }
    }
    .backgroundTask(.appRefresh(Engine.refreshTask)) {
      await BudApp.engine.sync(reason: "background refresh")
    }
  }
}

struct Root: View {
  @EnvironmentObject var engine: Engine
  var body: some View {
    // Unpaired: blocks installed earlier keep running from the shared plan.
    if engine.credential == nil || engine.invitation != nil {
      PairView()
    } else {
      TabView {
        TodayView().tabItem { Label("Today", systemImage: "sun.horizon") }
        DistractionsView().tabItem { Label("Distractions", systemImage: "square.grid.2x2") }
        StatusView().tabItem { Label("Status", systemImage: "checkmark.shield") }
      }
    }
  }
}

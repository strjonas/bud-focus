import BudFilterCore
import Foundation
import Network
import NetworkExtension

/// Blocks Bud's website rules in every browser and app on this Mac. The Bud
/// app hands over a FilterPlan through the filter configuration; decisions use
/// the plan's own time windows, so blocks start, pause and end on time even
/// if the app is not running. Only connections are judged, never content.
final class FilterDataProvider: NEFilterDataProvider {
  private var cached: (data: Data, plan: FilterPlan)?

  private func plan() -> FilterPlan? {
    guard
      let data = filterConfiguration.vendorConfiguration?[FilterPlan.configurationKey] as? Data
    else { return nil }
    if let cached, cached.data == data { return cached.plan }
    guard let decoded = FilterPlan.decode(data) else { return nil }
    cached = (data, decoded)
    return decoded
  }

  override func startFilter(completionHandler: @escaping (Error?) -> Void) {
    // Judge every new flow; the per-flow decision is cheap when nothing is blocked.
    let rule = NEFilterRule(networkRule: NENetworkRule(
      remoteNetwork: nil, remotePrefix: 0, localNetwork: nil, localPrefix: 0,
      protocol: .any, direction: .outbound), action: .filterData)
    apply(NEFilterSettings(rules: [rule], defaultAction: .allow)) { error in
      completionHandler(error)
    }
  }

  override func stopFilter(
    with reason: NEProviderStopReason, completionHandler: @escaping () -> Void
  ) { completionHandler() }

  override func handleNewFlow(_ flow: NEFilterFlow) -> NEFilterNewFlowVerdict {
    guard let socket = flow as? NEFilterSocketFlow, let plan = plan() else { return .allow() }
    let now = Date()
    let active = plan.domains(at: now)
    if active.isEmpty { return .allow() }
    let host = flow.url?.host ?? socket.remoteHostname
    if let host, !host.isEmpty {
      return active.contains(where: { $0.matches(host) }) ? .drop() : .allow()
    }
    let port = remotePort(socket)
    if socket.socketProtocol == Int32(IPPROTO_UDP) && port == "443" {
      // QUIC hides the site name; while a website block is active, browsers
      // fall back to TLS over TCP, where the name is readable.
      return .drop()
    }
    if socket.socketProtocol == Int32(IPPROTO_TCP) && port == "443" {
      return .filterDataVerdict(
        withFilterInbound: false, peekInboundBytes: 0, filterOutbound: true,
        peekOutboundBytes: 2048)
    }
    return .allow()
  }

  private func remotePort(_ socket: NEFilterSocketFlow) -> String {
    if #available(macOS 15.0, *), case .hostPort(_, let port)? = socket.remoteFlowEndpoint {
      return String(port.rawValue)
    }
    return (socket.remoteEndpoint as? NWHostEndpoint)?.port ?? ""
  }

  override func handleOutboundData(
    from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data
  ) -> NEFilterDataVerdict {
    guard offset == 0, let plan = plan(), let name = ServerName.fromClientHello(readBytes) else {
      return .allow()
    }
    return plan.blocks(host: name, at: Date()) ? .drop() : .allow()
  }
}

// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "Bud", platforms: [.macOS(.v14)], products: [
    .executable(name: "Bud", targets: ["Bud"]),
    .executable(name: "BudFilter", targets: ["BudFilter"]),
], targets: [
    .target(name: "BudFilterCore", path: "Sources/BudFilterCore"),
    .executableTarget(name: "Bud", dependencies: ["BudFilterCore"], path: "Sources/Bud"),
    // The system-wide website filter; runs only inside a Developer ID-signed app.
    .executableTarget(name: "BudFilter", dependencies: ["BudFilterCore"], path: "Sources/BudFilter"),
    .testTarget(name: "BudTests", dependencies: ["Bud"], path: "Tests/BudTests"),
    .testTarget(name: "BudFilterCoreTests", dependencies: ["BudFilterCore"], path: "Tests/BudFilterCoreTests"),
], swiftLanguageModes: [.v5])

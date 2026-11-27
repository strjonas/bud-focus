import Foundation
import NetworkExtension

// Entry point of Bud's content-filter system extension (see FilterDataProvider).
autoreleasepool { NEProvider.startSystemExtensionMode() }
dispatchMain()

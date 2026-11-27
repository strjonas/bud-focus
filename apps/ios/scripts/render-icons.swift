// Renders Bud's sprout mark (the same paths as scripts/build-macos-icon.swift)
// into the iOS asset catalogs. Run from apps/ios:
//   swift scripts/render-icons.swift
import AppKit
import Foundation

func rgb(_ v: Int) -> NSColor {
  NSColor(srgbRed: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}

/// Draws the mark into a square bitmap. `background` nil keeps it transparent.
func render(pixels: Int, background: NSColor?, stroke: NSColor, leaf: NSColor, bud: NSColor, inset: CGFloat) -> Data {
  let image = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
  let size = CGFloat(pixels)
  if let background {
    background.setFill()
    NSRect(x: 0, y: 0, width: size, height: size).fill()
  }
  // The mark's 24×28 viewBox, centred with `inset` of the canvas on each side.
  let scale = size * (1 - 2 * inset) / 28
  let mark = NSAffineTransform()
  mark.translateX(by: (size - 24 * scale) / 2, yBy: size - size * inset)
  mark.scaleX(by: scale, yBy: -scale)
  mark.concat()
  func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x, y: y) }
  func finish(_ p: NSBezierPath, _ fill: NSColor?) {
    if let fill { fill.setFill(); p.fill() }
    stroke.setStroke(); p.lineWidth = 1.4; p.lineCapStyle = .round; p.lineJoinStyle = .round; p.stroke()
  }
  let stem = NSBezierPath(); stem.move(to: point(12, 27))
  stem.curve(to: point(12, 12), controlPoint1: point(12, 22), controlPoint2: point(13, 18))
  finish(stem, nil)
  let left = NSBezierPath(); left.move(to: point(12, 21))
  left.curve(to: point(3.5, 15.5), controlPoint1: point(9, 21), controlPoint2: point(4.5, 19))
  left.curve(to: point(12, 21), controlPoint1: point(7, 15.5), controlPoint2: point(10.5, 17.5))
  left.close(); finish(left, leaf)
  let right = NSBezierPath(); right.move(to: point(12.4, 17))
  right.curve(to: point(19.8, 11.6), controlPoint1: point(15, 16.6), controlPoint2: point(19, 14.6))
  right.curve(to: point(12.4, 17), controlPoint1: point(16.6, 11.8), controlPoint2: point(13.6, 13.8))
  right.close(); finish(right, leaf)
  let budPath = NSBezierPath(); budPath.move(to: point(12, 12.5))
  budPath.curve(to: point(12, 2.5), controlPoint1: point(9.6, 10.5), controlPoint2: point(9.6, 6))
  budPath.curve(to: point(12, 12.5), controlPoint1: point(14.4, 6), controlPoint2: point(14.4, 10.5))
  budPath.close(); finish(budPath, bud)
  NSGraphicsContext.restoreGraphicsState()
  guard background != nil, let cg = image.cgImage else { return image.representation(using: .png, properties: [:])! }
  // An opaque icon carries no alpha channel.
  let opaque = CGContext(
    data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  opaque.draw(cg, in: CGRect(x: 0, y: 0, width: pixels, height: pixels))
  return NSBitmapImageRep(cgImage: opaque.makeImage()!).representation(using: .png, properties: [:])!
}

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
func write(_ data: Data, _ path: String) throws {
  let url = root.appendingPathComponent(path)
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try data.write(to: url)
}
let paper = rgb(0xECEEE9), ink = rgb(0x161B19), lime = rgb(0xD8F04A), onNight = rgb(0xEEF1FF), night = rgb(0x26345A)
// iOS masks the app icon itself; it must be opaque and full-bleed.
try write(render(pixels: 1024, background: paper, stroke: ink, leaf: paper, bud: lime, inset: 0.2),
  "App/Assets.xcassets/AppIcon.appiconset/AppIcon.png")
// The shield sits on night indigo, so the mark is drawn light.
for scale in [1, 2, 3] {
  try write(render(pixels: 60 * scale, background: nil, stroke: onNight, leaf: night, bud: lime, inset: 0.04),
    "Shield/Assets.xcassets/ShieldMark.imageset/ShieldMark@\(scale)x.png")
}
print("Rendered AppIcon.png and ShieldMark@1-3x.png")

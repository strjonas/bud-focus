// Render the existing Android Bud mark as a Mac icon. Run from the repo root:
// swift scripts/build-macos-icon.swift .local/Bud.iconset
// --flat renders the same mark for browser/store listings, without an iconset.
import AppKit
import Foundation

guard CommandLine.arguments.count >= 2 else { fatalError("Supply an output directory [--flat]") }
let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let flat = CommandLine.arguments.contains("--flat")
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
for size in (flat ? [16, 32, 48, 128, 512, 1024] : [16, 32, 128, 256, 512]) {
  for scale in (flat ? [1] : [1, 2]) {
    let pixels = size * scale
    let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
    let canvas = NSAffineTransform()
    canvas.scale(by: CGFloat(pixels) / 1024); canvas.concat()
    let paper = NSColor(srgbRed: 236/255, green: 238/255, blue: 233/255, alpha: 1)
    let ink = NSColor(srgbRed: 22/255, green: 27/255, blue: 25/255, alpha: 1)
    let lime = NSColor(srgbRed: 216/255, green: 240/255, blue: 74/255, alpha: 1)
    paper.setFill()
    NSBezierPath(roundedRect: NSRect(x: 64, y: 64, width: 896, height: 896),
      xRadius: 190, yRadius: 190).fill()
    let mark = NSAffineTransform()
    mark.translateX(by: 224, yBy: 864); mark.scaleX(by: 24, yBy: -24); mark.concat()
    func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x, y: y) }
    func finish(_ p: NSBezierPath, _ fill: NSColor?) {
      if let fill { fill.setFill(); p.fill() }
      ink.setStroke(); p.lineWidth = pixels <= 48 ? 1.8 : 1.3; p.lineCapStyle = .round; p.lineJoinStyle = .round; p.stroke()
    }
    let stem = NSBezierPath(); stem.move(to: point(12, 27))
    stem.curve(to: point(12, 12), controlPoint1: point(12, 22), controlPoint2: point(13, 18))
    finish(stem, nil)
    let left = NSBezierPath(); left.move(to: point(12, 21))
    left.curve(to: point(3.5, 15.5), controlPoint1: point(9, 21), controlPoint2: point(4.5, 19))
    left.curve(to: point(12, 21), controlPoint1: point(7, 15.5), controlPoint2: point(10.5, 17.5))
    left.close(); finish(left, paper)
    let right = NSBezierPath(); right.move(to: point(12.4, 17))
    right.curve(to: point(19.8, 11.6), controlPoint1: point(15, 16.6), controlPoint2: point(19, 14.6))
    right.curve(to: point(12.4, 17), controlPoint1: point(16.6, 11.8), controlPoint2: point(13.6, 13.8))
    right.close(); finish(right, paper)
    let bud = NSBezierPath(); bud.move(to: point(12, 12.5))
    bud.curve(to: point(12, 2.5), controlPoint1: point(9.6, 10.5), controlPoint2: point(9.6, 6))
    bud.curve(to: point(12, 12.5), controlPoint1: point(14.4, 6), controlPoint2: point(14.4, 10.5))
    bud.close(); finish(bud, lime)
    NSGraphicsContext.restoreGraphicsState()
    let name = flat ? "bud-\(size).png" : "icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"
    try image.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(name))
  }
}

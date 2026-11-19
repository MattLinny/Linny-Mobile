// Renders the Hue Relay app icon (1024 px PNG). Usage: swift make_icon.swift out.png
import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext
let space = CGColorSpaceCreateDeviceRGB()

// Tile: macOS icon grid leaves ~10% margin; continuous-ish corners.
let inset: CGFloat = 100
let tile = CGRect(x: inset, y: inset, width: size - 2 * inset, height: size - 2 * inset)
let tilePath = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 36, color: CGColor(gray: 0, alpha: 0.45))
ctx.addPath(tilePath); ctx.setFillColor(CGColor(gray: 0.08, alpha: 1)); ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(tilePath); ctx.clip()
let bg = CGGradient(colorsSpace: space, colors: [
    CGColor(red: 0.16, green: 0.17, blue: 0.20, alpha: 1), CGColor(red: 0.05, green: 0.055, blue: 0.065, alpha: 1)] as CFArray,
    locations: [0, 1])!
ctx.drawLinearGradient(bg, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.minY), options: [])

// Soft coloured glow behind the bulb.
let glowColors: [(CGFloat, CGFloat, CGFloat)] = [(1, 0.35, 0.31), (1, 0.70, 0.25), (0.20, 0.84, 0.29), (0.30, 0.62, 1), (0.75, 0.35, 0.95)]
let center = CGPoint(x: size / 2, y: size / 2 + 40)
for (i, c) in glowColors.enumerated() {
    let a = CGFloat(i) / CGFloat(glowColors.count) * 2 * .pi + 0.6
    let p = CGPoint(x: center.x + cos(a) * 120, y: center.y + sin(a) * 120)
    let g = CGGradient(colorsSpace: space, colors: [CGColor(red: c.0, green: c.1, blue: c.2, alpha: 0.42),
                                                    CGColor(red: c.0, green: c.1, blue: c.2, alpha: 0)] as CFArray,
                       locations: [0, 1])!
    ctx.drawRadialGradient(g, startCenter: p, startRadius: 0, endCenter: p, endRadius: 330, options: [])
}
// Top sheen.
let sheen = CGGradient(colorsSpace: space, colors: [CGColor(gray: 1, alpha: 0.10), CGColor(gray: 1, alpha: 0)] as CFArray,
                       locations: [0, 1])!
ctx.drawLinearGradient(sheen, start: CGPoint(x: 0, y: tile.maxY), end: CGPoint(x: 0, y: tile.midY), options: [])
ctx.restoreGState()

// Bulb glyph filled with a sweep of Hue colours.
let config = NSImage.SymbolConfiguration(pointSize: 470, weight: .regular)
let symbol = NSImage(systemSymbolName: "lightbulb.fill", accessibilityDescription: nil)!.withSymbolConfiguration(config)!
let gs = symbol.size
let glyphRect = CGRect(x: (size - gs.width) / 2, y: (size - gs.height) / 2 + 10, width: gs.width, height: gs.height)
var proposed = glyphRect
let mask = symbol.cgImage(forProposedRect: &proposed, context: nil, hints: nil)!

ctx.saveGState()
ctx.setShadow(offset: .zero, blur: 60, color: CGColor(red: 1, green: 0.85, blue: 0.6, alpha: 0.55))
ctx.beginTransparencyLayer(auxiliaryInfo: nil)
ctx.clip(to: glyphRect, mask: mask)
let sweep = CGGradient(colorsSpace: space, colors: [
    CGColor(red: 1.00, green: 0.42, blue: 0.36, alpha: 1), CGColor(red: 1.00, green: 0.76, blue: 0.32, alpha: 1),
    CGColor(red: 0.42, green: 0.90, blue: 0.48, alpha: 1), CGColor(red: 0.40, green: 0.68, blue: 1.00, alpha: 1),
    CGColor(red: 0.78, green: 0.45, blue: 1.00, alpha: 1)] as CFArray, locations: [0, 0.27, 0.5, 0.74, 1])!
ctx.drawLinearGradient(sweep, start: CGPoint(x: glyphRect.minX, y: glyphRect.maxY),
                       end: CGPoint(x: glyphRect.maxX, y: glyphRect.minY), options: [])
let inner = CGGradient(colorsSpace: space, colors: [CGColor(gray: 1, alpha: 0.35), CGColor(gray: 1, alpha: 0)] as CFArray,
                       locations: [0, 1])!
ctx.drawRadialGradient(inner, startCenter: CGPoint(x: glyphRect.midX - 40, y: glyphRect.midY + 90), startRadius: 0,
                       endCenter: CGPoint(x: glyphRect.midX - 40, y: glyphRect.midY + 90), endRadius: 220, options: [])
ctx.endTransparencyLayer()
ctx.restoreGState()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))

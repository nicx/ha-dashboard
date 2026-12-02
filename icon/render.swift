// Rendert icon.svg in PNGs fürs Home-Bildschirm-Icon: swift icon/render.swift
// (NSImage kann SVG ab macOS 14 direkt laden; keine Zusatzwerkzeuge nötig.)
import AppKit

let dir = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
let out = dir.deletingLastPathComponent().appendingPathComponent("app")
guard let svg = NSImage(contentsOf: dir.appendingPathComponent("icon.svg")) else { fatalError("icon.svg nicht lesbar") }

for size in [180, 192, 512] {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                               colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    svg.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
    NSGraphicsContext.restoreGraphicsState()
    let png = rep.representation(using: .png, properties: [:])!
    try! png.write(to: out.appendingPathComponent("icon-\(size).png"))
    print("icon-\(size).png")
}

// Draws Ding Publisher's original Shijiazhuang Metro brand icon:
// Ink Charcoal (#161512) with 103deg architectural split, Warm Paper (#EFE9DC) geometric bell,
// and Vermilion (#C2261E) upward publish arrow + bell clapper.
// Usage:
//   swift make_icon.swift out.png          (1024x1024 full-bleed for TikTok / web / favicon)
//   swift make_icon.swift out.png --dock   (1024x1024 macOS squircle tile with soft shadow)
import CoreGraphics
import ImageIO
import Foundation
import UniformTypeIdentifiers

let args = CommandLine.arguments
let outPath = args.count > 1 ? args[1] : "icon.png"
let isDock = args.contains("--dock")

let S = 1024.0
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(
  data: nil, width: Int(S), height: Int(S), bitsPerComponent: 8, bytesPerRow: 0,
  space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
)!
ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)

func col(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> CGColor {
  CGColor(colorSpace: cs, components: [r/255, g/255, b/255, a])!
}

// Palette (matches zxding.com Shijiazhuang Metro Warm Paper + Vermilion)
let ink       = col(22, 21, 18)        // #161512
let inkAlt    = col(33, 31, 26)        // #211F1A
let paper     = col(239, 233, 220)     // #EFE9DC
let paperShade = col(218, 210, 194)    // #DAD2C2
let vermilion = col(194, 38, 30)       // #C2261E
let vermHi    = col(219, 53, 44)       // #DB352C

// Flip to top-down SVG coordinate space (0,0 top-left -> 1024,1024 bottom-right)
ctx.translateBy(x: 0, y: S)
ctx.scaleBy(x: 1, y: -1)

if isDock {
  let tile = CGRect(x: 96, y: 96, width: 832, height: 832)
  let tilePath = CGPath(roundedRect: tile, cornerWidth: 186, cornerHeight: 186, transform: nil)
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: 12), blur: 26, color: col(0, 0, 0, 0.34))
  ctx.addPath(tilePath); ctx.setFillColor(ink); ctx.fillPath()
  ctx.restoreGState()
  ctx.addPath(tilePath); ctx.clip()
  // Scale inner artwork neatly into the 832px tile
  ctx.translateBy(x: 96, y: 96)
  ctx.scaleBy(x: 832.0 / S, y: 832.0 / S)
}

// 1. Background: Ink Charcoal + subtle 103deg Metro diagonal architectural plane
ctx.setFillColor(ink)
ctx.fill(CGRect(x: 0, y: 0, width: S, height: S))

let diag = CGMutablePath()
diag.move(to: CGPoint(x: 630, y: 0))
diag.addLine(to: CGPoint(x: 1024, y: 0))
diag.addLine(to: CGPoint(x: 1024, y: 1024))
diag.addLine(to: CGPoint(x: 394, y: 1024))
diag.closeSubpath()
ctx.setFillColor(inkAlt)
ctx.addPath(diag); ctx.fillPath()

// Subtle Vermilion top architectural accent rule (Metro signature bar)
ctx.setFillColor(vermilion)
ctx.fill(CGRect(x: 0, y: 0, width: S, height: 26))

// 2. Geometric Bell Silhouette in Warm Paper (#EFE9DC)
// Crown lug at top of bell
let crown = CGPath(roundedRect: CGRect(x: 470, y: 146, width: 84, height: 64), cornerWidth: 32, cornerHeight: 32, transform: nil)
ctx.setFillColor(paper)
ctx.addPath(crown); ctx.fillPath()

// Bell dome + flared skirt (clean architectural symmetry)
let bell = CGMutablePath()
bell.move(to: CGPoint(x: 512, y: 184))
// Right dome shoulder -> flared skirt
bell.addCurve(to: CGPoint(x: 734, y: 422), control1: CGPoint(x: 652, y: 184), control2: CGPoint(x: 734, y: 274))
bell.addLine(to: CGPoint(x: 744, y: 576))
bell.addCurve(to: CGPoint(x: 822, y: 696), control1: CGPoint(x: 750, y: 634), control2: CGPoint(x: 786, y: 668))
bell.addQuadCurve(to: CGPoint(x: 800, y: 736), control: CGPoint(x: 834, y: 726))
// Flat crisp bottom rim
bell.addLine(to: CGPoint(x: 224, y: 736))
bell.addQuadCurve(to: CGPoint(x: 202, y: 696), control: CGPoint(x: 190, y: 726))
bell.addCurve(to: CGPoint(x: 280, y: 576), control1: CGPoint(x: 238, y: 668), control2: CGPoint(x: 274, y: 634))
bell.addLine(to: CGPoint(x: 290, y: 422))
bell.addCurve(to: CGPoint(x: 512, y: 184), control1: CGPoint(x: 290, y: 274), control2: CGPoint(x: 372, y: 184))
bell.closeSubpath()

ctx.saveGState()
ctx.addPath(bell)
ctx.clip()
let bellGrad = CGGradient(colorsSpace: cs, colors: [paper, paperShade] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(bellGrad, start: CGPoint(x: 512, y: 184), end: CGPoint(x: 512, y: 736), options: [])
ctx.restoreGState()

// 3. Bold Vermilion Upward Publish Arrow carved cleanly in the center of the bell
let arrow = CGMutablePath()
// Shaft + bold chevron arrowhead
arrow.move(to: CGPoint(x: 512, y: 314))      // tip
arrow.addLine(to: CGPoint(x: 654, y: 470))   // right wing outer
arrow.addLine(to: CGPoint(x: 562, y: 470))   // right notch
arrow.addLine(to: CGPoint(x: 562, y: 652))   // right shaft bottom
arrow.addLine(to: CGPoint(x: 462, y: 652))   // left shaft bottom
arrow.addLine(to: CGPoint(x: 462, y: 470))   // left notch
arrow.addLine(to: CGPoint(x: 370, y: 470))   // left wing outer
arrow.closeSubpath()

ctx.saveGState()
ctx.addPath(arrow)
ctx.clip()
let arrGrad = CGGradient(colorsSpace: cs, colors: [vermHi, vermilion] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(arrGrad, start: CGPoint(x: 512, y: 314), end: CGPoint(x: 512, y: 652), options: [])
ctx.restoreGState()

// 4. Vermilion Clapper Pill beneath the bell rim (completes the bell + echoes the publish accent)
let clapper = CGMutablePath()
clapper.addArc(center: CGPoint(x: 512, y: 774), radius: 84, startAngle: 0, endAngle: .pi, clockwise: false)
clapper.closeSubpath()
ctx.setFillColor(vermilion)
ctx.addPath(clapper); ctx.fillPath()

let img = ctx.makeImage()!
let url = URL(fileURLWithPath: outPath)
let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, img, nil)
CGImageDestinationFinalize(dest)

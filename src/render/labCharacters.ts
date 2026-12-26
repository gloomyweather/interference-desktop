import type { Rect } from '../editor/geometry.ts'
import type { Lab } from '../editor/lab.ts'
import { luminance, orderedThreshold, retro16 } from './dither.ts'
import { drawAscii } from './labAscii.ts'
import { fillCell, nearestColor, sampleCell } from './labColor.ts'

function glyphTile(cell: Rect, column: number, row: number, columns: number, rows: number): Rect {
  const left = Math.ceil(column * cell.width / columns), top = Math.ceil(row * cell.height / rows)
  return {
    x: cell.x + left, y: cell.y + top,
    width: Math.ceil((column + 1) * cell.width / columns) - left,
    height: Math.ceil((row + 1) * cell.height / rows) - top,
  }
}

function brailleRenderer(width: number, height: number) {
  const threshold = orderedThreshold(true)
  const dx = width / 2, dy = height / 4
  const radius = Math.min(dx, dy) * 0.4
  // Unicode Braille dot order, read left-to-right across the four rows.
  const bits = [1, 8, 2, 16, 4, 32, 64, 128]
  const coverage = new Float32Array(width * height)
  const positions = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const col = Math.floor(x / dx), row = Math.floor(y / dy)
      // Slightly tighter spacing within a character separates neighboring glyphs.
      const cx = dx * (col + 0.5 + (col ? -0.084 : 0.084))
      const cy = dy * (row + 0.5 + 0.06 * (1.5 - row))
      const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
      coverage[y * width + x] = Math.min(1, Math.max(0, radius + 0.5 - distance))
      positions[y * width + x] = row * 2 + col
    }
  }

  const lights = new Float32Array(8)
  return (image: ImageData, cell: Rect) => {
    let mask = 0, darkest = 1
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 2; col++) {
        const sample = sampleCell(image, glyphTile(cell, col, row, 2, 4))
        if (!sample) continue
        const level = Math.min(1, Math.max(0, (luminance(...sample.rgb) - 10) / 235))
        darkest = Math.min(darkest, level)
        // Share the tone between dot density and brightness. The threshold
        // is indexed by the global dot grid, so a flat field mixes patterns.
        const dot = row * 2 + col
        const light = Math.sqrt(level)
        if (light > threshold(cell.x / dx + col, cell.y / dy + row)) {
          mask |= bits[dot]!
          lights[dot] = light
        }
      }
    }
    // At fit-to-window zoom the spaces between dots dominate the perceived
    // tone. Lift the paper in light cells and keep it dark along silhouettes.
    const paper = 10 + 164 * darkest ** 1.5
    const { data } = image
    for (let y = 0; y < height && cell.y + y < image.height; y++) {
      let i = ((cell.y + y) * image.width + cell.x) * 4
      for (let x = 0; x < width && cell.x + x < image.width; x++, i += 4) {
        if (!data[i + 3]) continue
        const pixel = y * width + x, dot = positions[pixel]!
        const ink = mask & bits[dot]! ? lights[dot]! * coverage[pixel]! : 0
        data[i] = data[i + 1] = data[i + 2] = paper + (250 - paper) * ink
      }
    }
  }
}

function blockShade(width: number, height: number, shade: number) {
  // Light, medium and dark shade (░ ▒ ▓). Measure actual coverage at odd sizes.
  const pixels = new Uint8Array(width * height)
  let count = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = Math.floor(x * Math.min(4, width) / width), py = Math.floor(y * Math.min(8, height) / height)
      const quarter = (px + 2 * py) % 4 === 0
      if (shade === 1 ? quarter : shade === 2 ? (px + py) % 2 === 0 : !quarter) {
        pixels[y * width + x] = 1
        count++
      }
    }
  }
  return { pixels, coverage: count / pixels.length }
}

function blockRenderer(width: number, height: number) {
  const shades = [1, 2, 3].map(shade => blockShade(width, height, shade))
  const levels = new Float32Array(4)
  return (image: ImageData, cell: Rect) => {
    let sum = 0, count = 0, low = 1, high = 0
    for (let index = 0; index < 4; index++) {
      const sample = sampleCell(image, glyphTile(cell, index % 2, index >> 1, 2, 2))
      levels[index] = sample ? luminance(...sample.rgb) / 255 : -1
      const tone = levels[index]!
      if (tone < 0) continue
      low = Math.min(low, tone)
      high = Math.max(high, tone)
      sum += tone
      count++
    }
    if (!count) return
    const mean = sum / count
    if (high - low > 0.12) {
      // Preserve silhouettes with the matching half or quadrant block (▘ ▚ ▀ …).
      let bright = 0, above = 0
      for (const tone of levels) {
        if (tone >= mean) {
          bright += tone
          above++
        }
      }
      const ink = gray(bright / above), paper = gray((sum - bright) / (count - above))
      for (let index = 0; index < 4; index++) {
        if (levels[index]! < 0) continue
        fillCell(image, glyphTile(cell, index % 2, index >> 1, 2, 2), levels[index]! >= mean ? ink : paper)
      }
      return
    }

    const shade = shades[mean < 0.375 ? 0 : mean < 0.625 ? 1 : 2]!
    // Keep the average intact while leaving room for the brighter shapes at edges.
    const contrast = Math.min(0.65, mean / shade.coverage, (1 - mean) / (1 - shade.coverage))
    const paper = 12 + 232 * (mean - contrast * shade.coverage)
    const ink = paper + 232 * contrast
    const { data } = image
    for (let y = 0; y < height && cell.y + y < image.height; y++) {
      let i = ((cell.y + y) * image.width + cell.x) * 4
      for (let x = 0; x < width && cell.x + x < image.width; x++, i += 4) {
        if (data[i + 3]) data[i] = data[i + 1] = data[i + 2] = shade.pixels[y * width + x] ? ink : paper
      }
    }
  }
}

function gray(tone: number) {
  return Math.round(12 + 232 * tone) * 0x010101
}

function ansi(image: ImageData, cell: Rect) {
  // The upper half block (▀) uses its foreground above and its background below.
  for (let row = 0; row < 2; row++) {
    const half = glyphTile(cell, 0, row, 1, 2)
    const sample = sampleCell(image, half)
    if (sample) fillCell(image, half, nearestColor(retro16, ...sample.rgb))
  }
}

export function drawCharacters(image: ImageData, mode: Exclude<Lab['character'], 'off'>, size: number) {
  const height = Math.max(4, Math.round(size))
  const width = Math.max(2, Math.round(size * (mode === 'ansi' ? 0.65 : 0.625)))
  if (mode === 'ascii') return drawAscii(image, width, height)
  const draw = mode === 'braille' ? brailleRenderer(width, height)
    : mode === 'blocks' ? blockRenderer(width, height) : ansi
  for (let y = 0; y < image.height; y += height) {
    for (let x = 0; x < image.width; x += width) draw(image, { x, y, width, height })
  }
}

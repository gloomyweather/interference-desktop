import { asciiGlyphs } from './asciiGlyphs.ts'
import { luminance } from './dither.ts'
import { localDetail, sampleCell } from './labColor.ts'

// Area sampling keeps the stroke weight stable even at the smallest character size.
function rasterize(bits: readonly number[], width: number, height: number) {
  const sx = 16 / width, sy = 24 / height
  const pixels = new Float32Array(width * height)
  let weight = 0
  for (let y = 0; y < height; y++) {
    const top = y * sy, bottom = (y + 1) * sy
    for (let x = 0; x < width; x++) {
      const left = x * sx, right = (x + 1) * sx
      let area = 0
      for (let j = Math.floor(top); j < bottom; j++) {
        for (let i = Math.floor(left); i < right; i++) {
          if (bits[i]! & (1 << j)) {
            area += (Math.min(i + 1, right) - Math.max(i, left)) * (Math.min(j + 1, bottom) - Math.max(j, top))
          }
        }
      }
      const coverage = area / (sx * sy)
      weight += coverage
      pixels[y * width + x] = coverage
    }
  }
  return { weight: weight / pixels.length, pixels }
}

export function drawAscii(image: ImageData, width: number, height: number) {
  const glyphs = Object.values(asciiGlyphs).map(bits => rasterize(bits, width, height))
    .sort((a, b) => a.weight - b.weight)
  const densest = glyphs[glyphs.length - 1]!
  const columns = Math.ceil(image.width / width), rows = Math.ceil(image.height / height)
  const tones = new Float32Array(columns * rows)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const color = sampleCell(image, { x: col * width, y: row * height, width, height })
      tones[row * columns + col] = color ? luminance(...color.rgb) : -1
    }
  }

  const { data } = image
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const index = row * columns + col, tone = tones[index]!
      if (tone < 0) continue
      // Restore local contrast lost by averaging over a whole character.
      const detail = localDetail(tones, columns, index)
      const level = Math.min(1, Math.max(0, (tone - 8 + 0.75 * detail) / 235))
      const target = densest.weight * level ** 0.72
      const glyph = glyphs.find(g => g.weight >= target) ?? densest
      // Compensate for jumps in coverage between adjacent symbols. Lighten the
      // paper in highlights so even the densest glyph still has visible strokes.
      const paper = 5 + 150 * level ** 2.5
      const ink = (252 - paper) * level * densest.weight / glyph.weight
      const left = col * width, top = row * height
      const right = Math.min(width, image.width - left), bottom = Math.min(height, image.height - top)
      for (let y = 0; y < bottom; y++) {
        let i = ((top + y) * image.width + left) * 4
        for (let x = 0; x < right; x++, i += 4) {
          if (!data[i + 3]) continue
          const contrast = luminance(data[i]!, data[i + 1]!, data[i + 2]!) - tone
          const value = paper + glyph.pixels[y * width + x]! * Math.max(0, ink + contrast)
          data[i] = data[i + 1] = data[i + 2] = value
        }
      }
    }
  }
}

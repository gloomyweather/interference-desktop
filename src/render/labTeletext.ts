import { writeRgb } from './labColor.ts'

export const teletextBlack = 0x06080f
const teletextWhite = 0xf9f6ef
// Broadcast colors in GRB bit order. Prefer neighboring hues over pairs
// like red and cyan that turn a neutral region into a bright checkerboard.
const palette = [teletextBlack, 0x203cce, 0xf22e2d, 0xe741c7, 0x43d664, 0x22daf3, 0xffe032, teletextWhite]
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
const colors = palette.map(color => {
  const r = color >> 16, g = (color >> 8) & 255, b = color & 255
  return { r, g, b, y: luma(r, g, b), color }
})

const pairs = colors.flatMap((a, i) => colors.flatMap((b, j) => {
  if (i >= j || (i !== 0 && j !== 7 && ![1, 2, 4].includes(i ^ j))) return []
  const r = b.r - a.r, g = b.g - a.g, blue = b.b - a.b, y = b.y - a.y
  const norm = r * r + g * g + blue * blue + 4 * y * y
  return [{ a, b, r, g, blue, y, norm }]
}))

type Sample = { r: number, g: number, b: number, y: number, weight: number, threshold: number, offset: number }

function paintMosaic(data: Uint8ClampedArray, samples: Sample[], chroma: number) {
  // The closest solid color to middle gray can be green. Keep neutral
  // characters on the black/white ramp, including slight JPEG color noise.
  if (chroma < 8) {
    for (const sample of samples) {
      writeRgb(data, sample.offset, sample.y > 255 * sample.threshold ? teletextWhite : teletextBlack)
    }
    return
  }
  // One background, one foreground and a six-bit pattern per 2 × 3 character.
  let best = Infinity, chosen = pairs[0]!, mask = 0
  for (const pair of pairs) {
    let error = 0, pattern = 0
    for (let dot = 0; dot < samples.length; dot++) {
      const sample = samples[dot]!
      const r = sample.r - pair.a.r, g = sample.g - pair.a.g, b = sample.b - pair.a.b, y = sample.y - pair.a.y
      const distance = r * r + g * g + b * b + 4 * y * y
      const projection = r * pair.r + g * pair.g + b * pair.blue + 4 * y * pair.y
      const fraction = Math.max(0, Math.min(1, projection / pair.norm))
      const foreground = fraction > sample.threshold
      if (foreground) pattern |= 1 << dot
      // Balance the error of the perceived mixture with the error of the actual chosen pixel.
      const mixed = distance + fraction * (fraction * pair.norm - 2 * projection)
      const solid = foreground ? distance + pair.norm - 2 * projection : distance
      error += sample.weight * (0.91 * mixed + 0.09 * solid)
    }
    if (error < best) {
      best = error
      chosen = pair
      mask = pattern
    }
  }
  for (let dot = 0; dot < samples.length; dot++) {
    writeRgb(data, samples[dot]!.offset, mask & (1 << dot) ? chosen.b.color : chosen.a.color)
  }
}

export function teletext({ data, width, height }: ImageData) {
  const samples: Sample[] = []
  for (let top = 0; top < height; top += 3) {
    for (let left = 0; left < width; left += 2) {
      samples.length = 0
      let maxChroma = 0
      for (let y = top; y < top + 3 && y < height; y++) {
        for (let x = left; x < left + 2 && x < width; x++) {
          const offset = (y * width + x) * 4, weight = data[offset + 3]!
          if (!weight) continue
          const r = data[offset]!, g = data[offset + 1]!, b = data[offset + 2]!
          const light = luma(r, g, b)
          const chroma = Math.max(r, g, b) - Math.min(r, g, b)
          maxChroma = Math.max(maxChroma, chroma)
          const saturated = (value: number) => Math.min(255, Math.max(0, light + 1.75 * (value - light)))
          // Both strides are coprime to 16. Even a narrow vertical or
          // horizontal band sees every threshold instead of a biased subset.
          const threshold = ((7 * x + 11 * y) % 16 + 0.5) / 16
          samples.push({
            r: saturated(r), g: saturated(g), b: saturated(b), y: light, offset, weight,
            threshold: 0.5 + (1 - 0.23 * Math.min(1, chroma / 40)) * (threshold - 0.5),
          })
        }
      }
      if (samples.length) paintMosaic(data, samples, maxChroma)
    }
  }
}

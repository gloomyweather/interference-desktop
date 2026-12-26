import { neutralAdjustments, type Adjustments, type Transfer } from './parameters.ts'

// Alpha-weighted moments in sRGB. Invisible pixels and the size of transparent
// margins must not influence the look. Keep only the statistics after analysis.
export function createAnalysis() {
  let totals = { weight: 0, red: 0, green: 0, blue: 0, light2: 0, color2: 0 }
  return {
    add(data: Uint8ClampedArray) {
      let { weight, red, green, blue, light2, color2 } = totals
      for (let i = 0; i < data.length; i += 4) {
        const w = data[i + 3]!
        if (!w) continue
        const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!
        const l = luma(r, g, b)
        weight += w
        red += w * r
        green += w * g
        blue += w * b
        light2 += w * l * l
        const dr = r - l, dg = g - l, db = b - l
        color2 += w * (dr * dr + dg * dg + db * db)
      }
      totals = { weight, red, green, blue, light2, color2 }
    },
    profile() {
      const { weight, red, green, blue, light2, color2 } = totals
      if (!weight) return
      const r = red / weight, g = green / weight, b = blue / weight
      const light = luma(r, g, b)
      const contrast = Math.sqrt(Math.max(0, light2 / weight - light ** 2))
      const color = Math.sqrt(Math.max(0, (color2 / weight -
        (r - light) ** 2 - (g - light) ** 2 - (b - light) ** 2) / 3))
      return { red: r, green: g, blue: b, light, contrast, color }
    },
  }
}

export function analyze(data: Uint8ClampedArray) {
  const analysis = createAnalysis()
  analysis.add(data)
  return analysis.profile()
}

function luma(r: number, g: number, b: number) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export type Profile = NonNullable<ReturnType<typeof analyze>>

const limit = (x: number, max: number) => Math.round(Math.max(-max, Math.min(max, x)))

// Match mean RGB and the spread of luminance and chroma separately. Regularize
// nearly flat images so a one-level fluctuation cannot dominate the output.
export function paletteTransfer(source: Profile, reference: Profile): Transfer {
  const light = Math.min(3, (reference.contrast + 8) / (source.contrast + 8))
  const color = Math.min(3, (reference.color + 4) / (source.color + 4))
  const offset = (key: 'red' | 'green' | 'blue') =>
    reference[key] - source[key] * color - source.light * (light - color)
  return { light, color, red: offset('red'), green: offset('green'), blue: offset('blue') }
}

// Unlike transfer, this recipe is independent of the current source photo.
export function fromPhoto({ red, green, blue, light, contrast, color }: Profile): Adjustments {
  return {
    ...neutralAdjustments,
    brightness: limit((light - 125) * 0.6, 55),
    contrast: limit((contrast - 58) * 1.3, 60),
    warmth: limit((red - blue) * 1.5, 85),
    tint: limit(((red + blue) / 2 - green) * 1.6, 70),
    saturation: limit((Math.hypot(color, red - light, green - light, blue - light) - 30) * 1.4, 45),
    blackAndWhite: color < 1 && Math.max(red, green, blue) - Math.min(red, green, blue) < 1,
  }
}

export function enhance(current: Adjustments, profile?: Profile): Adjustments {
  if (!profile) return current
  const { light, contrast, color, red, green, blue } = profile
  const chroma = Math.hypot(color, red - light, green - light, blue - light)
  return {
    ...current,
    brightness: limit((125 - light) * 0.55, 40),
    contrast: limit((65 - contrast) * 0.85, 32),
    vibrance: chroma > 0.5 ? limit((48 - chroma) * 0.65, 24) : 0,
    shadows: limit((105 - light) * 0.3, 18),
    highlights: limit((145 - light) * 0.3, 18),
  }
}

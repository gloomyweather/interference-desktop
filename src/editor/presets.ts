import { adjustmentKeys, identityTransfer, parameters, type Adjustments } from './parameters.ts'

export const builtIns = [
  { name: 'Golden Hour', values: { warmth: 32, tint: 6, shadows: 18, highlights: -24, vibrance: 16 } },
  { name: 'Cool Light', values: { warmth: -25, brilliance: 28, saturation: -12, whites: 10 } },
  { name: 'Soft Portrait', values: { contrast: -15, warmth: 12, brightness: 8, bloom: 14, noiseReduction: 10 } },
  { name: 'Vivid', values: { contrast: 25, vibrance: 46, clarity: 18, saturation: 8 } },
  { name: 'Faded Film', values: { blacks: 44, contrast: -12, grain: 22, warmth: 14, saturation: -26 } },
  { name: 'Silver Print', values: { blackAndWhite: true, contrast: 42, clarity: 20, grain: 12, vignette: -24 } },
  { name: 'High Key', values: { exposure: 0.35, brightness: 18, blacks: 28, shadows: 24, contrast: -20, vibrance: -9 } },
  { name: 'Tungsten Night', values: { exposure: -0.15, warmth: -38, tint: 22, shadows: -24, highlights: -35, saturation: -18, halation: 16 } },
  { name: 'Sepia Paper', values: { warmth: 85, tint: 20, saturation: -64, contrast: -17, blacks: 33, highlights: -22, grain: 17 } },
  { name: 'Chrome Slide', values: { contrast: 43, whites: 16, blacks: -16, saturation: 28, tint: -10, sharpness: 20 } },
  { name: 'Hard Flash', values: { exposure: 0.16, contrast: 52, highlights: 22, blacks: -35, saturation: -17, clarity: 34, vignette: -42 } },
  { name: 'Low Key B&W', values: { blackAndWhite: true, exposure: -0.45, contrast: 58, blacks: -36, shadows: -20, sharpness: 22 } },
] satisfies { name: string, values: Partial<Adjustments> }[]

export interface Preset {
  name: string
  values: Adjustments
}

export interface Selection extends Preset {
  kind: 'built-in' | 'custom' | 'transfer' | 'photo'
  intensity: number
}

export function interpolate(start: Adjustments, end: Adjustments, intensity: number): Adjustments {
  if (intensity <= 0) return start
  if (intensity >= 100) return end
  const mix = (a: number, b: number) => a + (b - a) * intensity / 100
  const values = { ...start }
  for (const key of adjustmentKeys) {
    values[key] = Number(mix(start[key], end[key]).toFixed(parameters[key].precision))
  }
  // Fade monochrome through effective saturation instead of flipping a switch halfway.
  if (start.blackAndWhite !== end.blackAndWhite) {
    values.blackAndWhite = false
    values.saturation = Math.round(mix(start.blackAndWhite ? -100 : start.saturation,
      end.blackAndWhite ? -100 : end.saturation))
  }
  const a = start.dithering, b = end.dithering
  if (a.enabled || b.enabled) {
    const settings = !a.enabled || (b.enabled && intensity >= 50) ? b : a
    values.dithering = { ...settings, intensity: Math.round(mix(a.enabled ? a.intensity : 0, b.enabled ? b.intensity : 0)) }
  }
  for (const key of ['transfer', 'paletteTransfer'] as const) {
    if (!start[key] && !end[key]) continue
    const x = start[key] ?? identityTransfer, y = end[key] ?? identityTransfer
    values[key] = {
      light: mix(x.light, y.light), color: mix(x.color, y.color),
      red: mix(x.red, y.red), green: mix(x.green, y.green), blue: mix(x.blue, y.blue),
    }
  }
  return values
}

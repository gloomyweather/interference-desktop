import { defaultDithering, hasDithering, sameDithering, type Dithering } from './dithering.ts'
import { labParameters } from './lab.ts'

const perspective = {
  min: -100, max: 100, step: 1, page: 10, precision: 0, unit: '%', default: 0, pixelsPerUnit: 3,
}

const amount = {
  min: -100, max: 100, step: 1, page: 10, precision: 0, unit: '%', default: 0, pixelsPerUnit: 2,
}

const tone = {
  exposure: {
    label: 'Exposure', min: -5, max: 5, step: 0.01, page: 1, precision: 2, unit: ' EV', default: 0, pixelsPerUnit: 50,
  },
  brilliance: { ...amount, label: 'Brilliance' },
  brightness: { ...amount, label: 'Brightness' },
  contrast: { ...amount, label: 'Contrast' },
  highlights: { ...amount, label: 'Highlights' },
  shadows: { ...amount, label: 'Shadows' },
  whites: { ...amount, label: 'Whites' },
  blacks: { ...amount, label: 'Blacks' },
}

const color = {
  saturation: { ...amount, label: 'Saturation' },
  vibrance: { ...amount, label: 'Vibrance' },
  warmth: { ...amount, label: 'Warmth' },
  tint: { ...amount, label: 'Tint' },
}

const detail = {
  sharpness: { ...amount, min: 0, label: 'Sharpness' },
  clarity: { ...amount, min: 0, label: 'Clarity / Structure' },
  noiseReduction: { ...amount, min: 0, label: 'Noise Reduction' },
  vignette: { ...amount, label: 'Vignette' },
  grain: { ...amount, min: 0, label: 'Grain' },
  blur: { ...amount, min: 0, label: 'Blur' },
  halation: { ...amount, min: 0, label: 'Halation' },
  bloom: { ...amount, min: 0, label: 'Bloom' },
  chromaticAberration: { ...amount, min: 0, label: 'Chromatic Aberration' },
}

const dither = {
  pixelSize: {
    label: 'Pixel Size', min: 1, max: 16, step: 1, page: 4, precision: 0, unit: ' px',
    default: defaultDithering.pixelSize, pixelsPerUnit: 8,
  },
  intensity: { ...amount, min: 0, default: defaultDithering.intensity, label: 'Intensity' },
}

export const parameters = {
  ...tone,
  ...color,
  ...detail,
  ...dither,
  ...labParameters,
  straighten: {
    label: 'Straighten', min: -45, max: 45, step: 0.1, page: 5, precision: 1, unit: '°', default: 0, pixelsPerUnit: 10,
  },
  vertical: { ...perspective, label: 'Vertical perspective' },
  horizontal: { ...perspective, label: 'Horizontal perspective' },
}

export type Parameter = keyof typeof parameters
export const toneParameters = Object.keys(tone) as (keyof typeof tone)[]
export const colorParameters = Object.keys(color) as (keyof typeof color)[]
export const detailParameters = Object.keys(detail) as (keyof typeof detail)[]
const toneAndColorKeys = [...toneParameters, ...colorParameters]
export const adjustmentKeys = [...toneAndColorKeys, ...detailParameters]
type Adjustment = typeof adjustmentKeys[number]
export interface Transfer {
  readonly light: number
  readonly color: number
  readonly red: number
  readonly green: number
  readonly blue: number
}

export const identityTransfer: Transfer = { light: 1, color: 1, red: 0, green: 0, blue: 0 }

export function sameTransfer(a = identityTransfer, b = identityTransfer) {
  return a === b || (a.light === b.light && a.color === b.color &&
    a.red === b.red && a.green === b.green && a.blue === b.blue)
}

export interface Adjustments extends Readonly<Record<Adjustment, number>> {
  readonly transfer?: Transfer
  readonly paletteTransfer?: Transfer
  readonly blackAndWhite: boolean
  readonly grainSeed: number
  readonly dithering: Dithering
}

export const neutralAdjustments: Adjustments = {
  ...Object.fromEntries(adjustmentKeys.map(key => [key, parameters[key].default])) as Record<Adjustment, number>,
  blackAndWhite: false,
  grainSeed: 0x68bc21eb,
  dithering: defaultDithering,
}

export function isAdjustment(parameter: Parameter): parameter is Adjustment {
  return Object.hasOwn(neutralAdjustments, parameter)
}

export function isDitherParameter(parameter: Parameter): parameter is keyof typeof dither {
  return Object.hasOwn(dither, parameter)
}

export function sameAdjustments(a: Adjustments, b: Adjustments) {
  return sameAdjustmentsBeforeDither(a, b) && sameDithering(a.dithering, b.dithering)
}

// Changing only the intensity leaves the blurred highlight field intact.
export function reusableGlow(current: Adjustments, last: Adjustments) {
  for (const effect of ['halation', 'bloom'] as const) {
    // Dither cell size can also change the native strip boundaries.
    if (current[effect] && sameAdjustments({ ...last, [effect]: current[effect] }, current)) return effect
  }
}

export function sameAdjustmentsBeforeDither(a: Adjustments, b: Adjustments) {
  return a === b || (a.blackAndWhite === b.blackAndWhite && a.grainSeed === b.grainSeed &&
    sameTransfer(a.transfer, b.transfer) && sameTransfer(a.paletteTransfer, b.paletteTransfer) &&
    adjustmentKeys.every(key => a[key] === b[key]))
}

export function hasToneOrColorBeyondExposure(values: Adjustments) {
  return !!(values.transfer || values.paletteTransfer) || values.blackAndWhite || toneAndColorKeys.some(key =>
    key !== 'exposure' && values[key] !== neutralAdjustments[key])
}

export function usesCropCoordinates(values: Adjustments) {
  return !!(values.vignette || values.chromaticAberration || hasDithering(values.dithering))
}

export function clamp(parameter: Parameter, value: number) {
  const { min, max } = parameters[parameter]
  return Math.max(min, Math.min(max, value))
}

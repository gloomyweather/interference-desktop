import type { Size } from './geometry.ts'

export const sortingAxes = { rows: 'Rows', columns: 'Columns' }
export const sortingKeys = { brightness: 'Brightness', hue: 'Hue', saturation: 'Saturation' }
export const quantizationModes = { off: 'Off', automatic: 'Automatic', custom: 'Custom' }
export const permutationDirections = { right: 'Right', left: 'Left', down: 'Down', up: 'Up' }
export const characterModes = {
  off: 'Off', ascii: 'ASCII Art', braille: 'Unicode Braille', blocks: 'Unicode Blocks', ansi: 'ANSI Art',
}
export const displays = {
  off: 'Off', macintosh: 'Macintosh 1-bit', gameBoy: 'Game Boy', cga: 'CGA', ega: 'EGA',
  teletext: 'Teletext', crt: 'CRT', eInk: 'E-Ink',
}

const percent = { min: 0, max: 100, step: 1, page: 10, precision: 0, unit: '%', pixelsPerUnit: 2 }
const pixels = { step: 1, page: 8, precision: 0, unit: ' px', pixelsPerUnit: 3 }

export const labParameters = {
  sortThreshold: { ...percent, label: 'Minimum Brightness', default: 0 },
  paletteSize: {
    label: 'Palette Size', min: 2, max: 16, step: 1, page: 4, precision: 0, unit: '', default: 6, pixelsPerUnit: 8,
  },
  moshAmount: { ...percent, label: 'Datamosh Strength', default: 65 },
  moshBlock: { ...pixels, label: 'Block Size', min: 4, max: 128, default: 24 },
  permutationAmount: { ...percent, label: 'Permutation Intensity', default: 60 },
  permutationSeed: {
    label: 'Random Seed', min: 0, max: 9999, step: 1, page: 100, precision: 0, unit: '',
    default: 42, pixelsPerUnit: 1,
  },
  characterSize: { ...pixels, label: 'Character Size', min: 8, max: 64, default: undefined },
  persistence: { ...percent, label: 'Phosphor Persistence', default: 0 },
}

export type LabParameter = keyof typeof labParameters
export interface Lab extends Readonly<Record<Exclude<LabParameter, 'characterSize'>, number>> {
  readonly characterSize: number | undefined
  readonly sorting: boolean
  readonly sortAxis: keyof typeof sortingAxes
  readonly sortKey: keyof typeof sortingKeys
  readonly quantization: keyof typeof quantizationModes
  readonly customColors: readonly number[]
  readonly datamosh: boolean
  readonly permutation: boolean
  readonly permutationDirection: keyof typeof permutationDirections
  readonly character: keyof typeof characterModes
  readonly display: keyof typeof displays
}

export const defaultLab: Lab = {
  ...Object.fromEntries(Object.entries(labParameters).map(([key, config]) => [key, config.default])) as Pick<Lab, LabParameter>,
  sorting: false, sortAxis: 'rows', sortKey: 'brightness',
  quantization: 'off', customColors: [0x191424, 0x684961, 0xb48f7d, 0xf2e5c4],
  datamosh: false, permutation: false, permutationDirection: 'right', character: 'off', display: 'off',
}

// Aim for about 72 character heights across the long side of the crop.
// Multiples of four keep all four Braille rows equally tall.
export function defaultCharacterSize({ width, height }: Size, scale = 1) {
  const { min, max } = labParameters.characterSize
  const size = 4 * Math.round(Math.max(width, height) / (scale * 72 * 4))
  return Math.min(max, Math.max(min, size))
}

const labKeys = (Object.keys(defaultLab) as (keyof Lab)[]).filter(key => key !== 'customColors')

export function isLabParameter(parameter: string): parameter is LabParameter {
  return Object.hasOwn(labParameters, parameter)
}

export function sameLab(a: Lab, b: Lab) {
  return a === b || (labKeys.every(key => a[key] === b[key]) &&
    (a.customColors === b.customColors || a.customColors.length === b.customColors.length &&
      a.customColors.every((color, i) => color === b.customColors[i])))
}

export function hasDatamosh(lab: Lab) {
  return lab.datamosh && lab.moshAmount > 0
}

export function hasPermutation(lab: Lab) {
  return lab.permutation && lab.permutationAmount > 0
}

export function displacesPixels(lab: Lab) {
  return lab.sorting || hasDatamosh(lab) || hasPermutation(lab)
}

export function hasLab(lab: Lab) {
  return displacesPixels(lab) || lab.quantization !== 'off' || lab.character !== 'off' || lab.display !== 'off'
}

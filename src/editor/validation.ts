import { methods, palettes } from './dithering.ts'
import { isAspect, orientedSize, type Geometry, type Size } from './geometry.ts'
import type { Edits } from './history.ts'
import {
  characterModes, displays, labParameters, permutationDirections, quantizationModes, sortingAxes, sortingKeys,
  type Lab, type LabParameter,
} from './lab.ts'
import { retouchParameters, type Ellipse, type LocalEdit, type Point, type Stroke } from './local.ts'
import { adjustmentKeys, parameters, type Adjustments, type Parameter, type Transfer } from './parameters.ts'

function validParameter(key: Parameter, value: unknown) {
  const { min, max, precision } = parameters[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max &&
    Number(value.toFixed(precision)) === value
}

function validTransfer(value?: Transfer) {
  return value === undefined || (!!value && [value.light, value.color].every(x => Number.isFinite(x) && x >= 0 && x <= 3) &&
    [value.red, value.green, value.blue].every(x => Number.isFinite(x) && Math.abs(x) <= 1024))
}

export function validAdjustments(values?: Adjustments) {
  if (!values) return false
  const { transfer, paletteTransfer, dithering: d } = values
  return adjustmentKeys.every(key => validParameter(key, values[key])) &&
    typeof values.blackAndWhite === 'boolean' && Number.isSafeInteger(values.grainSeed) &&
    !!d && typeof d.enabled === 'boolean' && typeof d.method === 'string' && Object.hasOwn(methods, d.method) &&
    typeof d.palette === 'string' && Object.hasOwn(palettes, d.palette) &&
    validParameter('pixelSize', d.pixelSize) && validParameter('intensity', d.intensity) &&
    validTransfer(transfer) && validTransfer(paletteTransfer)
}

function validGeometry(geometry: Geometry, source: Size) {
  if (!geometry || !isAspect(geometry.aspect) || typeof geometry.mirrored !== 'boolean' ||
    !Number.isInteger(geometry.turns) || geometry.turns < 0 || geometry.turns > 3 ||
    !validParameter('horizontal', geometry.horizontal) || !validParameter('vertical', geometry.vertical) ||
    !validParameter('straighten', geometry.straighten)) return false
  if (geometry.crop === undefined) return true
  if (!geometry.crop) return false
  const { x, y, width, height } = geometry.crop
  const bounds = orientedSize(source, geometry)
  return [x, y, width, height].every(Number.isInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= bounds.width && y + height <= bounds.height
}

const labKeys = Object.keys(labParameters) as LabParameter[]
function validLab(lab: Lab) {
  if (!lab) return false
  const { customColors: colors } = lab
  const option = (choices: object, key: unknown) => typeof key === 'string' && Object.hasOwn(choices, key)
  return labKeys.every(key => (key === 'characterSize' && lab[key] === undefined) || validParameter(key, lab[key])) &&
    [lab.sorting, lab.datamosh, lab.permutation].every(value => typeof value === 'boolean') &&
    option(sortingAxes, lab.sortAxis) && option(sortingKeys, lab.sortKey) && option(quantizationModes, lab.quantization) &&
    option(permutationDirections, lab.permutationDirection) && option(characterModes, lab.character) && option(displays, lab.display) &&
    Array.isArray(colors) && colors.length >= 2 && colors.length <= 16 && new Set(colors).size === colors.length &&
    Array.from(colors).every(value => Number.isInteger(value) && value >= 0 && value <= 0xffffff)
}

function validLocal(local: readonly LocalEdit[], { width, height }: Size) {
  const ids = new Set<string>()
  const point = (p: Point) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height
  const percent = (n: number) => Number.isInteger(n) && n >= 0 && n <= 100
  function stroke(value: Stroke) {
    const { min, max } = retouchParameters.diameter
    if (!value || !Number.isInteger(value.diameter) || value.diameter < min || value.diameter > max ||
      !percent(value.feather) || !Array.isArray(value.points) || !value.points.length) return false
    for (const p of value.points) if (!point(p)) return false
    return true
  }
  function area(value: Ellipse) {
    if (!value?.center || !percent(value.feather)) return false
    // Resizing from a visible corner keeps the opposite corner fixed, even
    // outside the frame. The bounds can still overlap with the centre outside.
    const overlaps = (center: number, radius: number, edge: number) =>
      Number.isFinite(center) && Number.isFinite(radius) && radius >= 0.5 &&
      center + radius >= -1e-6 && center - radius <= edge + 1e-6
    return overlaps(value.center.x, value.radiusX, width) && overlaps(value.center.y, value.radiusY, height)
  }
  if (!Array.isArray(local)) return false
  for (const edit of local) {
    if (!edit || typeof edit.id !== 'string' || !/^[1-9]\d{0,14}$/.test(edit.id) || ids.has(edit.id)) return false
    ids.add(edit.id)
    switch (edit.tool) {
      case 'brush':
        if (!validParameter('exposure', edit.exposure) || !Array.isArray(edit.strokes) || !edit.strokes.length) return false
        for (const s of edit.strokes) if (!stroke(s)) return false
        break
      case 'healing':
        if (!stroke(edit.stroke) || !point(edit.donor)) return false
        break
      case 'selective':
        if (!area(edit.area) || !validParameter('exposure', edit.exposure) ||
          !validParameter('saturation', edit.saturation) || !validParameter('blur', edit.blur)) return false
        break
      case 'redEye':
        if (!area(edit.area) || !percent(edit.strength)) return false
        break
      default: return false
    }
  }
  return true
}

export function validEdits(value: unknown, source: Size): value is Edits {
  if (!value || typeof value !== 'object') return false
  const edits = value as Edits
  return validAdjustments(edits.adjustments) && validGeometry(edits.geometry, source) &&
    validLab(edits.lab) && validLocal(edits.local, source)
}

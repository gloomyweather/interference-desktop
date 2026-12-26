import { parameters } from './parameters.ts'

export const retouchParameters = {
  diameter: { label: 'Brush Size', min: 1, max: 512, step: 1, page: 10,
    default: 24, precision: 0, unit: ' px', pixelsPerUnit: 1 },
  feather: { ...parameters.blur, label: 'Feather', default: 50 },
  exposure: parameters.exposure,
  saturation: parameters.saturation,
  blur: parameters.blur,
  strength: { ...parameters.blur, label: 'Strength', default: 100 },
}

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Stroke {
  readonly points: readonly Point[]
  readonly diameter: number
  readonly feather: number
}

export interface Ellipse {
  readonly center: Point
  readonly radiusX: number
  readonly radiusY: number
  readonly feather: number
}

export type LocalEdit =
  | { readonly id: string, readonly tool: 'brush', readonly strokes: readonly Stroke[], readonly exposure: number }
  | { readonly id: string, readonly tool: 'selective', readonly area: Ellipse, readonly exposure: number,
      readonly saturation: number, readonly blur: number }
  | { readonly id: string, readonly tool: 'healing', readonly stroke: Stroke, readonly donor: Point }
  | { readonly id: string, readonly tool: 'redEye', readonly area: Ellipse, readonly strength: number }

function samePoint(a: Point, b: Point) {
  return a === b || a.x === b.x && a.y === b.y
}

function sameStroke(a: Stroke, b: Stroke) {
  return a === b || a.diameter === b.diameter && a.feather === b.feather &&
    (a.points === b.points || a.points.length === b.points.length && a.points.every((point, i) => samePoint(point, b.points[i]!)))
}

function sameArea(a: Ellipse, b: Ellipse) {
  return a === b || a.radiusX === b.radiusX && a.radiusY === b.radiusY && a.feather === b.feather &&
    samePoint(a.center, b.center)
}

export function sameLocalEdit(a: LocalEdit, b: LocalEdit): boolean {
  if (a === b) return true
  if (a.id !== b.id) return false
  switch (a.tool) {
    case 'brush':
      return b.tool === 'brush' && a.exposure === b.exposure && (a.strokes === b.strokes ||
        a.strokes.length === b.strokes.length && a.strokes.every((stroke, i) => sameStroke(stroke, b.strokes[i]!)))
    case 'selective':
      return b.tool === 'selective' && a.exposure === b.exposure && a.saturation === b.saturation &&
        a.blur === b.blur && sameArea(a.area, b.area)
    case 'healing':
      return b.tool === 'healing' && samePoint(a.donor, b.donor) && sameStroke(a.stroke, b.stroke)
    case 'redEye':
      return b.tool === 'redEye' && a.strength === b.strength && sameArea(a.area, b.area)
  }
}

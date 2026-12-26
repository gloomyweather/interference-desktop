export interface Size {
  width: number
  height: number
}

export interface Rect extends Size {
  x: number
  y: number
}

export function fullFrame({ width, height }: Size): Rect {
  return { x: 0, y: 0, width, height }
}

export function sameRect(a: Rect, b: Rect) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

export const aspects = ['Free', '1:1', '4:5', '3:2', '16:9', 'Original'] as const
const transposed = { '4:5': '5:4', '3:2': '2:3', '16:9': '9:16', '5:4': '4:5', '2:3': '3:2', '9:16': '16:9' } as const
export type Aspect = typeof aspects[number] | keyof typeof transposed

export function isAspect(value: unknown): value is Aspect {
  return typeof value === 'string' && (aspects.some(aspect => aspect === value) || Object.hasOwn(transposed, value))
}

function rotateAspect(aspect: Aspect) {
  return aspect === 'Free' || aspect === 'Original' || aspect === '1:1' ? aspect : transposed[aspect]
}

export interface Geometry {
  readonly straighten: number
  readonly horizontal: number
  readonly vertical: number
  readonly aspect: Aspect
  readonly crop?: Rect
  readonly turns: number
  readonly mirrored: boolean
}

export const identity: Geometry = {
  turns: 0, mirrored: false, aspect: 'Free', straighten: 0, horizontal: 0, vertical: 0,
}

export function orientedSize({ width, height }: Size, geometry: Geometry) {
  return geometry.turns % 2 ? { width: height, height: width } : { width, height }
}

export function withCrop(geometry: Geometry, bounds: Size, rect: Rect): Geometry {
  return { ...geometry, crop: sameRect(rect, fullFrame(bounds)) ? undefined : rect }
}

export function sameProjection(a: Geometry, b: Geometry) {
  return a.turns === b.turns && a.mirrored === b.mirrored && a.straighten === b.straighten &&
    a.horizontal === b.horizontal && a.vertical === b.vertical
}

export function sameGeometry(a: Geometry, b: Geometry) {
  return a.aspect === b.aspect && sameProjection(a, b) &&
    (a.crop === b.crop || !!a.crop && !!b.crop && sameRect(a.crop, b.crop))
}

export type Transform = 'rotate' | 'flipHorizontal' | 'flipVertical'

export function transform(geometry: Geometry, bounds: Size, action: Transform): Geometry {
  const { turns, mirrored, crop } = geometry
  const right = crop ? bounds.width - crop.x - crop.width : 0
  const bottom = crop ? bounds.height - crop.y - crop.height : 0
  if (action === 'rotate') {
    return {
      ...geometry, aspect: rotateAspect(geometry.aspect), turns: (turns + 1) % 4,
      horizontal: -geometry.vertical, vertical: geometry.horizontal,
      crop: crop && { x: bottom, y: crop.x, width: crop.height, height: crop.width },
    }
  }
  // Reflect in source space before rotating. A screen reflection reverses the turn.
  const horizontal = action === 'flipHorizontal'
  return {
    ...geometry, turns: ((horizontal ? 4 : 6) - turns) % 4, mirrored: !mirrored,
    straighten: -geometry.straighten,
    horizontal: horizontal ? -geometry.horizontal : geometry.horizontal,
    vertical: horizontal ? geometry.vertical : -geometry.vertical,
    crop: crop && (horizontal ? { ...crop, x: right } : { ...crop, y: bottom }),
  }
}

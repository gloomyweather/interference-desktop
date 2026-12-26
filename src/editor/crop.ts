import { withCrop, type Geometry, type Aspect, type Rect, type Size } from './geometry.ts'

export const handles = ['top left', 'top', 'top right', 'right', 'bottom right', 'bottom', 'bottom left', 'left'] as const
export type Handle = typeof handles[number] | 'move'

function aspectRatio(aspect: Aspect, bounds: Size) {
  if (aspect === 'Free') return undefined
  if (aspect === 'Original') return bounds.width / bounds.height
  const [width, height] = aspect.split(':')
  return Number(width) / Number(height)
}

function fitRatio(ratio: number, maxWidth: number, maxHeight: number) {
  const width = Math.min(maxWidth, maxHeight * ratio)
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(width / ratio)) }
}

export function selectAspect(geometry: Geometry, bounds: Size, aspect: Aspect): Geometry {
  const ratio = aspectRatio(aspect, bounds)
  if (!ratio || aspect === geometry.aspect) return { ...geometry, aspect }
  const { width, height } = fitRatio(ratio, bounds.width, bounds.height)
  return withCrop({ ...geometry, aspect }, bounds, {
    x: Math.round((bounds.width - width) / 2), y: Math.round((bounds.height - height) / 2), width, height,
  })
}

// Use a stable integer centre for side handles. Rounding a half-pixel
// midpoint on every key repeat would gradually push the crop off centre.
function axis(start: number, length: number, limit: number, direction: number, floating: boolean) {
  if (direction < 0) {
    const end = start + length
    return { available: end, origin: (size: number) => end - size }
  }
  if (direction > 0) return { available: limit - start, origin: () => start }
  const centre = start + Math.floor(length / 2)
  return {
    available: Math.min(centre * 2 + 1, (limit - centre) * 2),
    // Both representations must reach the same limit, including an odd
    // last pixel at the edge. Keep the overlay centred until it touches it.
    origin: (size: number) => floating
      ? Math.max(0, Math.min(limit - size, start + (length - size) / 2))
      : centre - Math.floor(size / 2),
  }
}

export function dragCrop(
  rect: Rect, bounds: Size, handle: Handle, dx: number, dy: number, aspect: Aspect,
  input: 'keyboard' | 'pointer' | 'overlay' = 'pointer',
): Rect {
  const { x, y, width, height } = rect
  const floating = input === 'overlay'
  function limit(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, floating ? value : Math.round(value)))
  }
  if (handle === 'move') {
    return { x: limit(x + dx, 0, bounds.width - width), y: limit(y + dy, 0, bounds.height - height), width, height }
  }

  const ratio = aspectRatio(aspect, bounds)
  if (ratio) {
    // Anchor the opposite corner or the midpoint of the opposite edge.
    const sx = handle.includes('left') ? -1 : handle.includes('right') ? 1 : 0
    const sy = handle.includes('top') ? -1 : handle.includes('bottom') ? 1 : 0
    const horizontal = axis(x, width, bounds.width, sx, floating)
    const vertical = axis(y, height, bounds.height, sy, floating)
    const changeX = sx * dx, changeY = sy * dy
    if (!floating && !Math.round(changeX) && !Math.round(changeY)) return rect

    // Project the pointer onto the constrained diagonal. A keyboard step
    // instead specifies the exact movement along the requested axis.
    const diagonal = sx && sy && input !== 'keyboard'
    const delta = diagonal ? (changeX + changeY / ratio) / (1 + 1 / (ratio * ratio))
      : sx ? changeX : changeY * ratio
    if (floating) {
      // Grow from the actual (possibly rounded) initial frame to avoid a
      // jump at the first subpixel move on an odd-sized selection.
      const dw = limit(delta, Math.max(1 - width, (1 - height) * ratio),
        Math.min(horizontal.available - width, (vertical.available - height) * ratio))
      const w = width + dw, h = height + dw / ratio
      return { x: horizontal.origin(w), y: vertical.origin(h), width: w, height: h }
    }
    const requested = diagonal || changeX ? width + delta : (height + changeY) * ratio
    const next = fitRatio(ratio, Math.min(horizontal.available, Math.max(1, ratio, requested)), vertical.available)
    return { x: horizontal.origin(next.width), y: vertical.origin(next.height), ...next }
  }

  const left = handle.includes('left') ? limit(x + dx, 0, x + width - 1) : x
  const top = handle.includes('top') ? limit(y + dy, 0, y + height - 1) : y
  const right = handle.includes('right') ? limit(x + width + dx, x + 1, bounds.width) : x + width
  const bottom = handle.includes('bottom') ? limit(y + height + dy, y + 1, bounds.height) : y + height
  return { x: left, y: top, width: right - left, height: bottom - top }
}

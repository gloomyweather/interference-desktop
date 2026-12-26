import { sameRect, type Rect } from '../editor/geometry.ts'

export function histogram({ data }: ImageData, bins: Float64Array = new Float64Array(256), sign = 1) {
  // Count opacity in byte units. Adding and removing a translucent pixel is
  // then exactly reversible, even during long drags.
  for (let i = 0; i < data.length; i += 4) {
    const luma = (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]! + 0.5) | 0
    bins[luma]! += sign * data[i + 3]!
  }
  return bins
}

export interface SelectionHistogram {
  region: Rect
  bins: Float64Array
}

export function selectionHistogram(context: CanvasRenderingContext2D, region: Rect, previous?: SelectionHistogram) {
  const { x, y, width, height } = region
  const full = () => histogram(context.getImageData(x, y, width, height))
  if (!previous) return full()
  const old = previous.region
  if (sameRect(old, region)) return previous.bins

  const left = Math.max(x, old.x), top = Math.max(y, old.y)
  const right = Math.min(x + width, old.x + old.width), bottom = Math.min(y + height, old.y + old.height)
  // Recount directly if reading the differences would cost at least as much.
  if (right <= left || bottom <= top || 2 * (right - left) * (bottom - top) <= old.width * old.height) return full()

  const bins = previous.bins.slice()
  function strips(rect: Rect, sign: number) {
    function add(x: number, y: number, w: number, h: number) {
      if (w && h) histogram(context.getImageData(x, y, w, h), bins, sign)
    }
    // Top and bottom own the corners. The sides only span the shared rows.
    add(rect.x, rect.y, rect.width, top - rect.y)
    add(rect.x, bottom, rect.width, rect.y + rect.height - bottom)
    add(rect.x, top, left - rect.x, bottom - top)
    add(right, top, rect.x + rect.width - right, bottom - top)
  }
  strips(old, -1)
  strips(region, 1)
  return bins
}

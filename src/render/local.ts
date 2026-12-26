import { identity, orientedSize, sameProjection, type Geometry, type Rect, type Size } from '../editor/geometry.ts'
import type { Ellipse, LocalEdit, Point, Stroke } from '../editor/local.ts'
import { boxBlur } from './blur.ts'
import { exposureLevels } from './exposure.ts'
import { createProjection } from './project.ts'

type Sample = readonly [number, number, number, number]
type Sampler = (x: number, y: number) => Sample | undefined
type Mapper = (x: number, y: number) => Point
type Visit = (col: number, row: number, weight: number, sourceX: number, sourceY: number) => void

interface Coverage {
  bounds: Rect
  grid?: StrokeGrid
  weight(x: number, y: number): number
}

interface StrokeGrid {
  size: number
  cells: Map<number, Map<number, Segment[]>>
}

interface Segment {
  start: Point
  dx: number
  dy: number
  lengthSquared: number
  radius: number
  outer: number
  core: number
  width: number
}

function coveringBounds(points: readonly Point[]): Rect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const point of points) {
    left = Math.min(left, point.x)
    top = Math.min(top, point.y)
    right = Math.max(right, point.x)
    bottom = Math.max(bottom, point.y)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function intersects(a: Rect, b: Rect) {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

function featherWeight(distance: number, width: number) {
  if (distance > 1) return 0
  const t = width ? Math.min(1, (1 - distance) / width) : 1
  return t * t * (3 - 2 * t)
}

// Keep the original distance calculation near both edges so pixels at the
// feather boundary still round the same way.
const outside = 1 + 8 * Number.EPSILON
const inside = 1 - 8 * Number.EPSILON

function ellipseCoverage({ center, radiusX, radiusY, feather }: Ellipse): Coverage {
  const width = feather / 100
  const core = (1 - width) ** 2 * inside
  return {
    bounds: { x: center.x - radiusX, y: center.y - radiusY, width: radiusX * 2, height: radiusY * 2 },
    weight(x, y) {
      if (!radiusX || !radiusY) return 0
      const dx = (x - center.x) / radiusX, dy = (y - center.y) / radiusY
      const distance = dx * dx + dy * dy
      if (distance > outside) return 0
      if (distance < core) return 1
      return featherWeight(Math.hypot(dx, dy), width)
    },
  }
}

function closestParameter({ dx, dy, lengthSquared }: Segment, sx: number, sy: number) {
  return lengthSquared ? Math.min(1, Math.max(0, (sx * dx + sy * dy) / lengthSquared)) : 0
}

function segmentWeight(segments: Segment[], x: number, y: number) {
  let weight = 0
  let best = Infinity, lastRadius = 0, lastWidth = 0
  for (const segment of segments) {
    const { start, dx, dy, radius, outer, core, width } = segment
    const sx = x - start.x, sy = y - start.y
    const t = closestParameter(segment, sx, sy)
    const rx = sx - t * dx, ry = sy - t * dy
    const distance = rx * rx + ry * ry
    if (distance > outer) continue
    if (distance < core) return 1
    // Skip feathering on farther samples of the same brush. Evaluate near
    // ties explicitly so the rounded weight matches the full traversal.
    if (radius === lastRadius && width === lastWidth && distance > best) continue
    best = distance + 1
    lastRadius = radius
    lastWidth = width
    weight = Math.max(weight, featherWeight(Math.hypot(rx, ry) / radius, width))
    if (weight === 1) return weight
  }
  return weight
}

function pruneSegments(segments: Segment[], x: number, y: number, size: number) {
  // With the same diameter and feather, only the closest segment matters.
  // If a fixed point is closer than an entire segment at all four corners,
  // it stays closer throughout the cell (the difference of squared distances
  // to two fixed points is affine). Keep near ties for roundoff.
  const half = size / 2
  let nearest = Infinity, reference = segments[0]!
  for (const segment of segments) {
    const d = (x - segment.start.x) ** 2 + (y - segment.start.y) ** 2
    if (d < nearest) {
      nearest = d
      reference = segment
    }
  }
  function mayWin(segment: Segment, cx: number, cy: number) {
    const { start, dx, dy } = segment
    const sx = cx - start.x, sy = cy - start.y
    const t = closestParameter(segment, sx, sy)
    const limit = (cx - reference.start.x) ** 2 + (cy - reference.start.y) ** 2
    return (sx - t * dx) ** 2 + (sy - t * dy) ** 2 <= limit + 1
  }
  let count = 0, closest = 0
  for (const s of segments) {
    if (s.radius !== reference.radius || s.width !== reference.width ||
        mayWin(s, x - half, y - half) || mayWin(s, x + half, y - half) ||
        mayWin(s, x - half, y + half) || mayWin(s, x + half, y + half)) {
      if (s === reference) closest = count
      segments[count++] = s
    }
  }
  segments.length = count
  // Start close to the centre so neighbouring samples can exit early.
  segments[closest] = segments[0]!
  segments[0] = reference
}

function strokeCoverage(strokes: readonly Stroke[]): Coverage | undefined {
  // Small cells keep sparse strokes cheap. Increase the cell size for wide
  // brushes so a single dab never needs more than 9 × 9 entries.
  const maxDiameter = strokes.reduce((max, stroke) => Math.max(max, stroke.diameter), 0)
  const size = maxDiameter > 256 ? 64 : maxDiameter > 128 ? 32 : 16
  const cells = new Map<number, Map<number, Segment[]>>()
  const corners: Point[] = []
  for (const { points, diameter, feather } of strokes) {
    const radius = diameter / 2
    if (radius <= 0) continue
    const width = feather / 100
    const core = (radius * (1 - width)) ** 2 * inside
    const outer = radius ** 2 * outside
    for (let index = 0; index < points.length; index++) {
      if (index === 0 && points.length > 1) continue
      const start = points[Math.max(0, index - 1)]!, end = points[index]!
      const dx = end.x - start.x, dy = end.y - start.y
      const segment = { start, dx, dy, lengthSquared: dx * dx + dy * dy, radius, outer, core, width }
      const left = Math.min(start.x, end.x) - radius, right = Math.max(start.x, end.x) + radius
      const top = Math.min(start.y, end.y) - radius, bottom = Math.max(start.y, end.y) + radius
      corners.push({ x: left, y: top }, { x: right, y: bottom })
      for (let row = Math.floor(top / size); row <= Math.floor(bottom / size); row++) {
        // Only the part of the centreline within one radius of this row can
        // contribute. Keep a little slack at cell boundaries for roundoff.
        let first = left, last = right
        if (dy && dx) {
          const xAt = (y: number) => start.x + dx * Math.max(0, Math.min(1, (y - start.y) / dy))
          const a = xAt(row * size - radius - 1)
          const b = xAt((row + 1) * size + radius + 1)
          first = Math.max(left, Math.min(a, b) - radius - 1)
          last = Math.min(right, Math.max(a, b) + radius + 1)
        }
        let columns = cells.get(row)
        if (!columns) cells.set(row, columns = new Map())
        for (let col = Math.floor(first / size); col <= Math.floor(last / size); col++) {
          let segments = columns.get(col)
          if (!segments) columns.set(col, segments = [])
          segments.push(segment)
        }
      }
    }
  }
  if (!corners.length) return
  for (const [row, columns] of cells) {
    for (const [col, segments] of columns) {
      if (segments.length > 4) pruneSegments(segments, (col + 0.5) * size, (row + 0.5) * size, size)
    }
  }
  return {
    bounds: coveringBounds(corners),
    grid: { size, cells },
    weight(x, y) {
      const segments = cells.get(Math.floor(y / size))?.get(Math.floor(x / size))
      return segments ? segmentWeight(segments, x, y) : 0
    },
  }
}

function tiles(area: Rect, map: Mapper, use: (x: number, y: number, right: number, bottom: number, source: Rect) => void) {
  const tileSize = 32
  for (let y = area.y; y < area.y + area.height; y += tileSize) {
    const bottom = Math.min(y + tileSize, area.y + area.height)
    for (let x = area.x; x < area.x + area.width; x += tileSize) {
      const right = Math.min(x + tileSize, area.x + area.width)
      use(x, y, right, bottom, coveringBounds([map(x, y), map(right, y), map(x, bottom), map(right, bottom)]))
    }
  }
}

function touchesStroke({ cells, size }: StrokeGrid, source: Rect) {
  const left = Math.floor(source.x / size), right = Math.floor((source.x + source.width) / size)
  const top = Math.floor(source.y / size), bottom = Math.floor((source.y + source.height) / size)
  for (let row = top; row <= bottom; row++) {
    const columns = cells.get(row)
    if (!columns) continue
    for (let col = left; col <= right; col++) if (columns.has(col)) return true
  }
  return false
}

function scanProjected(area: Rect, coverage: Coverage, map: Mapper, use: Visit) {
  tiles(area, map, (x, y, right, bottom, source) => {
    if (!intersects(source, coverage.bounds)) return
    if (coverage.grid && !touchesStroke(coverage.grid, source)) return
    for (let row = y; row < bottom; row++) {
      for (let col = x; col < right; col++) {
        const point = map(col + 0.5, row + 0.5)
        const weight = coverage.weight(point.x, point.y)
        if (weight) use(col, row, weight, point.x, point.y)
      }
    }
  })
}

// Choose the first raster sample in the next cell. Check the same multiplication
// used to sample pixels because division can round differently at an exact edge.
function rasterEdge(edge: number, scale: number) {
  const index = Math.ceil(edge / scale - 0.5)
  if ((index + 0.5) * scale < edge) return index + 1
  if ((index - 0.5) * scale >= edge) return index - 1
  return index
}

function scanScaled(area: Rect, coverage: Coverage, xScale: number, yScale: number, use: Visit) {
  const bounds = coverage.bounds
  // Round outward. The coverage test still decides each boundary pixel.
  const left = Math.max(area.x, Math.floor(bounds.x / xScale))
  const right = Math.min(area.x + area.width, Math.ceil((bounds.x + bounds.width) / xScale))
  const top = Math.max(area.y, Math.floor(bounds.y / yScale))
  const bottom = Math.min(area.y + area.height, Math.ceil((bounds.y + bounds.height) / yScale))
  function scanBox(x: number, y: number, right: number, bottom: number, weightAt: Coverage['weight']) {
    for (let row = y; row < bottom; row++) {
      const sourceY = (row + 0.5) * yScale
      for (let col = x; col < right; col++) {
        const sourceX = (col + 0.5) * xScale
        const weight = weightAt(sourceX, sourceY)
        if (weight) use(col, row, weight, sourceX, sourceY)
      }
    }
  }
  if (!coverage.grid) {
    scanBox(left, top, right, bottom, coverage.weight)
    return
  }
  const { size, cells } = coverage.grid
  for (const [row, columns] of cells) {
    const y = Math.max(top, rasterEdge(row * size, yScale))
    const endY = Math.min(bottom, rasterEdge((row + 1) * size, yScale))
    if (y >= endY) continue
    for (const [col, segments] of columns) {
      const x = Math.max(left, rasterEdge(col * size, xScale))
      const endX = Math.min(right, rasterEdge((col + 1) * size, xScale))
      if (x >= endX) continue
      scanBox(x, y, endX, endY, (sourceX, sourceY) => segmentWeight(segments, sourceX, sourceY))
    }
  }
}

export function localSampler(pixels: ImageData, source: Size, oriented?: Geometry): Sampler {
  const raster = oriented ? orientedSize(pixels, oriented) : pixels
  const toFrame = oriented && createProjection(raster, oriented).toFrame
  const { data, width, height } = pixels
  return (x, y) => {
    if (x < 0 || y < 0 || x >= source.width || y >= source.height) return
    const px = x * raster.width / source.width, py = y * raster.height / source.height
    const point = toFrame ? toFrame(px, py) : { x: px, y: py }
    const u = Math.max(0, Math.min(width - 1, point.x - 0.5))
    const v = Math.max(0, Math.min(height - 1, point.y - 0.5))
    const col = Math.floor(u), row = Math.floor(v), fx = u - col, fy = v - row
    const a = (row * width + col) * 4
    const b = col + 1 < width ? a + 4 : a
    const c = row + 1 < height ? a + 4 * width : a
    const d = c + b - a
    const wa = data[a + 3]! * (1 - fx) * (1 - fy), wb = data[b + 3]! * fx * (1 - fy)
    const wc = data[c + 3]! * (1 - fx) * fy, wd = data[d + 3]! * fx * fy
    const alpha = wa + wb + wc + wd
    if (!alpha) return
    const channel = (offset: number) =>
      (data[a + offset]! * wa + data[b + offset]! * wb + data[c + offset]! * wc + data[d + offset]! * wd) / alpha
    return [channel(0), channel(1), channel(2), alpha]
  }
}

function healingTone(sampler: Sampler, start: Point, donor: Point, radius: number) {
  const difference = [0, 0, 0]
  let weight = 0
  for (let index = 0; index < 12; index++) {
    const angle = index * Math.PI / 6
    const x = Math.cos(angle) * radius, y = Math.sin(angle) * radius
    const a = sampler(start.x + x, start.y + y), b = sampler(donor.x + x, donor.y + y)
    if (!a || !b) continue
    const opacity = Math.min(a[3], b[3])
    weight += opacity
    for (let channel = 0; channel < 3; channel++) {
      difference[channel] = difference[channel]! + opacity * (a[channel]! - b[channel]!)
    }
  }
  return difference.map(value => weight ? value / weight : 0)
}

const clampChannel = (value: number) => Math.min(255, Math.max(0, value))

export function hasLocalPixels(edits: readonly LocalEdit[]) {
  return edits.some(edit => {
    switch (edit.tool) {
      case 'brush': return !!edit.exposure && edit.strokes.some(stroke => stroke.points.length > 0)
      case 'selective': return !!(edit.exposure || edit.saturation || edit.blur)
      case 'healing': return edit.stroke.points.length > 0
      case 'redEye': return !!edit.strength
    }
  })
}

export function localPadding(edits: readonly LocalEdit[], scale: number) {
  return edits.some(edit => edit.tool === 'selective' && edit.blur > 0) ? Math.max(1, Math.round(12 * scale)) : 0
}

export function createLocal(edits: readonly LocalEdit[], source: Size, raster: Size, geometry: Geometry, scale: number) {
  if (!hasLocalPixels(edits)) return
  const toSource = sameProjection(geometry, identity) ? undefined : createProjection(raster, geometry).toSource
  const xScale = source.width / raster.width, yScale = source.height / raster.height
  const map: Mapper = (x, y) => {
    const point = toSource?.(x, y)
    return { x: (point?.x ?? x) * xScale, y: (point?.y ?? y) * yScale }
  }
  const scan = (area: Rect, shape: Coverage, visit: Visit) => {
    if (toSource) scanProjected(area, shape, map, visit)
    else scanScaled(area, shape, xScale, yScale, visit)
  }
  const coverage = edits.flatMap(edit => {
    const shape = edit.tool === 'brush' ? strokeCoverage(edit.strokes)
      : edit.tool === 'healing' ? strokeCoverage([edit.stroke]) : ellipseCoverage(edit.area)
    return shape ? [{ edit, shape }] : []
  })
  const padding = localPadding(edits, scale)
  const repairs = coverage.filter(({ edit }) => edit.tool === 'healing' || edit.tool === 'redEye')
  const adjustments = coverage.flatMap(({ edit, shape }) => {
    if (edit.tool !== 'brush' && edit.tool !== 'selective') return []
    const saturation = edit.tool === 'selective' ? edit.saturation : 0
    if (!edit.exposure && !saturation) return []
    return [{ shape, levels: exposureLevels(edit.exposure), chroma: 1 + saturation / 100 }]
  })
  const blurs = coverage.flatMap(({ edit, shape }) =>
    edit.tool === 'selective' && edit.blur > 0 ? [{ shape, strength: edit.blur / 100 }] : [])

  function apply(pixels: ImageData, area: Rect, required: Rect, sampler?: Sampler) {
    const { data, width } = pixels
    const index = (x: number, y: number) => 4 * ((y - area.y) * width + x - area.x)
    for (const { edit, shape } of repairs) {
      if (edit.tool === 'healing' && sampler) {
        const start = edit.stroke.points[0]!
        const dx = edit.donor.x - start.x, dy = edit.donor.y - start.y
        const tone = healingTone(sampler, start, edit.donor, edit.stroke.diameter / 2)
        scan(area, shape, (x, y, weight, sourceX, sourceY) => {
          const sample = sampler(sourceX + dx, sourceY + dy)
          if (!sample) return
          const i = index(x, y)
          const blend = weight * sample[3] / 255
          for (let channel = 0; channel < 3; channel++) {
            data[i + channel] = data[i + channel]! + (clampChannel(sample[channel]! + tone[channel]!) - data[i + channel]!) * blend
          }
        })
      } else if (edit.tool === 'redEye' && edit.strength) {
        scan(area, shape, (x, y, weight) => {
          const i = index(x, y)
          const excess = data[i]! - Math.max(data[i + 1]!, data[i + 2]!)
          const chroma = Math.max(0, Math.min(1, (excess - 8) / 50))
          data[i] = data[i]! - excess * chroma * weight * edit.strength / 100
        })
      }
    }
    for (const { shape, levels, chroma } of adjustments) {
      scan(area, shape, (x, y, weight) => {
        const i = index(x, y)
        const r = levels[data[i]!]!, g = levels[data[i + 1]!]!, b = levels[data[i + 2]!]!
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        data[i] = data[i]! + (clampChannel(luma + chroma * (r - luma)) - data[i]!) * weight
        data[i + 1] = data[i + 1]! + (clampChannel(luma + chroma * (g - luma)) - data[i + 1]!) * weight
        data[i + 2] = data[i + 2]! + (clampChannel(luma + chroma * (b - luma)) - data[i + 2]!) * weight
      })
    }
    if (!blurs.length) return
    // The inverse map has no pole within the frame. Its four corners bound a tile in source space.
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    tiles(required, map, (x, y, endX, endY, source) => {
      if (!blurs.some(({ shape }) => intersects(source, shape.bounds))) return
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, endX)
      bottom = Math.max(bottom, endY)
    })
    if (left >= right || top >= bottom) return
    const region = { x: left, y: top, width: right - left, height: bottom - top }
    // Keep a single immutable blur of the locally corrected image. Masks blend into the same result in document order.
    const alpha = new Float32Array(region.width * region.height)
    const blurred = boxBlur(pixels, region, region.x - area.x, region.y - area.y, padding, alpha)
    for (const { shape, strength } of blurs) {
      scan(region, shape, (x, y, weight) => {
        const i = index(x, y)
        const j = (y - region.y) * region.width + x - region.x
        const blend = strength * weight
        const blurredAlpha = alpha[j]! * blend, originalAlpha = data[i + 3]! * (1 - blend)
        const opacity = blurredAlpha + originalAlpha
        const gain = opacity ? 1 / opacity : 0
        for (let channel = 0; channel < 3; channel++) {
          data[i + channel] = (data[i + channel]! * originalAlpha + blurred[j * 3 + channel]! * blurredAlpha) * gain
        }
        data[i + 3] = opacity
      })
    }
  }

  return { apply, padding }
}

export function copyPixels(source: ImageData, area: Rect, region: Rect) {
  const target = new ImageData(region.width, region.height)
  const x = (region.x - area.x) * 4
  const stride = source.width * 4, length = region.width * 4
  for (let row = 0; row < region.height; row++) {
    const start = (region.y - area.y + row) * stride + x
    target.data.set(source.data.subarray(start, start + length), row * length)
  }
  return target
}

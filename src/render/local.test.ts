import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fullFrame, identity, orientedSize } from '../editor/geometry.ts'
import type { LocalEdit } from '../editor/local.ts'
import { exposureLevels } from './exposure.ts'
import { createLocal, localSampler } from './local.ts'
import { createProjection } from './project.ts'

function image(width: number, height: number, get: (x: number, y: number) => readonly number[]): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(get(x, y), (y * width + x) * 4)
  }
  return { width, height, data, colorSpace: 'srgb' }
}

function rgba(pixels: ImageData, x: number, y: number) {
  const first = (y * pixels.width + x) * 4
  return Array.from(pixels.data.slice(first, first + 4))
}

test('one continuous brush mask applies exposure once despite repeated samples', () => {
  const pixels = image(96, 32, () => [96, 96, 96, 128])
  const points = [{ x: 8.5, y: 16.5 }, { x: 80.5, y: 16.5 }]
  const stroke = { points, diameter: 14, feather: 75 }
  const brush: LocalEdit = { id: 'brush', tool: 'brush', exposure: 1, strokes: [stroke] }
  const repeated: LocalEdit = { ...brush, strokes: [stroke, { ...stroke, points: [points[0]!, ...points] }] }
  const duplicate = image(96, 32, () => [96, 96, 96, 128])
  const area = fullFrame(pixels)
  createLocal([brush], area, area, identity, 1)!.apply(pixels, area, area)
  createLocal([repeated], area, area, identity, 1)!.apply(duplicate, area, area)
  assert.deepEqual(pixels.data, duplicate.data)
  assert.deepEqual(rgba(pixels, 40, 16), [133, 133, 133, 128])
  assert.ok(rgba(pixels, 40, 20)[0]! > 96 && rgba(pixels, 40, 20)[0]! < 133)
  assert.deepEqual(rgba(pixels, 40, 24), [96, 96, 96, 128])
})

test('clipped diagonals and overlapping brush segments match scalar feathering through scaled and projected frames', () => {
  const source = { width: 211, height: 141 }
  const raster = { width: 117, height: 79 }
  const strokes = [
    { points: [{ x: 28.5, y: 30.5 }, { x: 192, y: 116.25 }], diameter: 17, feather: 75 },
    { points: [{ x: 207.5, y: 8.5 }, { x: 10.5, y: 130.5 }], diameter: 3, feather: 0 },
    { points: Array.from({ length: 28 }, (_, i) => ({ x: 118 + i * 2, y: 65 + Math.sin(i / 4) * 24 })),
      diameter: 48, feather: 100 },
    { points: [{ x: 134, y: 51 }], diameter: 22, feather: 0 },
    { points: [{ x: 77.5, y: 82.5 }, { x: 86.25, y: 42.5 }], diameter: 32, feather: 0 },
    { points: [{ x: 38.5, y: 46.5 }], diameter: 8, feather: 100 },
  ] as const
  const edit: LocalEdit = { id: 'brush', tool: 'brush', exposure: 2, strokes }
  const lightened = exposureLevels(edit.exposure)[96]!
  for (const geometry of [identity, { ...identity, turns: 1, mirrored: true, vertical: 27 }]) {
    const frame = orientedSize(raster, geometry)
    const area = { x: 4, y: 6, width: frame.width - 11, height: frame.height - 20 }
    const { toSource } = createProjection(raster, geometry)
    const expected = image(area.width, area.height, (col, row) => {
      const point = toSource(area.x + col + 0.5, area.y + row + 0.5)
      const x = point.x * (source.width / raster.width), y = point.y * (source.height / raster.height)
      let weight = 0
      for (const { points, diameter, feather } of strokes) {
        for (let i = 0; i < Math.max(1, points.length - 1); i++) {
          const start = points[i]!, end = points[i + 1] ?? start
          const dx = end.x - start.x, dy = end.y - start.y
          const sx = x - start.x, sy = y - start.y
          const length = dx * dx + dy * dy
          const along = length ? Math.min(1, Math.max(0, (sx * dx + sy * dy) / length)) : 0
          const distance = Math.hypot(sx - along * dx, sy - along * dy) / (diameter / 2)
          const t = distance > 1 ? 0 : feather ? Math.min(1, (1 - distance) / (feather / 100)) : 1
          weight = Math.max(weight, t * t * (3 - 2 * t))
        }
      }
      const grey = 96 + (lightened - 96) * weight
      return [grey, grey, grey, 170]
    })
    const pixels = image(area.width, area.height, () => [96, 96, 96, 170])
    createLocal([edit], source, raster, geometry, 0.5)!.apply(pixels, area, area)
    assert.deepEqual(pixels.data, expected.data)
  }
})

test('scaled pixel centers on stroke cell boundaries are painted once across offset strips', () => {
  const source = { width: 128, height: 128 }
  const raster = { width: 127, height: 125 }
  const xScale = source.width / raster.width, yScale = source.height / raster.height
  assert.equal(63.5 * xScale, 64)
  assert.equal(62.5 * yScale, 64)
  const stroke = { points: [{ x: 64, y: 64 }], diameter: 16, feather: 100 }
  const edit: LocalEdit = { id: 'brush', tool: 'brush', exposure: 2, strokes: [stroke] }
  const lightened = exposureLevels(edit.exposure)[96]!
  const local = createLocal([edit], source, raster, identity, 0.99)!
  for (const y of [54, 62]) {
    const area = { x: 55, y, width: 17, height: 8 }
    const pixels = image(area.width, area.height, () => [96, 96, 96, 123])
    const expected = image(area.width, area.height, (col, row) => {
      const dx = (area.x + col + 0.5) * xScale - 64, dy = (y + row + 0.5) * yScale - 64
      const t = Math.max(0, 1 - Math.hypot(dx, dy) / 8)
      const grey = 96 + (lightened - 96) * (t * t * (3 - 2 * t))
      return [grey, grey, grey, 123]
    })
    local.apply(pixels, area, area)
    assert.deepEqual(pixels.data, expected.data)
  }
})

test('local blur agrees between a full frame and an offset strip with a halo', () => {
  const get = (_x: number, y: number) => y < 256 ? [220, 40, 20, 255] : [0, 0, 0, 0]
  const frame = image(72, 300, get)
  const region = { x: 24, y: 255, width: 24, height: 7 }
  const padded = { x: 12, y: 243, width: 48, height: 31 }
  const strip = image(padded.width, padded.height, (x, y) => get(x + padded.x, y + padded.y))
  const patch: LocalEdit = { id: 'blur', tool: 'selective', exposure: 0, saturation: 0, blur: 100,
    area: { center: { x: 34.5, y: 256.5 }, radiusX: 9, radiusY: 10, feather: 40 } }
  const area = fullFrame(frame)
  const local = createLocal([patch], area, area, identity, 1)!
  local.apply(frame, area, area)
  local.apply(strip, padded, region)
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      assert.deepEqual(rgba(strip, x - padded.x, y - padded.y), rgba(frame, x, y))
    }
  }
  const [r, g, b, alpha] = rgba(frame, 34, 256)
  assert.deepEqual([r, g, b], [220, 40, 20])
  assert.ok(alpha! > 0 && alpha! < 255)
  assert.deepEqual(rgba(frame, 58, 256), [0, 0, 0, 0])
})

test('Healing samples its immutable donor outside the output and preserves alpha', () => {
  const source = image(40, 24, (x, y) => {
    if (y === 10 && x === 28) return [88, 88, 88, 255]
    if (y === 10 && x === 7) return [14, 14, 14, 160]
    return x < 16 ? [120, 120, 120, 255] : [100, 100, 100, 255]
  })
  const area = { x: 1, y: 5, width: 12, height: 12 }
  const output = image(area.width, area.height, (x, y) => rgba(source, x + area.x, y + area.y))
  const edit: LocalEdit = { id: 'healing', tool: 'healing', donor: { x: 28.5, y: 10.5 },
    stroke: { points: [{ x: 7.5, y: 10.5 }], diameter: 8, feather: 30 } }
  const size = fullFrame(source)
  const local = createLocal([edit], size, size, identity, 1)!
  local.apply(output, area, area, localSampler(source, size))
  assert.deepEqual(rgba(output, 6, 5), [108, 108, 108, 160])
  assert.deepEqual(rgba(output, 0, 0), [120, 120, 120, 255])
  assert.deepEqual(rgba(source, 7, 10), [14, 14, 14, 160])
})

test('red-eye correction keeps neutral highlights and leaves adjacent red pixels alone', () => {
  const pixels = image(40, 24, (x, y) => x === 12 && y === 12 ? [232, 232, 232, 255] : [180, 39, 44, 192])
  const area = fullFrame(pixels)
  const edit: LocalEdit = { id: 'red-eye', tool: 'redEye', strength: 100,
    area: { center: { x: 12.5, y: 12.5 }, radiusX: 6, radiusY: 5, feather: 35 } }
  createLocal([edit], area, area, identity, 1)!.apply(pixels, area, area)
  assert.deepEqual(rgba(pixels, 11, 12), [44, 39, 44, 192])
  assert.deepEqual(rgba(pixels, 12, 12), [232, 232, 232, 255])
  assert.deepEqual(rgba(pixels, 22, 12), [180, 39, 44, 192])
})

test('a degenerate Selective area leaves color and alpha intact', () => {
  const pixels = image(16, 16, (x, y) => [120 + x, 80 + y, 42, 170])
  const before = pixels.data.slice()
  const area = fullFrame(pixels)
  const edit: LocalEdit = { id: 'empty', tool: 'selective', exposure: 2, saturation: -100, blur: 100,
    area: { center: { x: 8.5, y: 8.5 }, radiusX: 0, radiusY: 6, feather: 50 } }
  createLocal([edit], area, area, identity, 1)!.apply(pixels, area, area)
  assert.deepEqual(pixels.data, before)
})

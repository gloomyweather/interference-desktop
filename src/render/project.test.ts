import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identity, type Geometry } from '../editor/geometry.ts'
import { createProjection, project } from './project.ts'

function sample(x: number, y: number, changes: Partial<Geometry>, rgba = ramp) {
  const data = new Uint8ClampedArray(4)
  project({ width: 5, height: 5, data: rgba }, { width: 1, height: 1, data }, { ...identity, ...changes }, x, y)
  return [...data]
}

// Red increases towards the right and green towards the bottom.
const ramp = new Uint8ClampedArray(Array.from({ length: 25 }, (_, i) =>
  [50 * (i % 5), 50 * Math.floor(i / 5), 0, 255]).flat())

test('Straightening 45° puts the midpoints of the four sides at the corners', () => {
  const correction = { straighten: 45 }
  assert.deepEqual(sample(0, 0, correction), [0, 100, 0, 255])
  assert.deepEqual(sample(4, 0, correction), [100, 0, 0, 255])
  assert.deepEqual(sample(4, 4, correction), [200, 100, 0, 255])
  assert.deepEqual(sample(0, 4, correction), [100, 200, 0, 255])
})

test('Perspective narrows one side along the chosen axis and fixes the centre', () => {
  assert.deepEqual(sample(0, 0, { horizontal: 100 }), [7, 7, 0, 255])
  assert.deepEqual(sample(4, 0, { horizontal: 100 }), [158, 42, 0, 255])
  assert.deepEqual(sample(4, 0, { vertical: 100 }), [193, 7, 0, 255])
  assert.deepEqual(sample(4, 4, { vertical: 100 }), [158, 158, 0, 255])
  assert.deepEqual(sample(4, 4, { vertical: -100 }), [193, 193, 0, 255])
  assert.deepEqual(sample(2, 2, { horizontal: -100, vertical: 100, straighten: -45 }), [100, 100, 0, 255])
})

test('Transparent neighbours contribute no colour to a projected edge', () => {
  const edge = new Uint8ClampedArray(Array.from({ length: 25 }, (_, i) =>
    i % 5 < 3 ? [255, 0, 0, 255] : [0, 0, 255, 0]).flat())
  assert.deepEqual(sample(3, 2, { straighten: 45 }, edge), [255, 0, 0, 128])
})

test('Pointer mapping and sampling agree at pixel centres through rotation, flip and perspective', () => {
  for (const changes of [{}, { turns: 1 }, { turns: 3, mirrored: true },
    { turns: 3, mirrored: true, straighten: 11, horizontal: 72, vertical: -35 }]) {
    const geometry = { ...identity, ...changes }
    const mapping = createProjection({ width: 5, height: 5 }, geometry)
    for (const point of [{ x: 0.5, y: 0.5 }, { x: 3.5, y: 1.5 }, { x: 4.5, y: 4.5 }]) {
      const source = mapping.toSource(point.x, point.y)
      const recovered = mapping.toFrame(source.x, source.y)
      assert.ok(Math.abs(recovered.x - point.x) < 1e-10 && Math.abs(recovered.y - point.y) < 1e-10)
      const channel = (coordinate: number) => 50 * Math.min(4, Math.max(0, coordinate - 0.5))
      const pixel = sample(point.x - 0.5, point.y - 0.5, changes)
      assert.ok(Math.abs(pixel[0]! - channel(source.x)) <= 0.5)
      assert.ok(Math.abs(pixel[1]! - channel(source.y)) <= 0.5)
    }
  }
  const rotated = createProjection({ width: 7, height: 3 }, { ...identity, turns: 1 })
  const corner = rotated.toSource(0.5, 0.5)
  assert.ok(Math.abs(corner.x - 0.5) < 1e-10 && Math.abs(corner.y - 2.5) < 1e-10)
})

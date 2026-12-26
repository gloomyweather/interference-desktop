import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dragCrop, handles, selectAspect } from './crop.ts'
import { aspects, fullFrame, identity, orientedSize, transform } from './geometry.ts'

const bounds = { width: 480, height: 320 }

test('Resizing across the diagonal is continuous and keeps the opposite corner fixed', () => {
  const rect = selectAspect(identity, bounds, '16:9').crop!
  const start = dragCrop(rect, bounds, 'bottom right', -100, -100, '16:9')
  const next = dragCrop(rect, bounds, 'bottom right', -100, -101, '16:9')
  assert.ok(Math.abs(start.width - next.width) <= 1)
  assert.ok(Math.abs(start.height - next.height) <= 1)
  assert.equal(next.x, rect.x)
  assert.equal(next.y, rect.y)
})

test('One-pixel steps on a locked side preserve the centre and can be reversed', () => {
  const square = selectAspect(identity, bounds, '1:1').crop!
  let rect = square
  for (let i = 0; i < 100; i++) rect = dragCrop(rect, bounds, 'left', 1, 0, '1:1')
  assert.deepEqual(rect, { x: 180, y: 50, width: 220, height: 220 })
  for (let i = 0; i < 100; i++) rect = dragCrop(rect, bounds, 'left', -1, 0, '1:1')
  assert.deepEqual(rect, square)
})

test('A locked side follows subpixel motion from the rounded frame, even at the image edge', () => {
  const size = { width: 80, height: 38 }
  const rect = selectAspect(identity, size, '16:9').crop!
  for (const handle of ['left', 'top'] as const) {
    const horizontal = handle === 'left'
    const move = (step: number) => dragCrop(rect, size, handle,
      horizontal ? step : 1, horizontal ? 1 : step, '16:9', 'overlay')
    assert.deepEqual(move(0), rect)
    const axis = horizontal ? 'x' : 'y'
    assert.equal(move(0.125)[axis], rect[axis] + 0.125)
  }

  const edge = { x: 5, y: 0, width: 67, height: 38 }
  const larger = { width: 80, height: 40 }
  const overlay = dragCrop(edge, larger, 'left', -1.5, 0, '16:9', 'overlay')
  const snapped = dragCrop(edge, larger, 'left', -1.5, 0, '16:9')
  assert.equal(overlay.y, 0)
  assert.equal(overlay.x, 3.5)
  assert.ok(Math.abs(overlay.x - snapped.x) <= 0.5)
})

test('Every handle stays inside the frame on thin, odd-sized and large images', () => {
  for (const size of [bounds, { width: 1, height: 37 }, { width: 301, height: 1 }, { width: 3201, height: 1601 }]) {
    for (const aspect of aspects) {
      const geometry = selectAspect(identity, size, aspect)
      const rect = geometry.crop ?? fullFrame(size)
      for (const handle of handles) {
        for (const dx of [-5000, 0, 5000]) {
          for (const dy of [-5000, 0, 5000]) {
            const r = dragCrop(rect, size, handle, dx, dy, aspect)
            assert.ok(r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0)
            assert.ok(r.x + r.width <= size.width && r.y + r.height <= size.height)
          }
        }
      }
    }
  }
})

test('Rotations and reflections preserve the selected region and the correction axes', () => {
  const initial = { ...selectAspect(identity, bounds, '4:5'), straighten: 8, horizontal: 35, vertical: -18 }
  for (const action of ['rotate', 'flipHorizontal', 'flipVertical'] as const) {
    let next = initial
    for (let i = 0; i < (action === 'rotate' ? 4 : 2); i++) {
      next = transform(next, orientedSize(bounds, next), action)
    }
    assert.deepEqual(next, initial)
  }
})

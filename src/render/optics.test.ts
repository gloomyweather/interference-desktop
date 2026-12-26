import assert from 'node:assert/strict'
import { test } from 'node:test'
import { neutralAdjustments } from '../editor/parameters.ts'
import type { Rect } from '../editor/geometry.ts'
import { createDetail, padRegion } from './detail.ts'

test('Aberration interpolation rounds the same way regardless of strip origin', () => {
  const bounds = { width: 85, height: 585 }
  const frame = { x: 4, y: 3, width: 76, height: 579 }
  const sampleRed = new Map([
    ['38,478', 183], ['39,478', 97], ['38,479', 5], ['39,479', 44],
  ])
  const detail = createDetail({ ...neutralAdjustments, chromaticAberration: 100 }, bounds, 1, frame)!
  function pixels({ x, y, width, height }: Rect): ImageData {
    const data = new Uint8ClampedArray(width * height * 4)
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        data.set([sampleRed.get(`${x + col},${y + row}`) ?? 255, 153, 167, 255], (row * width + col) * 4)
      }
    }
    return { data, width, height, colorSpace: 'srgb' }
  }
  function render(area: Rect) {
    const input = padRegion(area, bounds, detail.padding)
    const output = pixels(area)
    detail.apply(pixels(input), output, input, area)
    return output.data
  }
  const full = render(frame)
  const strip = render({ ...frame, y: frame.y + 256, height: 256 })
  assert.deepEqual(strip, full.subarray(256 * frame.width * 4, 512 * frame.width * 4))
})

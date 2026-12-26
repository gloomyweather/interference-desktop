import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fullFrame, type Rect } from '../editor/geometry.ts'
import { neutralAdjustments } from '../editor/parameters.ts'
import { createDetail } from './detail.ts'
import { boxBlur, diffuseHighlights } from './blur.ts'

// Direct 2D reference with clamped edges, independent of the sliding sums.
function check(source: ImageData, target: Rect, radius: number) {
  const { data, width, height } = source
  const { x, y } = target
  const alpha = new Float32Array(target.width * target.height)
  const rgb = boxBlur(source, target, x, y, radius, alpha)
  const glow = diffuseHighlights(source, target, x, y, radius)
  let out = 0
  for (let row = y; row < y + target.height; row++) {
    for (let col = x; col < x + target.width; col++, out++) {
      let red = 0, green = 0, blue = 0, opacity = 0, light = 0, weight = 0
      for (let dy = -radius; dy <= radius; dy++) {
        const sy = Math.max(0, Math.min(height - 1, row + dy))
        for (let dx = -radius; dx <= radius; dx++) {
          const sx = Math.max(0, Math.min(width - 1, col + dx))
          const i = (sy * width + sx) * 4
          const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!, a = data[i + 3]!
          red += r * a
          green += g * a
          blue += b * a
          opacity += a
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
          const emission = Math.max(0, (luma - 151) / 104) ** 2
          const w = a * (radius + 1 - Math.abs(dx)) * (radius + 1 - Math.abs(dy))
          light += Math.round(emission * luma) * w
          weight += w
        }
      }
      const gain = opacity ? 1 / opacity : 0
      assert.equal(alpha[out], Math.fround(opacity / (2 * radius + 1) ** 2))
      assert.equal(rgb[out * 3], Math.fround(red * gain))
      assert.equal(rgb[out * 3 + 1], Math.fround(green * gain))
      assert.equal(rgb[out * 3 + 2], Math.fround(blue * gain))
      assert.equal(glow[out], Math.fround(weight ? light / weight : 0))
    }
  }
}

test('Rolling blur and highlight sums match the direct filter across strip boundaries and clipped edges', () => {
  const width = 17, height = 87
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i++) data[i] = (i * 193 + (i >> 4)) & 255
  const source: ImageData = { data, width, height, colorSpace: 'srgb' }
  check(source, { x: 0, y: 0, width, height }, 2)
  check(source, { x: 3, y: 15, width: 8, height: 54 }, 12)
  check(source, { x: 7, y: 0, width: 1, height }, 28)
})

test('Transparent pixels and highlights with sums above 32 bits retain exact colour', () => {
  const data = new Uint8ClampedArray([255, 255, 255, 255])
  const source: ImageData = { data, width: 1, height: 1, colorSpace: 'srgb' }
  const target = { x: 0, y: 0, width: 1, height: 1 }
  check(source, target, 28)
  data[3] = 0
  check(source, target, 28)
})

test('Neighbour filters include the halo when starting midway through an image', () => {
  const width = 17, height = 13
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? (i * 13) & 255 : 70 + (i * 19) % 39
  const source: ImageData = { data, width, height, colorSpace: 'srgb' }
  const area = { x: 4, y: 1, width: 7, height: 9 }
  for (const effect of ['sharpness', 'noiseReduction']) {
    const filter = createDetail({ ...neutralAdjustments, [effect]: 95 }, source, 1)!
    const full = { ...source, data: data.slice() }
    const part = { ...source, ...area, data: new Uint8ClampedArray(area.width * area.height * 4) }
    filter.apply(source, full, fullFrame(source), fullFrame(source))
    filter.apply(source, part, fullFrame(source), area)
    const stride = area.width * 4
    for (let row = 0; row < area.height; row++) {
      const i = ((area.y + row) * width + area.x) * 4
      assert.deepEqual(part.data.subarray(row * stride, (row + 1) * stride), full.data.subarray(i, i + stride))
    }
  }
})

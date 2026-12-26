import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Dithering } from '../editor/dithering.ts'
import { createDither } from './dither.ts'

const defaults: Dithering = {
  enabled: true, method: 'bayer', palette: 'grayscale4', pixelSize: 1, intensity: 100,
}

function image(width: number, height: number, pixel: (x: number, y: number) => readonly number[]): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4)
  }
  return { data, width, height, colorSpace: 'srgb' }
}

function gray(value: number, alpha = 255) {
  return [value, value, value, alpha]
}

function processor(overrides: Partial<Dithering> = {}, scale = 1) {
  const dither = createDither({ ...defaults, ...overrides }, scale)
  assert.ok(dither)
  return dither
}

function channels({ data }: Pick<ImageData, 'data'>, channel = 0) {
  return [...data.filter((_, i) => i % 4 === channel)]
}

function colors({ data }: ImageData) {
  return channels({ data }).map((red, i) => red * 65536 + data[4 * i + 1]! * 256 + data[4 * i + 2]!)
}

const methods = ['bayer', 'floydSteinberg', 'atkinson', 'blueNoise'] as const

test('Disabled and zero intensity dithering skip processing', () => {
  assert.equal(createDither({ ...defaults, enabled: false }, 1), undefined)
  assert.equal(createDither({ ...defaults, intensity: 0 }, 1), undefined)
})

test('Bayer distributes midpoint gray over the ordered matrix', () => {
  const pixels = image(4, 4, () => gray(42))
  processor().apply(pixels)
  assert.deepEqual(channels(pixels), [
    85, 0, 85, 0,
    0, 85, 0, 85,
    85, 0, 85, 0,
    0, 85, 0, 85,
  ])
})

test('Floyd–Steinberg and Atkinson carry their different error kernels across single-row stripes', () => {
  for (const [method, expected] of [
    ['floydSteinberg', [0, 255, 0, 255, 0, 255, 0, 255, 0]],
    ['atkinson', [0, 0, 255, 255, 0, 0, 0, 255, 0]],
  ] as const) {
    const dither = processor({ method, palette: 'monochrome' })
    const result = []
    for (let row = 0; row < 3; row++) {
      const stripe = image(3, 1, x => gray(x === 0 && row === 0 ? 120 : 110))
      dither.apply(stripe)
      result.push(...channels(stripe))
    }
    assert.deepEqual(result, expected, method)
  }
})

test('Every method uses only the selected palette at full intensity', () => {
  const palettes = {
    grayscale4: [0x000000, 0x555555, 0xaaaaaa, 0xffffff],
    monochrome: [0x000000, 0xffffff],
    gameBoy: [0x0f380f, 0x306230, 0x8bac0f, 0x9bbc0f],
    retro16: [
      0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa,
      0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff,
    ],
  } as const

  for (const method of methods) {
    for (const palette of ['grayscale4', 'monochrome', 'gameBoy', 'retro16'] as const) {
      const pixels = image(256, 8, (x, y) => [x, (x + 31 * y) % 256, (x + 79 * y) % 256, 255])
      processor({ method, palette }).apply(pixels)
      assert.deepEqual(new Set(colors(pixels)), new Set(palettes[palette]), `${method} ${palette}`)
    }

    const swatches = image(16, 1, x => {
      const rgb = palettes.retro16[x]!
      return [rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255]
    })
    processor({ method, palette: 'retro16' }).apply(swatches)
    assert.deepEqual(colors(swatches), palettes.retro16, method)
  }
})

test('Blue Noise deterministically spreads each tone with little low-frequency energy', () => {
  const size = 32
  const tileSize = 128
  function pattern(value: number, method: Dithering['method'] = 'blueNoise') {
    const pixels = image(tileSize, tileSize, () => gray(value))
    processor({ method, palette: 'monochrome' }).apply(pixels)
    return channels(pixels).map(value => value / 255)
  }

  const quarterTile = pattern(64)
  const threeQuarters = pattern(191)
  assert.deepEqual(quarterTile, pattern(64))
  assert.notDeepEqual(quarterTile, pattern(64, 'bayer'))
  assert.ok(quarterTile.every((value, i) => value <= threeQuarters[i]!))
  assert.equal(quarterTile.reduce((a, b) => a + b), tileSize * tileSize / 4)
  assert.equal(threeQuarters.reduce((a, b) => a + b), tileSize * tileSize * 3 / 4)
  const quarter = Array.from({ length: size }, (_, row) => quarterTile.slice(row * tileSize, row * tileSize + size)).flat()

  function bandEnergy(min: number, max: number) {
    let sum = 0, count = 0
    for (let fy = -max; fy <= max; fy++) {
      for (let fx = -max; fx <= max; fx++) {
        const frequency = fx * fx + fy * fy
        if (frequency < min * min || frequency > max * max) continue
        let real = 0, imaginary = 0
        for (let i = 0; i < quarter.length; i++) {
          if (!quarter[i]) continue
          const angle = 2 * Math.PI * (fx * (i % size) + fy * Math.floor(i / size)) / size
          real += Math.cos(angle)
          imaginary += Math.sin(angle)
        }
        sum += real * real + imaginary * imaginary
        count++
      }
    }
    return sum / count
  }

  assert.ok(bandEnergy(1, 3) < bandEnergy(8, 15) / 10)
})

test('Blue Noise avoids repeating 32-cell blocks on flat fields', () => {
  const pixels = image(64, 32, () => gray(128))
  processor({ method: 'blueNoise', palette: 'monochrome' }).apply(pixels)
  const levels = channels(pixels)
  let different = 0
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      if (levels[y * 64 + x] !== levels[y * 64 + x + 32]) different++
    }
  }
  assert.ok(different > 300)
})

test('Blue Noise maintains local contrast across the threshold tile boundaries', () => {
  const size = 512
  const pixels = image(size, size, () => gray(128))
  processor({ method: 'blueNoise', palette: 'monochrome' }).apply(pixels)
  const levels = channels(pixels)
  for (const step of [32, 128]) {
    for (const axis of ['x', 'y']) {
      let seam = 0, seamPairs = 0, interior = 0, interiorPairs = 0
      for (let row = 1; row < size; row++) {
        for (let col = 1; col < size; col++) {
          const i = row * size + col
          const same = Number(levels[i] === levels[i - (axis === 'x' ? 1 : size)])
          if ((axis === 'x' ? col : row) % step === 0) {
            seam += same
            seamPairs++
          } else {
            interior += same
            interiorPairs++
          }
        }
      }
      assert.ok(Math.abs(seam / seamPairs - interior / interiorPairs) < 0.05, `${axis} at ${step}`)
    }
  }
})

test('Pixel size rounds to the render scale and blocks cover the partial right and bottom edges', () => {
  assert.equal(processor({ pixelSize: 5 }, 0.5).pixelSize, 3)
  assert.equal(processor({ pixelSize: 1 }, 0.2).pixelSize, 1)

  const pixels = image(3, 3, (x, y) => {
    if (x === 0 && y === 0) return gray(255, 0)
    if (x === 1 && y === 0) return gray(255, 12)
    return gray(x === 2 || y === 2 ? 255 : 0)
  })
  processor({ palette: 'monochrome', pixelSize: 2 }).apply(pixels)
  assert.deepEqual(channels(pixels), [255, 0, 255, 0, 0, 255, 255, 255, 255])
  assert.deepEqual(channels(pixels, 3), [0, 12, 255, 255, 255, 255, 255, 255, 255])
})

test('Diffusion leaves transparent pixels untouched and discards error in a fully transparent cell', () => {
  const pixels = image(3, 1, x => x === 1 ? [235, 0, 19, 0] : gray(x === 0 ? 127 : 112))
  processor({ method: 'floydSteinberg', palette: 'monochrome' }).apply(pixels)
  assert.deepEqual([...pixels.data], [0, 0, 0, 255, 235, 0, 19, 0, 0, 0, 0, 255])
})

test('Half intensity blends each original pixel with its full-intensity result', () => {
  for (const method of methods) {
    const source = image(11, 13, (x, y) => [15 * x, 20 * y, 42, (x + y) % 4 ? 255 : 90])
    const full = { ...source, data: source.data.slice() }
    const half = { ...source, data: source.data.slice() }
    processor({ method, palette: 'retro16', pixelSize: 3 }).apply(full)
    processor({ method, palette: 'retro16', pixelSize: 3, intensity: 50 }).apply(half)
    const expected = source.data.map((value, i) => (value + full.data[i]!) / 2)
    assert.deepEqual(half.data, expected, method)
    assert.deepEqual(channels(half, 3), channels(source, 3), method)
  }
})

test('Aligned stripes produce the same bytes as a whole image, including a partial final cell row', () => {
  for (const method of methods) {
    for (const palette of ['grayscale4', 'retro16'] as const) {
      for (const pixelSize of [1, 3]) {
        const source = image(17, 47, (x, y) => [
          (43 * x + 17 * y) % 256, (11 * x + 24 * y) % 256, (7 * x + 31 * y) % 256,
          y >= 6 && y < 9 ? 0 : (x + y) % 5 ? 255 : 121,
        ])
        const full = { ...source, data: source.data.slice() }
        processor({ method, palette, pixelSize }).apply(full)

        const stripes = processor({ method, palette, pixelSize })
        let top = 0
        for (const height of [6, 3, 21, 17]) {
          const first = top * source.width * 4
          const end = (top + height) * source.width * 4
          stripes.apply({ ...source, data: source.data.subarray(first, end), height })
          top += height
        }
        assert.deepEqual(source.data, full.data, `${method} ${palette} ${pixelSize}`)
      }
    }
  }
})

test('Floyd–Steinberg conserves the mean tone of a large flat area', () => {
  for (const tone of [37, 101, 128, 199]) {
    const pixels = image(192, 192, () => gray(tone))
    processor({ method: 'floydSteinberg', palette: 'monochrome' }).apply(pixels)
    const output = channels(pixels)
    const mean = output.reduce((sum, value) => sum + value, 0) / output.length
    assert.ok(Math.abs(mean - tone) < 0.5, `${tone} became ${mean}`)
  }
})

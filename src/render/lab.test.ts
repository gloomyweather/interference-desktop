import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultLab } from '../editor/lab.ts'
import { luminance } from './dither.ts'
import { applyLab } from './lab.ts'

function raster(width: number, height: number, pixel: (x: number, y: number) => readonly number[]): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4)
  }
  return { data, width, height, colorSpace: 'srgb' }
}

function gray(value: number, alpha = 255) {
  return [value, value, value, alpha]
}

function channel({ data }: ImageData, index: number) {
  return [...data.filter((_, offset) => offset % 4 === index)]
}

test('Pixel Sorting orders brightness within a row and keeps transparent pixels as run boundaries', () => {
  const pixels = raster(7, 1, x => gray([140, 90, 90, 0, 180, 122, 70][x]!, [255, 91, 188, 0, 255, 255, 255][x]!))
  applyLab(pixels, { ...defaultLab, sorting: true })
  assert.deepEqual(channel(pixels, 0), [90, 90, 140, 0, 70, 122, 180])
  assert.deepEqual(channel(pixels, 3), [91, 188, 255, 0, 255, 255, 255])
})

test('Pixel Sorting distinguishes nearly equal brightness without disturbing true ties', () => {
  const image = raster(3, 1, x => x === 0 ? [1, 75, 5, 255] : [255, 0, 0, x * 64])
  applyLab(image, { ...defaultLab, sorting: true })
  assert.deepEqual(channel(image, 0), [255, 255, 1])
  assert.deepEqual(channel(image, 3), [64, 128, 255])
})

test('Pixel Sorting keeps stable RGBA order across long and short runs in adjacent columns', () => {
  const colors = [[1, 75, 5], [255, 0, 0], [255, 255, 255], [35, 40, 50], [10, 128, 64]]
  const image = raster(3, 501, (x, y) => {
    if (y === 227) return gray(0)
    if (y === 256) return gray(255, 0)
    return [...colors[(y * 3 + x) % colors.length]!, (y % 255) + 1]
  })
  const expected = image.data.slice()
  function rank(offset: number) {
    return Math.round(luminance(expected[offset]!, expected[offset + 1]!, expected[offset + 2]!) * 10000)
  }
  for (let x = 0; x < image.width; x++) {
    for (const [start, end] of [[0, 227], [228, 256], [257, image.height]] as const) {
      const positions = Array.from({ length: end - start }, (_, i) => ((start + i) * image.width + x) * 4)
      const sorted = positions.toSorted((a, b) => rank(a) - rank(b))
      positions.forEach((offset, i) => expected.set(image.data.subarray(sorted[i]!, sorted[i]! + 4), offset))
    }
  }
  applyLab(image, { ...defaultLab, sorting: true, sortAxis: 'columns', sortThreshold: 10 })
  assert.deepEqual(image.data, expected)
})

test('Pixel Sorting supports hue in columns, saturation, and a minimum brightness', () => {
  const wheel = [
    [0, 255, 255, 255], [255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255],
  ]
  const hues = raster(2, 4, (x, y) => x ? gray(40) : wheel[y]!)
  applyLab(hues, { ...defaultLab, sorting: true, sortAxis: 'columns', sortKey: 'hue' })
  assert.deepEqual(channel(hues, 0), [255, 40, 0, 40, 0, 40, 0, 40])
  assert.deepEqual(channel(hues, 1), [0, 40, 255, 40, 255, 40, 0, 40])
  assert.deepEqual(channel(hues, 2), [0, 40, 0, 40, 255, 40, 255, 40])

  const saturation = raster(5, 1, x => [
    [180, 90, 90, 255], [200, 190, 190, 255], gray(20), [255, 180, 40, 255], gray(135),
  ][x]!)
  applyLab(saturation, { ...defaultLab, sorting: true, sortKey: 'saturation', sortThreshold: 25 })
  assert.deepEqual(channel(saturation, 0), [200, 180, 20, 135, 255])
})

test('Pixel Permutation is a bijection of RGBA pixels and the opposite direction reverses it', () => {
  for (const [direction, opposite] of [['right', 'left'], ['down', 'up']] as const) {
    const make = () => raster(11, 9, (x, y) => [x * 15, y * 24, 78, (x + y) * 12])
    const pixels = make(), original = pixels.data.slice()
    const lab = { ...defaultLab, permutation: true, permutationAmount: 100, permutationDirection: direction }
    applyLab(pixels, lab)
    assert.notDeepEqual(pixels.data, original)
    const repeat = make(), other = make()
    applyLab(repeat, lab)
    applyLab(other, { ...lab, permutationSeed: lab.permutationSeed + 1 })
    assert.deepEqual(repeat.data, pixels.data)
    assert.notDeepEqual(other.data, pixels.data)
    applyLab(pixels, { ...lab, permutationDirection: opposite })
    assert.deepEqual(pixels.data, original)
  }
})

test('Datamosh displaces blocks and repeats scanlines within a band', () => {
  const image = raster(24, 16, (x, y) => [7 * x, 11 * y, 0, 255])
  applyLab(image, { ...defaultLab, datamosh: true, moshAmount: 100, moshBlock: 4 })
  const red = channel(image, 0), green = channel(image, 1)
  assert.ok(red.some((value, i) => value !== 7 * (i % 24)))
  assert.ok(green.some((value, i) => i >= 24 && value === green[i - 24] && value !== 11 * Math.floor(i / 24)))
  assert.ok(green.every((value, i) => Math.floor(value / 44) === Math.floor(i / (24 * 4))))
})

function read(image: ImageData, x: number, y: number) {
  const i = (y * image.width + x) * 4
  return [...image.data.subarray(i, i + 3)]
}

function ramp(swatch: number, height: number) {
  return raster(swatch * 17, height, x => gray(Math.min(255, Math.floor(x / swatch) * 16)))
}

function averages(image: ImageData) {
  const width = image.width / 17
  const sums = new Float64Array(17)
  for (let y = 0, i = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++, i += 4) {
      sums[Math.floor(x / width)]! += luminance(image.data[i]!, image.data[i + 1]!, image.data[i + 2]!)
    }
  }
  return Array.from(sums, sum => Math.round(sum / (width * image.height)))
}

function assertTones(image: ImageData, label: string) {
  const means = averages(image)
  const description = `${label} — ${means}`
  assert.ok(means[16]! - means[0]! > 150, description)
  assert.ok(means.every((mean, i) => !i || mean > means[i - 1]!), description)
}

test('Character art preserves 17 ordered tones from shadows to highlights at small and irregular sizes', () => {
  for (const character of ['ascii', 'braille', 'blocks'] as const) {
    for (const characterSize of [8, 13, 16, 31]) {
      const image = ramp(Math.round(characterSize * 0.625) * 10, characterSize * 8)
      applyLab(image, { ...defaultLab, character, characterSize })
      assertTones(image, `${character} ${characterSize}px`)
    }
  }
})

test('ASCII renders distinct stroke patterns, including the dense @ in highlights', () => {
  const patterns = new Set<string>()
  for (const tone of [25, 50, 80, 110, 140, 170, 200, 230, 255]) {
    const cell = raster(15, 24, () => gray(tone))
    applyLab(cell, { ...defaultLab, character: 'ascii', characterSize: 24 })
    const pixels = channel(cell, 0)
    const threshold = (Math.min(...pixels) + Math.max(...pixels)) / 2
    const pattern = pixels.map(value => value > threshold ? '#' : '.').join('')
    assert.ok(pattern.includes('.') && pattern.includes('#'))
    patterns.add(pattern)
    if (tone === 255) {
      assert.equal(pattern.slice(0, 15), '...............')
      assert.equal(pattern.slice(12 * 15, 13 * 15), '.####.##...###.')
    }
  }
  assert.equal(patterns.size, 9)
})

test('Every Braille position can light independently and has a round dot with space around it', () => {
  for (let active = 0; active < 8; active++) {
    const cell = raster(20, 32, (x, y) => gray(Math.floor(x / 10) + 2 * Math.floor(y / 8) === active ? 255 : 0))
    applyLab(cell, { ...defaultLab, character: 'braille', characterSize: 32 })
    for (let dot = 0; dot < 8; dot++) {
      const x = dot % 2 * 10, y = Math.floor(dot / 2) * 8
      assert.equal(read(cell, x + 5, y + 4)[0], dot === active ? 250 : 10)
      assert.equal(read(cell, x, y)[0], 10)
    }
  }
})

test('Unicode Blocks uses quadrants for edges and light, medium and dark shade for flat tones', () => {
  const cell = raster(10, 16, (x, y) => gray((x < 5) === (y < 8) ? 200 : 32))
  applyLab(cell, { ...defaultLab, character: 'blocks', characterSize: 16 })
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 10; x++) assert.equal(read(cell, x, y)[0], (x < 5) === (y < 8) ? 194 : 41)
  }
  for (const tone of [64, 128, 192]) {
    const image = raster(8, 12, () => gray(tone))
    applyLab(image, { ...defaultLab, character: 'blocks', characterSize: 12 })
    const pixels = channel(image, 0), high = Math.max(...pixels)
    assert.equal(new Set(pixels).size, 2)
    assert.equal(pixels.filter(value => value === high).length, pixels.length * tone / 256)
  }
})

test('ANSI renders the terminal foreground and background separately', () => {
  const terminal = raster(10, 16, (_, y) => y < 8 ? [170, 0, 0, 255] : [0, 0, 170, 255])
  applyLab(terminal, { ...defaultLab, character: 'ansi', characterSize: 16 })
  assert.deepEqual(read(terminal, 0, 0), [170, 0, 0])
  assert.deepEqual(read(terminal, 0, 15), [0, 0, 170])
})

test('Limited display palettes preserve 17 ordered tones after downsampling', () => {
  for (const display of ['macintosh', 'gameBoy', 'cga', 'teletext', 'eInk'] as const) {
    const image = ramp(64, 336)
    applyLab(image, { ...defaultLab, display })
    assertTones(image, display)
    if (display === 'teletext') {
      for (let i = 0; i < image.data.length; i += 4) {
        const r = image.data[i]!, g = image.data[i + 1]!, b = image.data[i + 2]!
        assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 10, 'Neutral mosaics must not introduce false colors')
      }
    }
  }
})

test('One extra source pixel does not halve the resolution of a display', () => {
  const grids = { macintosh: 512, gameBoy: 160, cga: 320, teletext: 80, eInk: 800 }
  for (const display of Object.keys(grids) as (keyof typeof grids)[]) {
    const columns = grids[display]
    // Alternate columns with one two-pixel cell at the center.
    const image = raster(columns + 1, 2, x => gray((x - Number(x >= columns / 2)) % 2 * 255))
    applyLab(image, { ...defaultLab, display })
    const row = channel(image, 0).slice(0, image.width)
    const changes = row.filter((v, i) => i && v !== row[i - 1]).length
    assert.equal(changes, columns - 1, display)
  }
})

test('Macintosh diffuses black and white pixels, Game Boy uses four greens and E-Ink has eight paper tones', () => {
  const mac = raster(64, 32, () => gray(100))
  applyLab(mac, { ...defaultLab, display: 'macintosh' })
  const rows = channel(mac, 0)
  assert.deepEqual(new Set(rows), new Set([0, 255]))
  assert.deepEqual(rows, channel(mac, 1))
  assert.deepEqual(rows, channel(mac, 2))
  // Error diffusion does not simply repeat a 4 × 4 threshold tile.
  assert.notDeepEqual(rows.slice(0, 4 * mac.width), rows.slice(4 * mac.width, 8 * mac.width))

  for (const display of ['gameBoy', 'eInk'] as const) {
    const image = ramp(8, 24)
    applyLab(image, { ...defaultLab, display })
    const values = new Set<number>()
    for (let i = 0; i < image.data.length; i += 4) {
      const r = image.data[i]!, g = image.data[i + 1]!, b = image.data[i + 2]!
      if (display === 'gameBoy') assert.ok(g > r && g > b)
      else assert.ok(r >= g && g >= b && r - b <= 14 && r < 245 && b > 30)
      values.add((r << 16) | (g << 8) | b)
    }
    assert.equal(values.size, display === 'gameBoy' ? 4 : 8)
  }
})

test('CGA keeps cyan and magenta distinct, with black and white endpoints', () => {
  const palette = [[0, 0, 0], [85, 255, 255], [255, 85, 255], [255, 255, 255]]
  const image = raster(64, 8, x => [...palette[Math.floor(x / 16)]!, 255])
  applyLab(image, { ...defaultLab, display: 'cga' })
  for (let x = 0; x < image.width; x++) {
    if (x % 16 !== 0 && x % 16 !== 15) assert.deepEqual(read(image, x, 3), palette[Math.floor(x / 16)])
  }
})

test('Teletext can address every tile in a 2 × 3 mosaic and selects at most two colors per character', () => {
  for (let selected = 0; selected < 6; selected++) {
    const image = raster(2, 3, (x, y) => gray(2 * y + x === selected ? 255 : 0))
    applyLab(image, { ...defaultLab, display: 'teletext' })
    assert.deepEqual(channel(image, 0).map(v => v > 128), Array.from({ length: 6 }, (_, i) => i === selected))
  }
  const image = raster(16, 12, (x, y) => [x % 2 * 255, y % 3 * 127, (x + y) % 2 * 255, 255])
  applyLab(image, { ...defaultLab, display: 'teletext' })
  for (let y = 0; y < image.height; y += 3) {
    for (let x = 0; x < image.width; x += 2) {
      const colors = Array.from({ length: 6 }, (_, i) => read(image, x + i % 2, y + Math.floor(i / 2)).join())
      assert.ok(new Set(colors).size <= 2)
    }
  }
})

test('Opaque pixels drive automatic colors while translucent and transparent alpha values are retained', () => {
  const image = raster(5, 1, x => [
    [255, 0, 0, 255], [248, 0, 0, 32], [0, 0, 245, 255], [0, 255, 0, 0], [8, 0, 230, 250],
  ][x]!)
  applyLab(image, { ...defaultLab, quantization: 'automatic', paletteSize: 2 })
  assert.deepEqual(channel(image, 0), [254, 254, 4, 0, 4])
  assert.deepEqual(channel(image, 1), [0, 0, 0, 255, 0])
  assert.deepEqual(channel(image, 3), [255, 32, 255, 0, 250])
})

test('Characters and display grids preserve alpha and ignore the color of transparent samples', () => {
  const alpha = [0, 1, 120, 255, 255]
  const make = (hidden: number) => raster(811, 53, (x, y) => {
    const opacity = alpha[(x + y) % alpha.length]!
    return gray(opacity ? (x * 29 + y * 17) % 256 : hidden, opacity)
  })
  const modes = [
    { character: 'ascii' }, { character: 'braille' }, { character: 'blocks' }, { character: 'ansi' },
    { display: 'macintosh' }, { display: 'gameBoy' }, { display: 'cga' }, { display: 'teletext' },
    { display: 'eInk' }, { display: 'ega' }, { display: 'crt' },
  ] as const
  for (const mode of modes) {
    const dark = make(0), light = make(255)
    const original = channel(dark, 3)
    applyLab(dark, { ...defaultLab, ...mode })
    applyLab(light, { ...defaultLab, ...mode })
    assert.deepEqual(channel(dark, 3), original)
    for (let i = 0; i < dark.data.length; i += 4) {
      if (!dark.data[i + 3]) continue
      for (let c = 0; c < 4; c++) assert.equal(dark.data[i + c], light.data[i + c])
    }
  }
})

test('Lab effects handle one-pixel and entirely transparent crops', () => {
  const lab = {
    ...defaultLab, sorting: true, quantization: 'automatic', datamosh: true, permutation: true,
    character: 'braille', display: 'crt', persistence: 100,
  } as const
  for (const [width, height] of [[1, 1], [1, 15], [12, 1]] as const) {
    const blank = raster(width, height, () => [0, 0, 0, 0])
    applyLab(blank, lab)
    assert.ok(blank.data.every(value => !value))
    const opaque = raster(width, height, () => gray(140))
    applyLab(opaque, lab)
    assert.ok(channel(opaque, 3).every(alpha => alpha === 255))
  }
})

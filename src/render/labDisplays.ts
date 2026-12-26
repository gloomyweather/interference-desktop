import type { Lab } from '../editor/lab.ts'
import { defaultDithering } from '../editor/dithering.ts'
import { createDither, luminance, orderedThreshold, retro16 } from './dither.ts'
import { fillCell, localDetail, nearestColor, sampleCell, writeRgb } from './labColor.ts'
import { teletext, teletextBlack } from './labTeletext.ts'

const screens = {
  macintosh: { columns: 512, rows: 342 },
  gameBoy: { columns: 160, rows: 144 },
  cga: { columns: 320, rows: 200 },
  teletext: { columns: 40 * 2, rows: 25 * 3 },
  eInk: { columns: 800, rows: 600 },
}

export function usesScreenGrid(display: Lab['display']) {
  return Object.hasOwn(screens, display)
}

const lcd = [0x112922, 0x3f603a, 0x92b24d, 0xdaeb98]
const paper = [0x2b2a28, 0x474542, 0x62615c, 0x7e7c76, 0x999891, 0xb5b3ab, 0xd0cfc5, 0xeceadf]

// Round boundaries instead of the cell size. A 513 px wide photo still gets
// all 512 Macintosh columns rather than dropping to 257.
function sampleScreen(image: ImageData, profile: keyof typeof screens) {
  const { columns, rows } = screens[profile]
  const aspect = profile === 'teletext' ? 0.8 : 1
  const step = Math.max(1, image.width / columns, image.height / (rows * aspect))
  const width = Math.max(1, Math.round(image.width / step))
  const height = Math.max(1, Math.min(image.height, Math.round(image.height / (step * aspect))))
  if (width === image.width && height === image.height) return image
  const data = new Uint8ClampedArray(width * height * 4)
  const dx = image.width / width, dy = image.height / height
  for (let row = 0, i = 0; row < height; row++) {
    const top = Math.round(row * dy), bottom = Math.round((row + 1) * dy)
    for (let col = 0; col < width; col++, i += 4) {
      const left = Math.round(col * dx), right = Math.round((col + 1) * dx)
      const sample = sampleCell(image, { x: left, y: top, width: right - left, height: bottom - top })
      if (!sample) continue
      data[i] = sample.rgb[0]
      data[i + 1] = sample.rgb[1]
      data[i + 2] = sample.rgb[2]
      data[i + 3] = Math.max(1, Math.round(sample.alpha))
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as const
}

// Use the platform's byte order when copying packed RGB without touching alpha.
function packedColor(color: number, alpha: number) {
  const bytes = Uint8Array.of(color >> 16, color >> 8, color, alpha)
  return new Uint32Array(bytes.buffer)[0]!
}

const alphaMask = packedColor(0, 255)
const gutter = packedColor(teletextBlack, 0)

function expandScreen(image: ImageData, grid: ImageData, gap: number) {
  const pixels = new Uint32Array(image.data.buffer, image.data.byteOffset, image.data.length / 4)
  const colors = new Uint32Array(grid.data.buffer, grid.data.byteOffset, grid.data.length / 4)
  const dx = image.width / grid.width, dy = image.height / grid.height
  // Expand a scanline once, then reuse it for every source row in this cell.
  const line = new Uint32Array(image.width)
  for (let row = 0, y = 0, i = 0; row < grid.height; row++) {
    const bottom = Math.round((row + 1) * dy)
    for (let col = 0, left = 0; col < grid.width; col++) {
      const right = Math.round((col + 1) * dx)
      const color = colors[row * grid.width + col]! & ~alphaMask
      for (; left < right - gap; left++) line[left] = color
      for (; left < right; left++) line[left] = gutter
    }
    for (; y < bottom; y++) {
      if (y === bottom - gap) line.fill(gutter)
      for (let x = 0; x < image.width; x++, i++) {
        const alpha = pixels[i]! & alphaMask
        if (alpha) pixels[i] = line[x]! | alpha
      }
    }
  }
}

function restoreEdges({ data, width, height }: ImageData, amount: number) {
  const tones = new Float32Array(width * height)
  for (let i = 0; i < data.length; i += 4) {
    tones[i / 4] = data[i + 3] ? luminance(data[i]!, data[i + 1]!, data[i + 2]!) : -1
  }
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    const detail = amount * localDetail(tones, width, i / 4)
    data[i]! += detail
    data[i + 1]! += detail
    data[i + 2]! += detail
  }
}

function macintosh(grid: ImageData) {
  // Atkinson deliberately discards 1/4 of the error. Leave room at both ends
  // of the range so the darkest shadows and lightest highlights keep detail.
  const { data } = grid
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    const tone = 128 + 0.8 * (luminance(data[i]!, data[i + 1]!, data[i + 2]!) - 128)
    data[i] = data[i + 1] = data[i + 2] = tone
  }
  createDither({ ...defaultDithering, enabled: true, method: 'atkinson', palette: 'monochrome' }, 1)?.apply(grid)
}

const cyan = luminance(85, 255, 255), magenta = luminance(255, 85, 255)

function cga(red: number, green: number, blue: number, threshold: number) {
  // Cyan removes red, magenta removes green. Constrain both shares to the
  // available luminance and fill the remaining area with white and black.
  const tone = luminance(red, green, blue), peak = Math.max(red, green, blue)
  const c = 1.35 * (peak - red) / 170, m = 1.35 * (peak - green) / 170
  const light = c * cyan + m * magenta, dark = c * (255 - cyan) + m * (255 - magenta)
  const scale = light ? Math.min(1, tone / light, (255 - tone) / dark) : 0
  const white = (tone - scale * light) / 255
  if (threshold < white) return 0xffffff
  if (threshold < white + scale * c) return 0x55ffff
  if (threshold < white + scale * (c + m)) return 0xff55ff
  return 0x000000
}

function renderScreen(grid: ImageData, profile: keyof typeof screens) {
  if (profile !== 'eInk') restoreEdges(grid, profile === 'teletext' ? 1.2 : 0.9)
  if (profile === 'macintosh') return macintosh(grid)
  if (profile === 'teletext') return teletext(grid)

  const threshold = orderedThreshold(profile === 'eInk')
  const palette = profile === 'gameBoy' ? lcd : paper
  const { data, width, height } = grid
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!data[i + 3]) continue
      const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!, t = threshold(x, y)
      const color = profile === 'cga' ? cga(r, g, b, t)
        : palette[Math.floor(luminance(r, g, b) * (palette.length - 1) / 255 + 1 - t)]!
      writeRgb(data, i, color)
    }
  }
}

function cellSize(image: ImageData, columns: number, rows: number, minimum: number) {
  return Math.max(minimum, Math.ceil(image.width / columns), Math.ceil(image.height / rows))
}

function crt(image: ImageData, size: number, persistence: number) {
  const { data, width, height } = image
  const columns = Math.ceil(width / size), rows = Math.ceil(height / size)
  const phosphors = new Float32Array(columns * rows * 3)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const sample = sampleCell(image, { x: col * size, y: row * size, width: size, height: size })
      if (sample) phosphors.set(sample.rgb, (row * columns + col) * 3)
    }
  }

  // Spread a small fraction of each cell's light into its neighbors before applying the mask.
  const glow = new Float32Array(phosphors.length)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const i = (row * columns + col) * 3
      const left = col ? i - 3 : i, right = col < columns - 1 ? i + 3 : i
      const up = row ? i - columns * 3 : i, down = row < rows - 1 ? i + columns * 3 : i
      for (let channel = 0; channel < 3; channel++) {
        glow[i + channel] = 0.9 * phosphors[i + channel]! +
          0.025 * (phosphors[left + channel]! + phosphors[right + channel]! +
            phosphors[up + channel]! + phosphors[down + channel]!)
      }
    }
  }

  const trail = persistence * 0.65
  const decay = trail ? 0.5 ** (1 / (size * (1 + 4 * persistence))) : 0
  for (let y = 0; y < height; y++) {
    const line = Math.floor(y / size) * columns * 3
    const scanline = y % size === size - 1 ? 0.58 : 1
    const residual = [0, 0, 0]
    for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
      const cell = line + Math.floor(x / size) * 3
      const stripe = Math.floor((x % size) * 3 / size)
      for (let channel = 0; channel < 3; channel++) {
        const base = glow[cell + channel]!
        const afterglow = residual[channel]! * decay
        residual[channel] = Math.max(afterglow, base * base / 255)
        if (data[i + 3]) {
          const light = base + trail * Math.max(0, afterglow - base)
          data[i + channel] = light * scanline * (channel === stripe ? 1 : 0.7)
        }
      }
    }
  }
}

export function emulateDisplay(image: ImageData, profile: Exclude<Lab['display'], 'off'>, persistence: number, scale: number) {
  if (profile === 'crt') return crt(image, cellSize(image, 480, 360, 3), persistence / 100)
  if (profile === 'ega') {
    const size = cellSize(image, 640, 350, Math.max(1, Math.round(2 * scale)))
    for (let y = 0; y < image.height; y += size) {
      for (let x = 0; x < image.width; x += size) {
        const cell = { x, y, width: size, height: size }
        const sample = sampleCell(image, cell)
        if (sample) fillCell(image, cell, nearestColor(retro16, ...sample.rgb))
      }
    }
    return
  }

  const grid = sampleScreen(image, profile)
  renderScreen(grid, profile)
  if (grid === image) return
  // Separated Teletext mosaics have gutters on both axes at larger sizes.
  const gap = profile === 'teletext' ? Math.round(Math.min(image.width / grid.width, image.height / grid.height) / 12) : 0
  expandScreen(image, grid, gap)
}

import { blueNoiseSize, blueNoiseTile } from './blueNoise.ts'
import type { Dithering } from '../editor/dithering.ts'

const bayerRanks = Uint16Array.of(
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
)

let blueNoiseRanks: Uint8Array | undefined

const tonePalettes = {
  grayscale4: [0x000000, 0x555555, 0xaaaaaa, 0xffffff],
  monochrome: [0x000000, 0xffffff],
  gameBoy: [0x0f380f, 0x306230, 0x8bac0f, 0x9bbc0f],
}

// The standard 16 EGA colors, including brown at index 6.
export const retro16 = [
  0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa,
  0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff,
]
const retroRed = retro16.map(color => color >> 16)
const retroGreen = retro16.map(color => (color >> 8) & 255)
const retroBlue = retro16.map(color => color & 255)
const retroDirections = retro16.map((_, nearest) => Float64Array.from(retro16.flatMap((_, other) => {
  const r = retroRed[other]! - retroRed[nearest]!
  const g = retroGreen[other]! - retroGreen[nearest]!
  const b = retroBlue[other]! - retroBlue[nearest]!
  const distance = r * r + g * g + b * b
  return [r, g, b, distance ? 1 / distance : 0]
})))

type Quantizer = {
  beginRow(row: number): void
  color(x: number, red: number, green: number, blue: number, coverage: number): number
}

export function luminance(red: number, green: number, blue: number) {
  return red + 0.7152 * (green - red) + 0.0722 * (blue - red)
}

function retroDistance(color: number, red: number, green: number, blue: number) {
  const r = red - retroRed[color]!
  const g = green - retroGreen[color]!
  const b = blue - retroBlue[color]!
  return r * r + g * g + b * b
}

function nearestRetro(red: number, green: number, blue: number) {
  // EGA has two RGB cubes with coordinates {0, 170} and {85, 255}.
  // Choose the closest corner of each and compare with the brown swatch.
  const brown = 6
  let dark = (red > 85 ? 4 : 0) | (green > 85 ? 2 : 0) | (blue > 85 ? 1 : 0)
  if (dark === brown) {
    // Brown replaces the dark yellow corner. Flip the channel closest to
    // the midpoint to find the nearest remaining corner of the dark cube.
    const r = red - 85
    const g = green - 85
    const b = 85 - blue
    dark = r <= g && r <= b ? 2 : g <= b ? 4 : 7
  }
  const light = 8 | (red > 170 ? 4 : 0) | (green > 170 ? 2 : 0) | (blue > 170 ? 1 : 0)
  const darkDistance = retroDistance(dark, red, green, blue)
  const lightDistance = retroDistance(light, red, green, blue)
  const brownDistance = retroDistance(brown, red, green, blue)
  if (brownDistance <= darkDistance && brownDistance <= lightDistance) return brown
  return lightDistance < darkDistance ? light : dark
}

function orderedRetro(red: number, green: number, blue: number, threshold: number) {
  const nearest = nearestRetro(red, green, blue)
  // The projection onto any other swatch is at most halfway from
  // the nearest one. Half the ordered cells can skip the pair search.
  if (threshold >= 0.5) return retro16[nearest]!
  const r = red - retroRed[nearest]!
  const g = green - retroGreen[nearest]!
  const b = blue - retroBlue[nearest]!
  if (r === 0 && g === 0 && b === 0) return retro16[nearest]!

  // Find the second swatch whose mixture with the nearest swatch best matches
  // the input. The projection fraction is its share of ordered cells.
  let other = nearest
  let fraction = 0
  let improvement = 0
  const directions = retroDirections[nearest]!
  for (let i = 0; i < directions.length; i += 4) {
    const projection = r * directions[i]! + g * directions[i + 1]! + b * directions[i + 2]!
    if (projection <= 0) continue
    // Because the first swatch is nearest, the fraction is at most 1/2.
    const mix = projection * directions[i + 3]!
    const score = projection * mix
    // Prefer the closer pair when mixtures match equally well.
    if (score > improvement + 1e-6 || (score >= improvement - 1e-6 && mix > fraction)) {
      other = i / 4
      fraction = mix
      improvement = score
    }
  }
  return retro16[threshold < fraction ? other : nearest]!
}

export function orderedThreshold(blueNoise: boolean) {
  const size = blueNoise ? blueNoiseSize : 4
  const mask = size - 1
  const ranks = blueNoise ? (blueNoiseRanks ??= Uint8Array.from(atob(blueNoiseTile), digit => digit.charCodeAt(0)))
    : bayerRanks
  const step = blueNoise ? 1 / 256 : 1 / (size * size)
  return (x: number, y: number) => (ranks[(y & mask) * size + (x & mask)]! + 0.5) * step
}

function createOrdered(palette: Dithering['palette'], blueNoise: boolean): Quantizer {
  const threshold = orderedThreshold(blueNoise)
  let row = 0
  const beginRow = (y: number) => { row = y }
  if (palette === 'retro16') {
    return {
      beginRow,
      color(x, red, green, blue) { return orderedRetro(red, green, blue, threshold(x, row)) },
    }
  }

  const shades = tonePalettes[palette]
  const levelsPerByte = (shades.length - 1) / 255
  return {
    beginRow,
    color(x, red, green, blue) {
      return shades[Math.floor(luminance(red, green, blue) * levelsPerByte + 1 - threshold(x, row))]!
    },
  }
}

function diffusionRows(cells: number, channels: number, atkinson: boolean) {
  // Two padding cells on either side absorb off-image taps.
  const length = (cells + 4) * channels
  let current = new Float32Array(length)
  let next = new Float32Array(length)
  let far = atkinson ? new Float32Array(length) : undefined

  function beginRow() {
    const previous = current
    current = next
    next = far ?? previous
    if (far) far = previous
    previous.fill(0)
    return current
  }

  // Atkinson distributes six eighths. Floyd–Steinberg distributes the full error.
  const diffuse = atkinson
    ? (index: number, error: number) => {
        const share = error / 8
        current[index + channels]! += share
        current[index + 2 * channels]! += share
        next[index - channels]! += share
        next[index]! += share
        next[index + channels]! += share
        far![index]! += share
      }
    : (index: number, error: number) => {
        const share = error / 16
        current[index + channels]! += 7 * share
        next[index - channels]! += 3 * share
        next[index]! += 5 * share
        next[index + channels]! += share
      }

  return { beginRow, diffuse }
}

function createDiffusion(palette: Dithering['palette'], cells: number, atkinson: boolean): Quantizer {
  if (palette === 'retro16') {
    const errors = diffusionRows(cells, 3, atkinson)
    let row: Float32Array
    return {
      beginRow() { row = errors.beginRow() },
      color(x, red, green, blue, coverage) {
        const index = (x + 2) * 3
        // Bound residuals for colors outside the palette's gamut.
        const r = Math.max(0, Math.min(255, red + row[index]!))
        const g = Math.max(0, Math.min(255, green + row[index + 1]!))
        const b = Math.max(0, Math.min(255, blue + row[index + 2]!))
        const tone = nearestRetro(r, g, b)
        errors.diffuse(index, (r - retroRed[tone]!) * coverage)
        errors.diffuse(index + 1, (g - retroGreen[tone]!) * coverage)
        errors.diffuse(index + 2, (b - retroBlue[tone]!) * coverage)
        return retro16[tone]!
      },
    }
  }

  // The Game Boy palette maps evenly spaced luminance levels to green swatches.
  const shades = tonePalettes[palette]
  const last = shades.length - 1
  const step = 255 / last
  const levelsPerByte = 1 / step
  const errors = diffusionRows(cells, 1, atkinson)
  let row: Float32Array
  return {
    beginRow() { row = errors.beginRow() },
    color(x, red, green, blue, coverage) {
      const index = x + 2
      const value = luminance(red, green, blue) + row[index]!
      const tone = Math.max(0, Math.min(last, Math.round(value * levelsPerByte)))
      errors.diffuse(index, (value - tone * step) * coverage)
      return shades[tone]!
    },
  }
}

function writeColor(data: Uint8ClampedArray, index: number, color: number, intensity: number) {
  const red = color >> 16
  const green = (color >> 8) & 255
  const blue = color & 255
  if (intensity === 1) {
    data[index] = red
    data[index + 1] = green
    data[index + 2] = blue
  } else {
    data[index] = data[index]! + intensity * (red - data[index]!)
    data[index + 1] = data[index + 1]! + intensity * (green - data[index + 1]!)
    data[index + 2] = data[index + 2]! + intensity * (blue - data[index + 2]!)
  }
}

export function blendDither(pixels: Uint8ClampedArray, palettePixels: Uint8ClampedArray, intensity: number) {
  if (intensity === 100) pixels.set(palettePixels)
  else {
    const mix = intensity / 100
    for (let i = 0; i < pixels.length; i++) pixels[i] = pixels[i]! + mix * (palettePixels[i]! - pixels[i]!)
  }
}

/**
 * Use one instance per frame, with full-width stripes in top-to-bottom order.
 * Every stripe except the last must end on a pixelSize boundary.
 */
export function createDither(settings: Dithering, scale: number): { pixelSize: number; apply(pixels: ImageData): void } | undefined {
  if (!settings.enabled || settings.intensity <= 0) return undefined

  const pixelSize = Math.max(1, Math.round(settings.pixelSize * scale))
  const intensity = Math.min(1, settings.intensity / 100)
  const { method, palette } = settings
  let state: Quantizer | undefined
  let row = 0

  return {
    pixelSize,
    apply({ data, width, height }) {
      const quantizer = state ??= method === 'atkinson' || method === 'floydSteinberg'
        ? createDiffusion(palette, Math.ceil(width / pixelSize), method === 'atkinson')
        : createOrdered(palette, method === 'blueNoise')
      const stride = width * 4
      if (pixelSize === 1) {
        // A cell with one pixel needs neither averaging nor a second pass.
        let index = 0
        for (let y = 0; y < height; y++) {
          quantizer.beginRow(row++)
          for (let x = 0; x < width; x++, index += 4) {
            const alpha = data[index + 3]!
            if (alpha === 0) continue
            const color = quantizer.color(x, data[index]!, data[index + 1]!, data[index + 2]!, alpha / 255)
            writeColor(data, index, color, intensity)
          }
        }
        return
      }

      for (let y = 0; y < height; y += pixelSize) {
        quantizer.beginRow(row++)
        const blockHeight = Math.min(pixelSize, height - y)
        const top = y * stride
        const bottom = top + blockHeight * stride
        for (let x = 0, cell = 0; x < width; x += pixelSize, cell++) {
          const blockWidth = Math.min(pixelSize, width - x)
          const left = x * 4
          const right = left + blockWidth * 4
          let red = 0, green = 0, blue = 0, alpha = 0
          for (let line = top; line < bottom; line += stride) {
            for (let i = line + left; i < line + right; i += 4) {
              const weight = data[i + 3]!
              red += data[i]! * weight
              green += data[i + 1]! * weight
              blue += data[i + 2]! * weight
              alpha += weight
            }
          }
          if (alpha === 0) continue

          // Less visible cells send proportionally less quantization error.
          const coverage = alpha / (255 * blockWidth * blockHeight)
          const color = quantizer.color(cell, red / alpha, green / alpha, blue / alpha, coverage)
          for (let line = top; line < bottom; line += stride) {
            for (let i = line + left; i < line + right; i += 4) {
              if (data[i + 3] !== 0) writeColor(data, i, color, intensity)
            }
          }
        }
      }
    },
  }
}

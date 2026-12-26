import { defaultCharacterSize, hasDatamosh, hasPermutation, type Lab } from '../editor/lab.ts'
import { luminance } from './dither.ts'
import { drawCharacters } from './labCharacters.ts'
import { quantize } from './labColor.ts'
import { emulateDisplay } from './labDisplays.ts'

function colorRank(key: Lab['sortKey'], luma: number, r: number, g: number, b: number) {
  // Keep the four decimal places of 8-bit RGB luminance. This also resolves
  // hue and saturation fractions for all 8-bit channel values.
  if (key === 'brightness') return Math.round(luma * 10000)
  const high = Math.max(r, g, b), low = Math.min(r, g, b)
  const chroma = high - low
  if (!chroma) return 0
  if (key === 'saturation') return Math.round(chroma / high * 255 * 10000)
  const sector = high === r ? (g - b) / chroma : high === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma
  return Math.round((sector < 0 ? sector + 6 : sector) / 6 * 255 * 10000)
}

function scanLines({ data, width, height }: ImageData, rows: boolean) {
  return {
    pixels: new Uint32Array(data.buffer, data.byteOffset, data.length / 4),
    length: rows ? width : height, lines: rows ? height : width,
    stride: rows ? 1 : width, lineStride: rows ? width : 1,
  }
}

function sortPixels(image: ImageData, { sortAxis, sortKey, sortThreshold }: Lab) {
  const { pixels, length, lines, stride, lineStride } = scanLines(image, sortAxis === 'rows')
  if (length < 2) return
  const { data } = image
  const ranks = new Uint32Array(length)
  const run = new Uint32Array(length)
  const order = new Uint32Array(length)
  const low = new Uint32Array(2048), high = new Uint32Array(2048)

  function sortRun(start: number, count: number) {
    if (count < 100) {
      // Short runs between threshold crossings cost less to sort in place.
      order[0] = 0
      for (let i = 1; i < count; i++) {
        let j = i
        while (j && ranks[order[j - 1]!]! > ranks[i]!) {
          order[j] = order[j - 1]!
          j--
        }
        order[j] = i
      }
      for (let i = 0; i < count; i++) pixels[start + i * stride] = run[order[i]!]!
      return
    }

    // All ranks fit in 22 bits. Two stable 11-bit passes keep ties in scan
    // order without packing an index into every key or allocating a view per run.
    low.fill(0)
    high.fill(0)
    for (let i = 0; i < count; i++) {
      low[ranks[i]! & 2047]!++
      high[ranks[i]! >>> 11]!++
    }
    let lowOffset = 0, highOffset = 0
    for (let i = 0; i < low.length; i++) {
      const lowSize = low[i]!, highSize = high[i]!
      low[i] = lowOffset
      high[i] = highOffset
      lowOffset += lowSize
      highOffset += highSize
    }
    for (let i = 0; i < count; i++) order[low[ranks[i]! & 2047]!++] = i
    for (let i = 0; i < count; i++) {
      const index = order[i]!
      const position = high[ranks[index]! >>> 11]!++
      pixels[start + position * stride] = run[index]!
    }
  }

  const threshold = sortThreshold / 100 * 255
  for (let line = 0; line < lines; line++) {
    const first = line * lineStride
    let count = 0
    for (let offset = 0; offset <= length; offset++) {
      const pixel = first + offset * stride
      const i = pixel * 4
      if (offset < length && data[i + 3]) {
        const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!
        const luma = luminance(r, g, b)
        if (luma >= threshold) {
          run[count] = pixels[pixel]!
          ranks[count] = colorRank(sortKey, luma, r, g, b)
          count++
          continue
        }
      }
      if (count > 1) sortRun(pixel - count * stride, count)
      count = 0
    }
  }
}

function randomUnit(index: number, seed: number) {
  let value = Math.imul(index + 1, 0x9e3779b1) + seed
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35)
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32
}

function datamosh({ data, width, height }: ImageData, block: number, strength: number) {
  const stride = 4 * width, columns = Math.ceil(width / block)
  const band = new Uint8ClampedArray(stride * Math.min(height, block))
  const spread = Math.max(1, Math.round(block * (0.25 + 2 * strength)))
  const hold = Math.max(2, Math.round(block * (0.15 + 0.65 * strength)))
  for (let top = 0, row = 0; top < height; top += block, row++) {
    const bottom = Math.min(top + block, height)
    // Blocks only sample their own unmodified horizontal band.
    band.set(data.subarray(top * stride, bottom * stride))
    for (let left = 0, column = 0; left < width; left += block, column++) {
      const index = row * columns + column
      if (randomUnit(index, 71) >= 0.3 + strength * 0.65) continue
      const shift = Math.round((randomUnit(index, 313) * 2 - 1) * spread)
      const right = Math.min(left + block, width)
      for (let y = top; y < bottom; y++) {
        const sourceRow = Math.floor((y - top) / hold) * hold * stride
        let i = y * stride + left * 4
        for (let x = left; x < right; x++, i += 4) {
          if (!data[i + 3]) continue
          const j = sourceRow + Math.max(0, Math.min(width - 1, x + shift)) * 4
          const mix = strength * band[j + 3]! / 255
          for (let c = 0; c < 3; c++) data[i + c] = data[i + c]! + mix * (band[j + c]! - data[i + c]!)
        }
      }
    }
  }
}

function permute(image: ImageData, { permutationDirection, permutationAmount, permutationSeed }: Lab) {
  const rows = permutationDirection === 'right' || permutationDirection === 'left'
  const forward = permutationDirection === 'right' || permutationDirection === 'down'
  const { pixels, length, lines, stride, lineStride } = scanLines(image, rows)
  if (length < 2) return
  const linePixels = new Uint32Array(length)
  const maxShift = Math.floor(length / 2)
  for (let line = 0; line < lines; line++) {
    const shift = Math.round((1 + Math.floor(randomUnit(line, permutationSeed) * maxShift)) * permutationAmount / 100)
    if (!shift) continue
    const first = line * lineStride
    for (let i = 0; i < length; i++) linePixels[i] = pixels[first + i * stride]!
    let source = forward ? length - shift : shift
    for (let i = 0; i < length; i++) {
      pixels[first + i * stride] = linePixels[source]!
      if (++source === length) source = 0
    }
  }
}

export function applyLab({ data, width, height, colorSpace }: ImageData, lab: Lab, scale = 1) {
  // Read native ImageData getters once. The hot cell and pixel loops share
  // the original buffer without crossing the browser API for each pixel.
  const image = { data, width, height, colorSpace }
  if (lab.sorting) sortPixels(image, lab)
  if (lab.quantization !== 'off') quantize(data, lab.quantization === 'automatic' ? lab.paletteSize : lab.customColors)
  if (hasDatamosh(lab)) datamosh(image, Math.max(1, Math.round(lab.moshBlock * scale)), lab.moshAmount / 100)
  if (hasPermutation(lab)) permute(image, lab)
  if (lab.character !== 'off') {
    const size = lab.characterSize ?? defaultCharacterSize(image, scale)
    drawCharacters(image, lab.character, size * scale)
  }
  if (lab.display !== 'off') emulateDisplay(image, lab.display, lab.persistence, scale)
}

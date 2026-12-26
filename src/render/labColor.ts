import type { Rect } from '../editor/geometry.ts'

export type Rgb = readonly [number, number, number]

export function writeRgb(data: Uint8ClampedArray, i: number, color: number) {
  data[i] = color >> 16
  data[i + 1] = (color >> 8) & 255
  data[i + 2] = color & 255
}

export function sampleCell({ data, width, height }: ImageData, cell: Rect): { rgb: Rgb, alpha: number } | undefined {
  const right = Math.min(width, cell.x + cell.width)
  const bottom = Math.min(height, cell.y + cell.height)
  let red = 0, green = 0, blue = 0, alpha = 0
  for (let y = cell.y; y < bottom; y++) {
    let i = (y * width + cell.x) * 4
    for (let x = cell.x; x < right; x++, i += 4) {
      const weight = data[i + 3]!
      red += data[i]! * weight
      green += data[i + 1]! * weight
      blue += data[i + 2]! * weight
      alpha += weight
    }
  }
  if (alpha) return {
    rgb: [red / alpha, green / alpha, blue / alpha],
    alpha: alpha / ((right - cell.x) * (bottom - cell.y)),
  }
}

// Negative samples mark transparent cells and do not contribute to nearby contours.
export function localDetail(tones: Float32Array, width: number, index: number) {
  const col = index % width
  let sum = 0, count = 0
  for (const neighbor of [col ? index - 1 : -1, col + 1 < width ? index + 1 : -1, index - width, index + width]) {
    const value = tones[neighbor]
    if (value !== undefined && value >= 0) {
      sum += value
      count++
    }
  }
  return count ? tones[index]! - sum / count : 0
}

export function fillCell({ data, width, height }: ImageData, cell: Rect, color: number) {
  const right = Math.min(width, cell.x + cell.width)
  const bottom = Math.min(height, cell.y + cell.height)
  for (let y = cell.y; y < bottom; y++) {
    let i = (y * width + cell.x) * 4
    for (let x = cell.x; x < right; x++, i += 4) {
      if (data[i + 3]) writeRgb(data, i, color)
    }
  }
}

export function nearestColor(palette: readonly number[], red: number, green: number, blue: number) {
  let best = palette[0]!, distance = Infinity
  for (const color of palette) {
    const r = red - (color >> 16), g = green - ((color >> 8) & 255), b = blue - (color & 255)
    const squared = r * r + g * g + b * b
    if (squared < distance) {
      best = color
      distance = squared
    }
  }
  return best
}

const binCount = 32 ** 3

function colorBin(r: number, g: number, b: number) {
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
}

type Sample = { rgb: Rgb, weight: number, bin: number }
type Channel = 0 | 1 | 2
const channels = [0, 1, 2] as const

function colorBox(samples: Sample[]) {
  const min = [255, 255, 255], max = [0, 0, 0], sum = [0, 0, 0]
  let weight = 0
  for (const sample of samples) {
    weight += sample.weight
    for (const channel of channels) {
      const value = sample.rgb[channel]
      min[channel] = Math.min(min[channel]!, value)
      max[channel] = Math.max(max[channel]!, value)
      sum[channel]! += value * sample.weight
    }
  }
  let axis: Channel = 0, spread = 0
  for (const channel of channels) {
    const range = max[channel]! - min[channel]!
    if (range > spread) {
      spread = range
      axis = channel
    }
  }
  const color = (Math.round(sum[0]! / weight) << 16) | (Math.round(sum[1]! / weight) << 8) | Math.round(sum[2]! / weight)
  return { samples, weight, axis, score: spread * spread * weight, color }
}

function automaticColors(data: Uint8ClampedArray, count: number) {
  // Accumulate visible colors into a bounded histogram before splitting by weighted medians.
  const bins = new Float64Array(binCount * 4)
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]!
    if (!alpha) continue
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!
    const index = colorBin(r, g, b) * 4
    bins[index]! += r * alpha
    bins[index + 1]! += g * alpha
    bins[index + 2]! += b * alpha
    bins[index + 3]! += alpha
  }
  const samples: Sample[] = []
  for (let bin = 0; bin < binCount; bin++) {
    const index = bin * 4, weight = bins[index + 3]!
    if (weight) samples.push({
      rgb: [bins[index]! / weight, bins[index + 1]! / weight, bins[index + 2]! / weight],
      weight, bin,
    })
  }
  if (!samples.length) return

  const boxes = [colorBox(samples)]
  while (boxes.length < count) {
    let best = 0
    for (let i = 1; i < boxes.length; i++) {
      if (boxes[i]!.score > boxes[best]!.score) best = i
    }
    const { samples: group, weight, axis, score } = boxes[best]!
    if (!score) break
    group.sort((a, b) => a.rgb[axis] - b.rgb[axis] || a.bin - b.bin)
    let split = 0, cumulative = 0
    do {
      cumulative += group[split++]!.weight
    } while (split < group.length - 1 && cumulative < weight / 2)
    boxes.splice(best, 1, colorBox(group.slice(0, split)), colorBox(group.slice(split)))
  }
  const palette = boxes.map(box => box.color)
  const lookup = new Uint32Array(binCount)
  for (const { rgb, bin } of samples) lookup[bin] = nearestColor(palette, ...rgb)
  return lookup
}

export function quantize(data: Uint8ClampedArray, palette: readonly number[] | number) {
  if (typeof palette === 'number') {
    const colors = automaticColors(data, palette)
    if (!colors) return
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) writeRgb(data, i, colors[colorBin(data[i]!, data[i + 1]!, data[i + 2]!)]!)
    }
  } else {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) writeRgb(data, i, nearestColor(palette, data[i]!, data[i + 1]!, data[i + 2]!))
    }
  }
}

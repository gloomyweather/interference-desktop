import type { Size } from '../editor/geometry.ts'

// Slide vertically first. Each column holds exact premultiplied sums for
// the current window, so the horizontal pass needs only one row of scratch.
export function boxRows(input: ImageData, target: Size, x: number, y: number, radius: number,
  consume: (row: number, rgb: Float32Array, alpha: Float32Array) => void) {
  const { width, height } = target
  const source = input.data, stride = input.width * 4
  const first = Math.max(0, x - radius), last = Math.min(input.width - 1, x + width - 1 + radius)
  const columns = new Uint32Array((last - first + 1) * 4)
  const rgb = new Float32Array(width * 3), opacity = new Float32Array(width)
  const area = (2 * radius + 1) ** 2

  for (let row = y - radius; row <= y + radius; row++) {
    let i = Math.max(0, Math.min(input.height - 1, row)) * stride + first * 4
    for (let k = 0; k < columns.length; k += 4, i += 4) {
      const a = source[i + 3]!
      columns[k] = columns[k]! + source[i]! * a
      columns[k + 1] = columns[k + 1]! + source[i + 1]! * a
      columns[k + 2] = columns[k + 2]! + source[i + 2]! * a
      columns[k + 3] = columns[k + 3]! + a
    }
  }
  for (let row = y; row < y + height; row++) {
    let red = 0, green = 0, blue = 0, alpha = 0
    for (let col = x - radius; col <= x + radius; col++) {
      const k = (Math.max(first, Math.min(last, col)) - first) * 4
      red += columns[k]!
      green += columns[k + 1]!
      blue += columns[k + 2]!
      alpha += columns[k + 3]!
    }
    let out = 0
    for (let col = x; col < x + width; col++) {
      const weight = alpha ? 1 / alpha : 0
      rgb[out++] = red * weight
      rgb[out++] = green * weight
      rgb[out++] = blue * weight
      opacity[col - x] = alpha / area
      const enter = (Math.min(last, col + radius + 1) - first) * 4
      const leave = (Math.max(first, col - radius) - first) * 4
      red += columns[enter]! - columns[leave]!
      green += columns[enter + 1]! - columns[leave + 1]!
      blue += columns[enter + 2]! - columns[leave + 2]!
      alpha += columns[enter + 3]! - columns[leave + 3]!
    }
    consume(row, rgb, opacity)
    if (row === y + height - 1) break
    let enter = Math.min(input.height - 1, row + radius + 1) * stride + first * 4
    let leave = Math.max(0, row - radius) * stride + first * 4
    for (let k = 0; k < columns.length; k += 4, enter += 4, leave += 4) {
      const a = source[enter + 3]!, b = source[leave + 3]!
      columns[k] = columns[k]! + source[enter]! * a - source[leave]! * b
      columns[k + 1] = columns[k + 1]! + source[enter + 1]! * a - source[leave + 1]! * b
      columns[k + 2] = columns[k + 2]! + source[enter + 2]! * a - source[leave + 2]! * b
      columns[k + 3] = columns[k + 3]! + a - b
    }
  }
}

// Local masks can overlap, so they still need the same immutable field.
export function boxBlur(input: ImageData, target: Size, x: number, y: number, radius: number, alpha?: Float32Array) {
  const result = new Float32Array(target.width * target.height * 3)
  boxRows(input, target, x, y, radius, (row, rgb, opacity) => {
    const offset = (row - y) * target.width
    result.set(rgb, offset * 3)
    alpha?.set(opacity, offset)
  })
  return result
}

// A triangular filter is two box filters. Delta tracks the sum to the
// right minus the sum to the left (centre included on the left). Add the
// entering sample to get the change in the weighted sum for each step.
function tentRow(input: Uint32Array, horizontal: Uint32Array, out: number, x: number, width: number, radius: number) {
  const end = input.length / 2 - 1
  let light = 0, alpha = 0, deltaLight = 0, deltaAlpha = 0
  for (let d = -radius; d <= radius; d++) {
    const i = 2 * Math.min(end, Math.max(0, x + d))
    const l = input[i]!, a = input[i + 1]!, weight = radius + 1 - Math.abs(d)
    light += weight * l
    alpha += weight * a
    deltaLight += d > 0 ? l : -l
    deltaAlpha += d > 0 ? a : -a
  }
  for (let col = x; col < x + width; col++) {
    horizontal[out++] = light
    horizontal[out++] = alpha
    const leave = 2 * Math.max(0, col - radius)
    const move = 2 * Math.min(end, col + 1)
    const enter = 2 * Math.min(end, col + radius + 1)
    deltaLight += input[enter]!
    deltaAlpha += input[enter + 1]!
    light += deltaLight
    alpha += deltaAlpha
    deltaLight += input[leave]! - 2 * input[move]!
    deltaAlpha += input[leave + 1]! - 2 * input[move + 1]!
  }
}

export function diffuseHighlights(source: ImageData, target: Size, x: number, y: number, radius: number) {
  const { data, width, height } = source
  const stride = 2 * target.width
  const intensity = new Uint32Array(width * 2)
  // Stream the horizontal pass into the vertical one in scanline order.
  // Keep the current window and the entering row in a circular buffer.
  const depth = Math.min(height, radius * 2 + 2)
  const horizontal = new Uint32Array(stride * depth)
  let next = Math.max(0, y - radius)
  function offset(row: number) {
    row = Math.min(height - 1, Math.max(0, row))
    const start = row % depth * stride
    if (row === next) {
      let i = row * width * 4
      for (let j = 0; j < intensity.length; j += 2, i += 4) {
        const luma = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!
        const emission = Math.max(0, (luma - 151) / 104) ** 2
        intensity[j] = Math.round(emission * luma) * data[i + 3]!
        intensity[j + 1] = data[i + 3]!
      }
      tentRow(intensity, horizontal, start, x, target.width, radius)
      next++
    }
    return start
  }

  // Bright highlights can exceed 32 bits after the second pass.
  const sums = new Float64Array(stride), delta = new Float64Array(stride)
  for (let d = -radius; d <= radius; d++) {
    const start = offset(y + d)
    const weight = radius + 1 - Math.abs(d)
    for (let i = 0; i < stride; i++) {
      const value = horizontal[start + i]!
      sums[i] = sums[i]! + weight * value
      delta[i] = delta[i]! + (d > 0 ? value : -value)
    }
  }
  const result = new Float32Array(target.width * target.height)
  let out = 0
  for (let row = y; row < y + target.height; row++) {
    const leave = offset(row - radius), move = offset(row + 1)
    const enter = offset(row + radius + 1)
    for (let i = 0; i < stride; i += 2) {
      const light = sums[i]!, alpha = sums[i + 1]!
      result[out++] = alpha ? light / alpha : 0
      const dl = delta[i]! + horizontal[enter + i]!, da = delta[i + 1]! + horizontal[enter + i + 1]!
      sums[i] = light + dl
      sums[i + 1] = alpha + da
      delta[i] = dl + horizontal[leave + i]! - 2 * horizontal[move + i]!
      delta[i + 1] = da + horizontal[leave + i + 1]! - 2 * horizontal[move + i + 1]!
    }
  }
  return result
}

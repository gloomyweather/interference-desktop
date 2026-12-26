import type { Rect } from '../editor/geometry.ts'
import { diffuseHighlights } from './blur.ts'
import type { Pass } from './detail.ts'

export function vignettePass(frame: Rect, strength: number): Pass {
  const centerX = frame.x + frame.width / 2, centerY = frame.y + frame.height / 2
  const endpoint = strength > 0 ? 255 : 0
  const gain = Math.abs(strength) * 0.72
  return {
    radius: 0,
    apply(source, target, x, y, area) {
      const input = source.data, output = target.data
      let out = 0
      for (let row = 0; row < target.height; row++) {
        let i = ((y + row) * source.width + x) * 4
        const fy = area.y + row + 0.5
        const dy = 2 * (fy - centerY) / frame.height
        for (let col = 0; col < target.width; col++, i += 4) {
          const fx = area.x + col + 0.5
          const dx = 2 * (fx - centerX) / frame.width
          const t = Math.abs(dx) <= 1 && Math.abs(dy) <= 1
            ? Math.min(1, Math.max(0, (dx * dx + dy * dy - 0.22) / 1.45)) : 0
          const weight = gain * t * t * (3 - 2 * t)
          for (let channel = 0; channel < 3; channel++) {
            const value = input[i + channel]!
            output[out++] = value + weight * (endpoint - value)
          }
          output[out++] = input[i + 3]!
        }
      }
    },
  }
}

export function aberrationPass(frame: Rect, strength: number): Pass {
  const centerX = frame.x + frame.width / 2, centerY = frame.y + frame.height / 2
  return {
    radius: Math.ceil(strength),
    apply(source, target, x, y, area) {
      const input = source.data, output = target.data
      const sourceX = area.x - x, sourceY = area.y - y
      const stride = source.width * 4
      const { x: left, y: top } = frame
      const right = frame.x + frame.width - 1, bottom = frame.y + frame.height - 1
      const sample = (sx: number, sy: number, channel: number, fallback: number) => {
        sx = Math.min(right, Math.max(left, sx))
        sy = Math.min(bottom, Math.max(top, sy))
        const ix = Math.floor(sx), iy = Math.floor(sy)
        // Compute fractional weights in frame coordinates before shifting into a strip.
        const i = (iy - sourceY) * stride + (ix - sourceX) * 4
        const j = ix < right ? i + 4 : i
        const k = iy < bottom ? i + stride : i
        const l = k + (j - i)
        const u = sx - ix, v = sy - iy
        const a = (1 - u) * (1 - v) * input[i + 3]!
        const b = u * (1 - v) * input[j + 3]!
        const c = (1 - u) * v * input[k + 3]!
        const d = u * v * input[l + 3]!
        const weight = a + b + c + d
        const color = a * input[i + channel]! + b * input[j + channel]! +
          c * input[k + channel]! + d * input[l + channel]!
        return (color + (255 - weight) * fallback) / 255
      }
      let out = 0
      for (let row = 0; row < target.height; row++) {
        let i = ((y + row) * source.width + x) * 4
        const dy = 2 * (area.y + row + 0.5 - centerY) / frame.height
        for (let col = 0; col < target.width; col++, i += 4) {
          const fx = area.x + col, fy = area.y + row
          const dx = 2 * (fx + 0.5 - centerX) / frame.width
          const r = input[i]!, b = input[i + 2]!
          const inside = Math.abs(dx) <= 1 && Math.abs(dy) <= 1
          output[out++] = inside ? sample(fx - dx * strength, fy - dy * strength, 0, r) : r
          output[out++] = input[i + 1]!
          output[out++] = inside ? sample(fx + dx * strength, fy + dy * strength, 2, b) : b
          output[out++] = input[i + 3]!
        }
      }
    },
  }
}

export function glowPass(radius: number, strength: number, warm: boolean, fields?: Map<number, Float32Array>): Pass {
  const green = warm ? 0.27 : 1, blue = warm ? 0.12 : 1
  return {
    radius,
    apply(source, target, x, y, area) {
      let glow = fields?.get(area.y)
      if (!glow) {
        glow = diffuseHighlights(source, target, x, y, radius)
        fields?.set(area.y, glow)
      }
      const input = source.data, output = target.data
      let out = 0, light = 0
      for (let row = y; row < y + target.height; row++) {
        let i = (row * source.width + x) * 4
        for (let col = 0; col < target.width; col++, i += 4) {
          const gain = strength * glow[light++]! / 255
          const r = input[i]!, g = input[i + 1]!, b = input[i + 2]!
          output[out++] = r + (255 - r) * gain
          output[out++] = g + (255 - g) * gain * green
          output[out++] = b + (255 - b) * gain * blue
          output[out++] = input[i + 3]!
        }
      }
    },
  }
}

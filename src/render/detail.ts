import { fullFrame, type Rect, type Size } from '../editor/geometry.ts'
import type { Adjustments } from '../editor/parameters.ts'
import { boxRows } from './blur.ts'
import { sharpen } from './sharpness.ts'
import { aberrationPass, glowPass, vignettePass } from './optics.ts'

export function padRegion(area: Rect, bounds: Size, radius: number): Rect {
  const x = Math.max(0, area.x - radius)
  const y = Math.max(0, area.y - radius)
  return {
    x, y,
    width: Math.min(bounds.width, area.x + area.width + radius) - x,
    height: Math.min(bounds.height, area.y + area.height + radius) - y,
  }
}

export interface Pass {
  radius: number
  apply(source: ImageData, target: ImageData, x: number, y: number, area: Rect): void
}

export interface GlowCache {
  effect: 'halation' | 'bloom'
  fields: Map<number, Float32Array>
}

function clarityPass(radius: number, strength: number): Pass {
  return {
    radius,
    apply(source, target, x, y) {
      const input = source.data, output = target.data
      let out = 0
      boxRows(source, target, x, y, radius, (row, local) => {
        let average = 0
        let i = (row * source.width + x) * 4
        for (let col = 0; col < target.width; col++, i += 4) {
          const contrast = 0.2126 * (input[i]! - local[average++]!) +
            0.7152 * (input[i + 1]! - local[average++]!) + 0.0722 * (input[i + 2]! - local[average++]!)
          // Limit the lift around existing strong edges.
          const delta = strength * contrast / (1 + Math.abs(contrast) / 24)
          output[out++] = input[i]! + delta
          output[out++] = input[i + 1]! + delta
          output[out++] = input[i + 2]! + delta
          output[out++] = input[i + 3]!
        }
      })
    },
  }
}

function noisePass(strength: number): Pass {
  const weights = Float32Array.from({ length: 256 }, (_, difference) => 1 / (1 + (difference / 22) ** 4))
  return {
    radius: 1,
    apply(source, target, x, y) {
      const input = source.data, output = target.data
      const stride = source.width * 4
      // Adjacent pixels share the same colour distance, but the neighbour's
      // alpha is applied separately on each side.
      function similarity(i: number, j: number) {
        return weights[Math.max(Math.abs(input[i]! - input[j]!), Math.abs(input[i + 1]! - input[j + 1]!),
          Math.abs(input[i + 2]! - input[j + 2]!))]!
      }
      const vertical = new Float32Array(target.width)
      if (y > 0) {
        let i = y * stride + x * 4
        for (let col = 0; col < target.width; col++, i += 4) vertical[col] = similarity(i, i - stride)
      }
      let out = 0
      for (let row = y; row < y + target.height; row++) {
        const above = row === 0 ? 0 : stride
        const below = row === source.height - 1 ? 0 : stride
        let i = row * stride + x * 4
        let horizontal = x > 0 ? similarity(i, i - 4) : 0
        for (let col = 0; col < target.width; col++, i += 4) {
          const r = input[i]!, g = input[i + 1]!, b = input[i + 2]!
          const left = col + x === 0 ? i : i - 4
          const right = col + x === source.width - 1 ? i : i + 4
          const top = i - above, bottom = i + below
          const wl = horizontal * input[left + 3]! / 255
          const wt = vertical[col]! * input[top + 3]! / 255
          horizontal = right === i ? 0 : similarity(i, right)
          vertical[col] = below ? similarity(i, bottom) : 0
          const wr = horizontal * input[right + 3]! / 255
          const wb = vertical[col]! * input[bottom + 3]! / 255
          const total = 1 + wl + wr + wt + wb
          const red = r + wl * input[left]! + wr * input[right]! + wt * input[top]! + wb * input[bottom]!
          const green = g + wl * input[left + 1]! + wr * input[right + 1]! + wt * input[top + 1]! + wb * input[bottom + 1]!
          const blue = b + wl * input[left + 2]! + wr * input[right + 2]! + wt * input[top + 2]! + wb * input[bottom + 2]!
          output[out++] = r + strength * (red / total - r)
          output[out++] = g + strength * (green / total - g)
          output[out++] = b + strength * (blue / total - b)
          output[out++] = input[i + 3]!
        }
      }
    },
  }
}

function blurPass(radius: number, strength: number): Pass {
  return {
    radius,
    apply(source, target, x, y) {
      const input = source.data, output = target.data
      let out = 0
      boxRows(source, target, x, y, radius, (row, averages, alpha) => {
        let average = 0
        let i = (row * source.width + x) * 4
        for (let col = 0; col < target.width; col++, i += 4) {
          const blurred = strength * alpha[col]!
          const original = (1 - strength) * input[i + 3]!
          const opacity = blurred + original
          const gain = opacity ? 1 / opacity : 0
          output[out++] = (input[i]! * original + averages[average++]! * blurred) * gain
          output[out++] = (input[i + 1]! * original + averages[average++]! * blurred) * gain
          output[out++] = (input[i + 2]! * original + averages[average++]! * blurred) * gain
          output[out++] = opacity
        }
      })
    },
  }
}

function grainPass(strength: number, seed: number, scale: number): Pass {
  return {
    radius: 0,
    apply(source, target, x, y, area) {
      const input = source.data, output = target.data
      let out = 0
      for (let row = 0; row < target.height; row++) {
        let i = ((y + row) * source.width + x) * 4
        const rowSeed = seed ^ Math.imul(Math.floor((area.y + row) / scale), 0x9e3779b1)
        for (let col = 0; col < target.width; col++, i += 4) {
          let pattern = rowSeed ^ Math.imul(Math.floor((area.x + col) / scale), 0x85ebca77)
          pattern = Math.imul(pattern ^ (pattern >>> 16), 0x7feb352d)
          pattern = Math.imul(pattern ^ (pattern >>> 15), 0x846ca68b)
          const samples = pattern ^ (pattern >>> 16)
          const r = input[i]!, g = input[i + 1]!, b = input[i + 2]!
          const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
          // A triangular distribution and gentler grain near black and white.
          const noise = ((samples & 255) + ((samples >>> 8) & 255)) / 255 - 1
          const delta = strength * noise * (8 + 22 * 4 * luma * (1 - luma))
          output[out++] = r + delta
          output[out++] = g + delta
          output[out++] = b + delta
          output[out++] = input[i + 3]!
        }
      }
    },
  }
}

export function createDetail(values: Adjustments, bounds: Size, scale: number, frame = fullFrame(bounds), cache?: GlowCache) {
  const passes: Pass[] = []
  if (values.noiseReduction) passes.push(noisePass(values.noiseReduction / 100))
  if (values.clarity) passes.push(clarityPass(Math.max(1, Math.round(6 * scale)), values.clarity / 100))
  if (values.sharpness) passes.push({
    radius: 1,
    apply(source, target, x, y) { sharpen(source, target, values.sharpness, x, y) },
  })
  if (values.blur) passes.push(blurPass(Math.max(1, Math.round(12 * scale)), values.blur / 100))
  if (values.halation) passes.push(glowPass(Math.max(1, Math.round(12 * scale)), values.halation / 100, true,
    cache?.effect === 'halation' ? cache.fields : undefined))
  if (values.bloom) passes.push(glowPass(Math.max(1, Math.round(28 * scale)), values.bloom / 100, false,
    cache?.effect === 'bloom' ? cache.fields : undefined))
  if (values.chromaticAberration) passes.push(aberrationPass(frame, 10 * scale * values.chromaticAberration / 100))
  if (values.vignette) passes.push(vignettePass(frame, values.vignette / 100))
  if (values.grain) passes.push(grainPass(values.grain / 100 * Math.sqrt(scale), values.grainSeed, scale))
  if (!passes.length) return

  const padding = passes.reduce((sum, pass) => sum + pass.radius, 0)
  return {
    padding,
    apply(source: ImageData, target: ImageData, inputArea: Rect, area: Rect) {
      let remaining = padding
      for (const pass of passes) {
        remaining -= pass.radius
        const next = padRegion(area, bounds, remaining)
        const output = pass === passes.at(-1) ? target : new ImageData(next.width, next.height)
        pass.apply(source, output, next.x - inputArea.x, next.y - inputArea.y, next)
        source = output
        inputArea = next
      }
    },
  }
}

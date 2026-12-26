import {
  hasToneOrColorBeyondExposure, type Adjustments, type Transfer,
} from '../editor/parameters.ts'
import { applyLevels, exposureLevels } from './exposure.ts'

function toneCurve(values: Adjustments, exposedWhite: number) {
  const { brilliance, brightness, contrast, highlights, shadows, whites, blacks } = values

  function baseTone(x: number) {
    // Lift dark detail, protect highlights and add midtone contrast.
    const t = 2 * x - 1
    x += brilliance / 100 * (1 - t * t) * (0.02 + 0.08 * t - 0.30 * t ** 3)
    // Ease into white when brightening and black when darkening.
    const distance = brightness > 0 ? x : 1 - x
    x += brightness * 0.8 / 255 * (1 - distance * distance)
    return x + contrast / 100 * (x - 0.5) * (contrast > 0 ? 2 * x * (1 - x) : 0.8)
  }

  // Use the levels that exposed black and white reach after the global tone controls.
  const low = baseTone(0)
  const high = baseTone(exposedWhite / 255)
  const range = high - low
  const shadowStrength = shadows / 100 * 0.44
  const highlightStrength = highlights / 100 * 0.44
  const whiteStrength = whites / 100 * 0.11
  const blackStrength = blacks / 100 * 0.11
  const curve = new Float64Array(256)
  for (let i = 0; i < curve.length; i++) {
    const x = baseTone(i / 255)
    const position = Math.min(1, Math.max(0, (x - low) / range))
    // Each half peaks a quarter of the way from its endpoint, leaving both endpoints fixed.
    const half = Math.abs(2 * position - 1)
    const detailShift = (position < 0.5 ? shadowStrength : highlightStrength) * half * (1 - half)
    const adjustedPosition = position + detailShift
    const whiteWeight = Math.max(0, 4 * adjustedPosition - 3)
    const blackWeight = Math.max(0, 1 - 4 * adjustedPosition)
    const endpoints = whiteStrength * whiteWeight ** 2 + blackStrength * blackWeight ** 2
    curve[i] = 255 * (x + range * (detailShift + endpoints))
  }
  return curve
}

type Correction = (source: Uint8ClampedArray, output: Uint8ClampedArray) => void

function compileTransfer({ light, color, red, green, blue }: Transfer): Correction {
  return (source, output) => {
    for (let i = 0; i < source.length; i += 4) {
      const r = source[i]!, g = source[i + 1]!, b = source[i + 2]!
      const shift = (light - color) * (0.2126 * r + 0.7152 * g + 0.0722 * b)
      output[i] = color * r + shift + red
      output[i + 1] = color * g + shift + green
      output[i + 2] = color * b + shift + blue
      output[i + 3] = source[i + 3]!
    }
  }
}

// Compile once per frame. Export reuses the tables for every strip, in place.
export function compileAdjustments(values: Adjustments): Correction | undefined {
  if (values.paletteTransfer) {
    const { paletteTransfer, ...base } = values
    const transfer = compileTransfer(paletteTransfer)
    const correct = compileAdjustments(base)
    if (!correct) return transfer
    return (source, output) => {
      correct(source, output)
      transfer(output, output)
    }
  }
  // The original v1 library stored its transfer before the tone controls.
  if (values.transfer) {
    const { transfer, ...rest } = values
    const apply = compileTransfer(transfer)
    const correct = compileAdjustments(rest)
    return (source, output) => {
      apply(source, output)
      correct?.(output, output)
    }
  }
  const beyondExposure = hasToneOrColorBeyondExposure(values)
  if (!values.exposure && !beyondExposure) return
  const levels = exposureLevels(values.exposure)
  if (!beyondExposure) return (source, output) => applyLevels(source, output, levels)
  const curve = toneCurve(values, levels[255]!)
  const { warmth, tint, saturation, vibrance, blackAndWhite } = values
  const red = levels.map(x => x * (1 + warmth * 0.0024 + tint * 0.0016))
  const green = levels.map(x => x * (1 - tint * 0.0016))
  const blue = levels.map(x => x * (1 - warmth * 0.0024 + tint * 0.0016))
  if (!blackAndWhite && !saturation && !vibrance && curve.every((value, i) => value === i)) {
    // White balance alone is three independent channel lookups.
    return (source, output) => {
      for (let i = 0; i < source.length; i += 4) {
        output[i] = red[source[i]!]!
        output[i + 1] = green[source[i + 1]!]!
        output[i + 2] = blue[source[i + 2]!]!
        output[i + 3] = source[i + 3]!
      }
    }
  }
  const chroma = blackAndWhite ? 0 : 1 + saturation / 100
  return (source, output) => {
    for (let i = 0; i < source.length; i += 4) {
      const r = red[source[i]!]!, g = green[source[i + 1]!]!, b = blue[source[i + 2]!]!
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      // Luma is fractional on colour gradients. A nearest-level offset can
      // make the next brighter pixel darker where the curve compresses tones.
      const lower = Math.min(254, Math.floor(luma))
      const tone = curve[lower]! + (luma - lower) * (curve[lower + 1]! - curve[lower]!)
      let scale = chroma
      if (vibrance) {
        // The inverse of HSV saturation is zero for fully saturated pixels.
        const muted = Math.min(r, g, b) / Math.max(1, r, g, b)
        scale *= 1 + vibrance / 100 * muted * muted
      }
      output[i] = tone + scale * (r - luma)
      output[i + 1] = tone + scale * (g - luma)
      output[i + 2] = tone + scale * (b - luma)
      output[i + 3] = source[i + 3]!
    }
  }
}

import { orientedSize, sameProjection, type Geometry, type Rect, type Size } from '../editor/geometry'
import type { LocalEdit } from '../editor/local'
import type { Adjustments } from '../editor/parameters'
import { compileAdjustments } from './adjustments'
import { histogram } from './histogram'
import { project } from './project'
import { createDetail, padRegion, type GlowCache } from './detail'
import { copyPixels, createLocal, localSampler } from './local'

export interface PreviewTask {
  source?: { data: Uint8ClampedArray<ArrayBuffer>, width: number, top: number }
  output: Uint8ClampedArray<ArrayBuffer>
  size: Size
  scale: number
  countHistogram: boolean
  glow?: GlowCache['effect']
  top: number
  region: Rect
  geometry: Geometry
  projection?: Geometry
  adjustments: Adjustments
  local: readonly LocalEdit[]
  originalSize: Size
}

export interface PreviewStrip {
  pixels: Uint8ClampedArray<ArrayBuffer>
  bins: Float64Array
}

let source: ImageData
let sourceTop = 0
let opaque = false
let projected: { geometry: Geometry, pixels: ImageData, top: number, padding: number } | undefined
let adjusted: ImageData | undefined
let glow: GlowCache | undefined
let surface: OffscreenCanvasRenderingContext2D | undefined

function count(pixels: ImageData, top: number, region: Rect) {
  const y = Math.max(0, region.y - top)
  const height = Math.min(pixels.height, region.y + region.height - top) - y
  if (height <= 0) return new Float64Array(256)
  if (opaque && region.width === pixels.width && height === pixels.height) return histogram(pixels)
  // Match the rounded, premultiplied colours the user sees on the main canvas.
  if (!surface || surface.canvas.width !== pixels.width || surface.canvas.height !== pixels.height) {
    surface = new OffscreenCanvas(pixels.width, pixels.height).getContext('2d', { willReadFrequently: true })!
  }
  surface.putImageData(pixels, 0, 0)
  const visible = surface.getImageData(region.x, y, region.width, height)
  if (surface.isContextLost?.()) throw new Error('Preview canvas lost')
  return histogram(visible)
}

self.onmessage = ({ data }: MessageEvent<PreviewTask>) => {
  const { top, projection, geometry, size, scale, adjustments, originalSize } = data
  const { width } = size
  const output = new ImageData(data.output, width)
  if (data.source) {
    source = new ImageData(data.source.data, data.source.width)
    sourceTop = data.source.top
    projected = undefined
    opaque = true
    for (let i = 3; i < source.data.length; i += 4) {
      if (source.data[i] !== 255) {
        opaque = false
        break
      }
    }
  }

  if (data.glow !== glow?.effect) glow = data.glow && { effect: data.glow, fields: new Map() }
  const detail = createDetail(adjustments, size, scale, data.region, glow)
  const local = createLocal(data.local, originalSize, orientedSize(size, geometry), geometry, scale)
  const localRadius = local?.padding ?? 0
  const padding = (detail?.padding ?? 0) + localRadius
  const strip = { x: 0, y: top, width, height: output.height }
  const area = padRegion(strip, size, padding)
  let input = source, start = sourceTop
  if (projection) {
    if (!projected || !sameProjection(projected.geometry, projection) || projected.padding < padding) {
      const last = projected?.pixels
      const pixels = last?.width === area.width && last.height === area.height
        ? last : new ImageData(area.width, area.height)
      project(source, pixels, projection, 0, area.y)
      projected = { pixels, geometry: projection, top: area.y, padding }
    }
    input = projected.pixels
    start = projected.top
  }
  const first = (area.y - start) * width * 4
  const rows = input.data.subarray(first, first + area.height * width * 4)
  const correct = compileAdjustments(adjustments)
  let localized: ImageData | undefined
  if (local) {
    const required = detail ? padRegion(strip, size, detail.padding) : strip
    const sampler = data.local.some(edit => edit.tool === 'healing')
      ? localSampler(source, originalSize, projection ? undefined : geometry) : undefined
    localized = new ImageData(rows.slice(), width)
    local.apply(localized, area, required, sampler)
  }
  if (detail) {
    input = localized ?? new ImageData(rows, width)
    if (correct) {
      if (adjusted?.width !== input.width || adjusted.height !== input.height) {
        adjusted = new ImageData(input.width, input.height)
      }
      correct(input.data, adjusted.data)
      input = adjusted
    }
    detail.apply(input, output, area, strip)
  } else {
    const result = localized && localRadius ? copyPixels(localized, area, strip).data : localized?.data ?? rows
    if (correct) correct(result, output.data)
    else output.data.set(result)
  }
  const bins = data.countHistogram ? count(output, top, data.region) : new Float64Array(0)
  const result: PreviewStrip = { pixels: output.data, bins }
  self.postMessage(result, { transfer: [output.data.buffer] })
}

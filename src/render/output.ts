import type { Edits } from '../editor/history'
import { hasLab } from '../editor/lab'
import { fullFrame, orientedSize, type Size } from '../editor/geometry'
import { sizeError, type OutputOptions } from '../editor/output'
import { drawGeometry } from './geometry'
import { needsProjection, project } from './project'
import { compileAdjustments } from './adjustments'
import { createDetail, padRegion, type GlowCache } from './detail'
import { blendDither, createDither } from './dither'
import { copyPixels, createLocal, localSampler } from './local'
import { applyLab } from './lab'

type Surface = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type SurfaceFactory<T extends Surface = Surface> = (width: number, height: number, willReadFrequently: boolean) => T

export interface OutputCache {
  glow?: GlowCache
  dither?: { input: ImageData, quantized: ImageData }[]
  lab?: { input?: ImageData }
}

function readOriginal(image: ImageBitmap, create: SurfaceFactory<Surface>) {
  const context = create(image.width, image.height, true)
  try {
    context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, image.width, image.height)
    if (context.isContextLost?.()) throw new Error('Source canvas lost')
    return pixels
  } finally {
    context.canvas.width = 0
  }
}

export function renderOutputSurface<T extends Surface>(image: ImageBitmap, edits: Edits,
  create: SurfaceFactory<T>, cache?: OutputCache) {
  const { geometry, lab } = edits
  const { width, height } = geometry.crop ?? orientedSize(image, geometry)
  const context = create(width, height, true)
  try {
    if (!cache?.lab?.input) drawBase(context, image, edits, create, cache)
    if (hasLab(lab)) {
      // Lab sees the canvas round-trip, including premultiplied alpha rounding.
      // Keep that input immutable across destructive, whole-frame Lab passes.
      const pixels = cache?.lab?.input ?? context.getImageData(0, 0, width, height)
      if (cache?.lab) cache.lab.input = pixels
      const output = cache?.lab ? new ImageData(pixels.data.slice(), width) : pixels
      applyLab(output, lab)
      context.putImageData(output, 0, 0)
    }
    if (context.isContextLost?.()) throw new Error('Output canvas lost')
    return context
  } catch (error) {
    context.canvas.width = 0
    throw error
  }
}

function drawBase(context: Surface, image: ImageBitmap, { adjustments, geometry, local: localEdits }: Edits,
  create: SurfaceFactory, cache?: OutputCache) {
  const settings = adjustments.dithering
  const storedDither = cache?.dither
  if (storedDither?.length) {
    // Both endpoints are pre-canvas bytes. Blending a previous preview would
    // accumulate rounding errors, especially around translucent edges.
    let y = 0
    for (const { input, quantized } of storedDither) {
      const pixels = new ImageData(input.data.slice(), input.width)
      blendDither(pixels.data, quantized.data, settings.intensity)
      context.putImageData(pixels, 0, y)
      y += pixels.height
    }
    return
  }
  const bounds = orientedSize(image, geometry)
  const area = geometry.crop ?? fullFrame(bounds)
  const { width, height } = area
  const detail = createDetail(adjustments, bounds, 1, area, cache?.glow)
  const local = createLocal(localEdits, image, image, geometry, 1)
  const dither = createDither(storedDither ? { ...settings, intensity: 100 } : settings, 1)
  let scratch: Surface | undefined
  try {
    const projection = needsProjection(geometry)
    const healing = localEdits.some(edit => edit.tool === 'healing')
    const original = projection || healing ? readOriginal(image, create) : undefined
    const sampler = healing && original ? localSampler(original, image) : undefined
    const localPadding = local?.padding ?? 0
    if (!projection) {
      if (detail || localPadding) scratch = create(1, 1, true)
      else drawGeometry(context, image, geometry, area)
    }
    const correct = compileAdjustments(adjustments)
    if (projection || correct || detail || dither || local) {
      // Limit temporary output storage to strips. Projection needs random access to the source.
      // Keep each pixel cell intact and preserve diffusion across strips.
      const step = dither?.pixelSize ?? 1
      const rows = 256 - 256 % step
      for (let y = 0; y < height; y += rows) {
        const count = Math.min(rows, height - y)
        const strip = { x: area.x, y: area.y + y, width, height: count }
        const required = detail ? padRegion(strip, bounds, detail.padding) : strip
        const input = localPadding ? padRegion(required, bounds, localPadding) : required
        let pixels: ImageData
        if (projection && original) {
          pixels = new ImageData(input.width, input.height)
          project(original, pixels, geometry, input.x, input.y)
        } else if (scratch) {
          if (scratch.canvas.width !== input.width) scratch.canvas.width = input.width
          if (scratch.canvas.height !== input.height) scratch.canvas.height = input.height
          drawGeometry(scratch, image, geometry, input)
          pixels = scratch.getImageData(0, 0, input.width, input.height)
          if (scratch.isContextLost?.()) throw new Error('Source strip canvas lost')
        } else {
          pixels = context.getImageData(0, y, width, count)
        }
        local?.apply(pixels, input, required, sampler)
        correct?.(pixels.data, pixels.data)
        if (detail) {
          const output = new ImageData(width, count)
          detail.apply(pixels, output, input, strip)
          pixels = output
        } else if (localPadding) {
          pixels = copyPixels(pixels, input, strip)
        }
        if (dither && storedDither) {
          const quantized = new ImageData(pixels.data.slice(), width)
          dither.apply(quantized)
          storedDither.push({ input: new ImageData(pixels.data.slice(), width), quantized })
          blendDither(pixels.data, quantized.data, settings.intensity)
        } else {
          dither?.apply(pixels)
        }
        context.putImageData(pixels, 0, y)
      }
    }
  } finally {
    if (scratch) scratch.canvas.width = 0
  }
}

// Resize only after full-resolution effects. Both preview and copy use this sampling order.
export function renderSized<T extends Surface>(image: ImageBitmap, edits: Edits, { width, height }: Size,
  create: SurfaceFactory<T>, cache?: OutputCache) {
  const source = renderOutputSurface(image, edits, create, cache)
  if (source.canvas.width === width && source.canvas.height === height) return source
  let target: T | undefined
  try {
    target = create(width, height, true)
    target.imageSmoothingQuality = 'high'
    target.drawImage(source.canvas, 0, 0, width, height)
    if (target.isContextLost?.()) throw new Error('Resize canvas lost')
    return target
  } catch (error) {
    if (target) target.canvas.width = 0
    throw error
  } finally {
    source.canvas.width = 0
  }
}

export function renderOutput(image: ImageBitmap, edits: Edits, options: OutputOptions, create: SurfaceFactory) {
  const original = edits.geometry.crop ?? orientedSize(image, edits.geometry)
  const error = sizeError(options, original)
  if (error) throw new RangeError(error.message)
  const target = renderSized(image, edits, options, create)
  try {
    if (options.format === 'JPEG') {
      target.globalCompositeOperation = 'destination-over'
      target.fillStyle = '#fff'
      target.fillRect(0, 0, options.width, options.height)
    }
    if (target.isContextLost?.()) throw new Error('Output canvas lost')
    return target.canvas
  } catch (error) {
    target.canvas.width = 0
    throw error
  }
}

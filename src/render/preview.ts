import type { Profile } from '../editor/analysis'
import type { Edits } from '../editor/history'
import { hasDithering } from '../editor/dithering'
import { hasLab, sameLab, type Lab } from '../editor/lab'
import {
  fullFrame, identity, orientedSize, sameGeometry, sameProjection, sameRect, type Geometry, type Rect, type Size,
} from '../editor/geometry'
import { drawGeometry } from './geometry'
import { needsProjection, projectFrame } from './project'
import {
  detailParameters, hasToneOrColorBeyondExposure, neutralAdjustments, sameAdjustments,
  sameAdjustmentsBeforeDither, usesCropCoordinates,
} from '../editor/parameters'
import { compileAdjustments } from './adjustments'
import { createDetail } from './detail'
import { createStripRenderer } from './previewStrips'
import { createSurface } from './canvas'
import { histogram, selectionHistogram, type SelectionHistogram } from './histogram'
import { createDither } from './dither'
import { usesScreenGrid } from './labDisplays'
import type { DitherResult, DitherTask } from './dither.worker'
import { nativePixels, profile, type ProfileTask } from './native'
import { applyLab } from './lab'
import type { LabDraftTask, NativePreviewTask } from './nativePreview.worker'
import { createLocal, hasLocalPixels, localSampler } from './local'
import { canvasWorkers, createNativeWorker, requestWorker, runNativeTask } from './workers'

const maxSide = 2560
const interactiveSide = 1280
const previewStripPixels = 500_000
const interactiveStripPixels = 160_000

interface FrameMapping {
  geometry: Geometry
  source: Size
  area: Rect
  raster?: { source: Size, area: Rect }
}

export function resize(image: ImageBitmap | HTMLCanvasElement, limit: number) {
  const scale = Math.min(1, limit / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  // Match renderSized's sampling path. WebKit can round edge colors
  // differently on an accelerated canvas when reopening the same PNG.
  const context = createSurface(width, height, true)
  const { canvas } = context
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  if (context.isContextLost?.()) throw new Error('Preview canvas lost')
  return { canvas, pixels }
}

export function renderPreview(image: ImageBitmap, file: File) {
  const { canvas, pixels } = resize(image, maxSide)
  const size = { width: image.width, height: image.height }
  const mapping: FrameMapping = { geometry: identity, source: size, area: fullFrame(size) }
  return { canvas, pixels, file, histogram: histogram(pixels), size, mapping }
}

// Round the two edges independently so a crop in the reduced preview selects
// the same pixels whether we show its surroundings or the final image.
function previewRect(rect: Rect, size: Size, pixels: Size): Rect {
  const sx = pixels.width / size.width, sy = pixels.height / size.height
  const x = Math.min(pixels.width - 1, Math.round(rect.x * sx))
  const y = Math.min(pixels.height - 1, Math.round(rect.y * sy))
  return {
    x, y,
    width: Math.max(1, Math.round((rect.x + rect.width) * sx) - x),
    height: Math.max(1, Math.round((rect.y + rect.height) * sy) - y),
  }
}

export type Frame = Pick<ReturnType<typeof renderPreview>, 'canvas' | 'histogram' | 'size' | 'mapping'>
export type LivePreview = 'reduced' | 'standard'

export function editGesturePreview(source: Pick<ReturnType<typeof renderPreview>, 'pixels' | 'size'>,
  edits: Edits, start: Edits): LivePreview | undefined {
  const lab = hasLab(edits.lab) || hasLab(start.lab)
  if (!lab && !hasLocalPixels(edits.local) && !hasLocalPixels(start.local)) return
  const { pixels, size } = source
  const heavy = lab || edits.local.length > 1 || edits.local.some(edit =>
    edit.tool === 'healing' || (edit.tool === 'selective' && edit.blur > 0)) ||
    detailParameters.some(key => edits.adjustments[key] !== 0) || hasDithering(edits.adjustments.dithering)
  if (heavy && Math.max(pixels.width, pixels.height) > interactiveSide && pixels.width * pixels.height >= 1_000_000) {
    return 'reduced'
  }
  if (pixels.width < size.width || pixels.height < size.height) return 'standard'
}

export function sameImage(a: Edits, b: Edits) {
  return a.local === b.local && sameProjection(a.geometry, b.geometry) && sameAdjustments(a.adjustments, b.adjustments) &&
    sameLab(a.lab, b.lab)
}

function copyRegion(images: ImageData[], region: Rect) {
  const selection = new ImageData(region.width, region.height)
  let top = 0
  for (const image of images) {
    const first = Math.max(top, region.y)
    const end = Math.min(top + image.height, region.y + region.height)
    if (end > first && region.width === image.width) {
      selection.data.set(image.data.subarray((first - top) * image.width * 4, (end - top) * image.width * 4),
        (first - region.y) * region.width * 4)
    } else {
      for (let row = first; row < end; row++) {
        const start = ((row - top) * image.width + region.x) * 4
        selection.data.set(image.data.subarray(start, start + region.width * 4), (row - region.y) * region.width * 4)
      }
    }
    top += image.height
  }
  return selection
}

export async function requestProfile(task: ProfileTask, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!canvasWorkers) return profile(task, createSurface, signal)
  return runNativeTask<Profile | undefined>(task, signal)
}

export function createAdjustment(source: ReturnType<typeof renderPreview>) {
  const context = createSurface(1, 1, true)
  const { canvas } = context
  const strips = createStripRenderer()
  let liveSource: Pick<typeof source, 'canvas' | 'pixels'> | undefined
  let target: ImageData | undefined
  let cache: { geometry: Geometry, input: ImageData, pixels: ImageData } | undefined
  let cropView: (SelectionHistogram & { edits: Edits, exact: boolean }) | undefined
  let ditherWorker: Worker | undefined
  let nativeWorker: Worker | undefined
  let nativeHasSource = false
  let ditherFrame: { edits: Edits, region: Rect, scale: number, labInput?: ImageData } | undefined

  function stopDither() {
    ditherWorker?.terminate()
    ditherWorker = undefined
    ditherFrame = undefined
  }

  function stopNative() {
    nativeWorker?.terminate()
    nativeWorker = undefined
    nativeHasSource = false
  }

  async function renderInNativeWorker(task: NativePreviewTask | LabDraftTask, signal: AbortSignal, transfer?: Transferable[]) {
    signal.throwIfAborted()
    const worker = nativeWorker ??= createNativeWorker()
    try {
      return await requestWorker<DitherResult>(worker, task, signal, transfer)
    } catch (error) {
      stopNative()
      throw error
    }
  }

  async function renderNative(edits: Edits, region: Rect, signal: AbortSignal) {
    if (!canvasWorkers) {
      const bitmap = await createImageBitmap(source.file, { imageOrientation: 'from-image' })
      try {
        signal.throwIfAborted()
        const image = nativePixels(bitmap, edits, region, createSurface)
        return { image, bins: histogram(image) }
      } finally {
        bitmap.close()
      }
    }
    const file = nativeHasSource ? undefined : source.file
    const result = await renderInNativeWorker({ file, edits, size: region }, signal)
    nativeHasSource = true
    return { image: new ImageData(result.pixels, region.width), bins: result.bins }
  }

  async function renderLabDraft(image: ImageData, lab: Lab, scale: number, signal: AbortSignal) {
    if (!canvasWorkers) {
      applyLab(image, lab, scale)
      return { image, bins: undefined }
    }
    const { width, data: pixels } = image
    const result = await renderInNativeWorker({ pixels, width, lab, scale }, signal, [pixels.buffer])
    return { image: new ImageData(result.pixels, width), bins: result.bins }
  }

  async function renderDither(images: ImageData[], edits: Edits, region: Rect, scale: number, stripPixels: number, signal: AbortSignal) {
    const settings = edits.adjustments.dithering
    signal.throwIfAborted()
    if (!canvasWorkers || region.width * region.height <= stripPixels) {
      const image = copyRegion(images, region)
      createDither(settings, scale)?.apply(image)
      return { image, bins: undefined }
    }
    const worker = ditherWorker ??= new Worker(new URL('./dither.worker.ts', import.meta.url), { type: 'module' })
    const previous = ditherFrame?.edits.adjustments.dithering
    const reuse = !!(ditherFrame && previous &&
      previous.method === settings.method && previous.palette === settings.palette && previous.pixelSize === settings.pixelSize &&
      sameAdjustmentsBeforeDither(ditherFrame.edits.adjustments, edits.adjustments) && ditherFrame.edits.local === edits.local &&
      sameProjection(ditherFrame.edits.geometry, edits.geometry) && sameRect(ditherFrame.region, region) && ditherFrame.scale === scale)
    const forLab = hasLab(edits.lab)
    if (forLab && reuse && ditherFrame?.labInput && previous?.intensity === settings.intensity) {
      const image = new ImageData(ditherFrame.labInput.data.slice(), region.width)
      return { image, bins: undefined }
    }
    const image = copyRegion(images, region)
    try {
      const task: DitherTask = { pixels: image.data, width: image.width, settings, scale, reuse, forLab }
      const result = await requestWorker<DitherResult>(worker, task, signal, [image.data.buffer])
      const labInput = forLab ? new ImageData(result.pixels.slice(), region.width) : undefined
      ditherFrame = { edits, region, scale, labInput }
      return { image: new ImageData(result.pixels, image.width), bins: result.bins }
    } catch (error) {
      stopDither()
      throw error
    }
  }

  function orientedPixels(geometry: Geometry, input: Pick<typeof source, 'canvas' | 'pixels'>) {
    if (!geometry.turns && !geometry.mirrored) return input.pixels
    if (cache?.input === input.pixels && sameProjection(cache.geometry, geometry)) return cache.pixels
    // Keep the published canvas intact while the rotated pixels are processed.
    const bounds = orientedSize(input.canvas, geometry)
    const surface = createSurface(bounds.width, bounds.height, true)
    try {
      drawGeometry(surface, input.canvas, geometry, fullFrame(bounds))
      const pixels = surface.getImageData(0, 0, bounds.width, bounds.height)
      if (surface.isContextLost?.()) throw new Error('Rotation canvas lost')
      cache = { geometry, input: input.pixels, pixels }
      return pixels
    } finally {
      surface.canvas.width = 0
    }
  }

  function paint(area: Rect, images: ImageData[], region: Rect, patch?: ImageData) {
    if (canvas.width !== area.width) canvas.width = area.width
    if (canvas.height !== area.height) canvas.height = area.height
    if (!patch || !sameRect(area, region)) {
      let y = -area.y
      for (const image of images) {
        context.putImageData(image, -area.x, y)
        y += image.height
      }
    }
    if (patch) context.putImageData(patch, region.x - area.x, region.y - area.y)
  }

  async function render(edits: Edits, cropping: boolean, signal: AbortSignal, discarded: () => boolean,
    interim: (paint: () => Frame) => Promise<boolean>, live?: LivePreview, settle = false): Promise<Frame | undefined> {
    const { geometry, adjustments, lab, local: localEdits } = edits
    const input = live === 'reduced' ? (liveSource ??= resize(source.canvas, interactiveSide)) : source
    const raster = { width: input.pixels.width, height: input.pixels.height }
    const bounds = orientedSize(source.size, geometry)
    const size = orientedSize(raster, geometry)
    const scale = Math.max(size.width, size.height) / Math.max(bounds.width, bounds.height)
    const crop = geometry.crop && previewRect(geometry.crop, bounds, size)
    const region = crop ?? fullFrame(size)
    const area = cropping ? fullFrame(size) : region
    const projection = needsProjection(geometry)
    const dither = hasDithering(adjustments.dithering)
    const labActive = hasLab(lab)
    // Resampling before an effect can erase details or change where its colors clip.
    const localPixels = hasLocalPixels(localEdits)
    const adjusted = !!adjustments.exposure || hasToneOrColorBeyondExposure(adjustments) ||
      detailParameters.some(key => adjustments[key] !== 0)
    // Rounding crop edges on a reduced raster can shift the sampling grid by
    // a source pixel. Keep the full surroundings interactive in Crop itself.
    const transformed = !cropping && (!!crop || geometry.turns !== 0 || geometry.mirrored)
    const native = !live && (labActive || scale < 1 && (localPixels || adjusted || dither || projection || transformed))
    // At draft resolution, smaller strips keep the selected area's work spread across cores.
    const stripPixels = live === 'reduced' ? interactiveStripPixels : previewStripPixels
    const large = size.width * size.height > stripPixels
    const refine = native && scale < 1 && !settle && (localPixels || large && (labActive || adjusted || projection))
    // These screens resolve at most 800 columns. The existing gesture raster
    // is enough for the first pass, without changing the final sampling grid.
    const reducedScreen = refine && !cropping && usesScreenGrid(lab.display) &&
      Math.max(region.width, region.height) > interactiveSide
    const original = cropping && !projection && !geometry.turns && !geometry.mirrored &&
      !localPixels && !labActive && sameAdjustments(adjustments, neutralAdjustments)
    const display = original ? source.canvas.getContext('2d')! : context
    const logicalArea = cropping ? fullFrame(bounds) : geometry.crop ?? fullFrame(bounds)
    function frame(histogram: Float64Array, exact: boolean): Frame {
      const mapping: FrameMapping = { geometry, source: source.size, area: logicalArea }
      if (scale < 1 && !exact) mapping.raster = { source: raster, area }
      return { canvas: display.canvas, histogram, size: logicalArea, mapping }
    }

    let bins: Float64Array
    let exact = false
    if (cropping && cropView && sameImage(cropView.edits, edits) &&
      (native ? sameGeometry(cropView.edits.geometry, geometry)
        : !(labActive || usesCropCoordinates(adjustments)) || sameRect(region, cropView.region))) {
      bins = selectionHistogram(display, region, cropView)
      exact = cropView.exact
    } else if (original) {
      bins = selectionHistogram(display, region, { region: fullFrame(size), bins: source.histogram })
    } else if (native && sameRect(area, region) && (!refine || reducedScreen)) {
      if (reducedScreen) {
        const draft = await render(edits, false, signal, discarded, interim, 'reduced')
        if (!draft || !await interim(() => draft)) return
      }
      const patch = await renderNative(edits, region, signal)
      signal.throwIfAborted()
      if (discarded()) return
      cropView = undefined
      paint(area, [], region, patch.image)
      bins = patch.bins
      exact = true
    } else {
      const pixels = projection ? input.pixels : orientedPixels(geometry, input)
      const detail = createDetail(adjustments, size, scale, region)
      const parts = canvasWorkers && (projection || localPixels || adjusted) && large
        ? await strips.render(pixels, edits, region, scale, source.size, stripPixels, signal) : undefined
      signal.throwIfAborted()
      if (discarded()) return
      let images: ImageData[]
      if (parts) {
        images = parts.map(part => new ImageData(part.pixels, size.width))
      } else {
        let image = projection ? projectFrame(pixels, geometry) : pixels
        const local = createLocal(localEdits, source.size, raster, geometry, scale)
        if (local) {
          if (!projection) image = new ImageData(image.data.slice(), image.width)
          const sampler = localEdits.some(edit => edit.tool === 'healing') ? localSampler(input.pixels, source.size) : undefined
          const frame = fullFrame(size)
          local.apply(image, frame, frame, sampler)
        }
        const correct = compileAdjustments(adjustments)
        if (correct || detail) {
          if (target?.width !== size.width || target.height !== size.height) target = new ImageData(size.width, size.height)
          if (correct) {
            const corrected = detail ? new ImageData(size.width, size.height) : target
            correct(image.data, corrected.data)
            image = corrected
          }
          if (detail) {
            const frame = fullFrame(size)
            detail.apply(image, target, frame, frame)
            image = target
          }
        }
        images = [image]
      }
      const nativePatch = native && !refine
      let patch = nativePatch ? await renderNative(edits, region, signal)
        : dither ? await renderDither(images, edits, region, scale, stripPixels, signal) : undefined
      if (labActive && !nativePatch) patch = await renderLabDraft(patch?.image ?? copyRegion(images, region), lab, scale, signal)
      signal.throwIfAborted()
      // The current frame can still be using this canvas. Publish only a complete, current frame.
      if (discarded()) return
      function publishPixels() {
        cropView = undefined
        paint(area, images, region, patch?.image)
        exact = nativePatch && sameRect(area, region)
        if (display.isContextLost?.()) throw new Error('Preview canvas lost')
        if (patch?.bins) return frame(patch.bins, exact)
        if (parts && !patch) {
          const stripBins = new Float64Array(256)
          for (const part of parts) {
            for (let i = 0; i < stripBins.length; i++) stripBins[i]! += part.bins[i]!
          }
          return frame(stripBins, exact)
        }
        return frame(selectionHistogram(display, cropping ? region : fullFrame(area)), exact)
      }
      if (refine) {
        if (!await interim(publishPixels)) return
        const refined = await renderNative(edits, region, signal)
        signal.throwIfAborted()
        if (discarded()) return
        context.putImageData(refined.image, region.x - area.x, region.y - area.y)
        bins = refined.bins
        exact = sameRect(area, region)
      } else bins = publishPixels().histogram
    }
    if (display.isContextLost?.()) throw new Error('Preview canvas lost')
    cropView = cropping ? { edits, region, bins, exact } : undefined
    return frame(bins, exact)
  }

  return { render, dispose() { strips.dispose(); stopDither(); stopNative() } }
}

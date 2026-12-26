import type { Edits } from '../editor/history'
import { orientedSize, sameGeometry, type Size } from '../editor/geometry'
import { hasDithering } from '../editor/dithering'
import { hasLab, type Lab } from '../editor/lab'
import { sameLocalEdit } from '../editor/local'
import { reusableGlow, sameAdjustments, sameAdjustmentsBeforeDither } from '../editor/parameters'
import type { DitherResult } from './dither.worker'
import { histogram } from './histogram'
import { applyLab } from './lab'
import type { OutputCache } from './output'
import { nativePixels, profile, renderCopy, type CopyTask, type ProfileTask } from './native'

export interface NativePreviewTask {
  file?: File
  size: Size
  edits: Edits
}

export interface LabDraftTask {
  pixels: Uint8ClampedArray<ArrayBuffer>
  width: number
  lab: Lab
  scale: number
}

function create(width: number, height: number, willReadFrequently: boolean) {
  const context = new OffscreenCanvas(width, height).getContext('2d', { colorSpace: 'srgb', willReadFrequently })
  if (!context) throw new Error('Canvas unavailable')
  return context
}

let source: ImageBitmap | undefined
let previous: Edits | undefined
let cache: OutputCache | undefined

function reusableFields(edits: Edits, source: ImageBitmap): OutputCache | undefined {
  const area = edits.geometry.crop ?? orientedSize(source, edits.geometry)
  // Keep at most one set of fields, and use strips with no retained fields for larger frames.
  if (!previous || !sameGeometry(previous.geometry, edits.geometry) || area.width * area.height > 6_000_000) return
  const prior = previous.local
  if (edits.local.length !== prior.length || edits.local.some((edit, i) => !sameLocalEdit(edit, prior[i]!))) return
  const current = edits.adjustments, last = previous.adjustments
  if (hasLab(edits.lab) && sameAdjustments(current, last)) {
    return { lab: cache?.lab ?? {} }
  }
  const a = current.dithering, b = last.dithering
  if (hasDithering(a) && b.enabled && a.method === b.method && a.palette === b.palette &&
    a.pixelSize === b.pixelSize && sameAdjustmentsBeforeDither(current, last)) {
    return { dither: cache?.dither ?? [] }
  }
  const effect = reusableGlow(current, last)
  if (effect) return { glow: cache?.glow?.effect === effect ? cache.glow : { effect, fields: new Map() } }
}

function postFrame(image: ImageData) {
  const result: DitherResult = { pixels: image.data, bins: histogram(image) }
  self.postMessage(result, { transfer: [image.data.buffer] })
}

function postLabDraft(image: ImageData) {
  // Only fractional alpha changes visible RGB on a premultiplied canvas.
  // Fully transparent pixels contribute zero to the histogram.
  const { data, width, height } = image
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 255 || data[i] === 0) continue
    const context = create(width, height, true)
    try {
      context.putImageData(image, 0, 0)
      const visible = context.getImageData(0, 0, width, height)
      if (context.isContextLost?.()) throw new Error('Lab preview canvas lost')
      return postFrame(visible)
    } finally {
      context.canvas.width = 0
    }
  }
  postFrame(image)
}

self.onmessage = async ({ data }: MessageEvent<NativePreviewTask | ProfileTask | LabDraftTask | CopyTask>) => {
  try {
    if ('copy' in data) {
      self.postMessage(await renderCopy(data, create))
      return
    }
    if ('analyze' in data) {
      self.postMessage(await profile(data, create))
      return
    }
    if ('lab' in data) {
      const image = new ImageData(data.pixels, data.width)
      applyLab(image, data.lab, data.scale)
      postLabDraft(image)
      return
    }
    if (data.file) {
      source?.close()
      source = await createImageBitmap(data.file, { imageOrientation: 'from-image' })
      cache = previous = undefined
    }
    if (!source) throw new Error('Preview source unavailable')
    cache = reusableFields(data.edits, source)
    const image = nativePixels(source, data.edits, data.size, create, cache)
    previous = data.edits
    postFrame(image)
  } catch (error) {
    // Turn rejected decoding or rendering into a Worker error event.
    setTimeout(() => { throw error })
  }
}

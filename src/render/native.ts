import { analyze, createAnalysis } from '../editor/analysis'
import type { Edits } from '../editor/history'
import type { Size } from '../editor/geometry'
import type { OutputOptions } from '../editor/output'
import { defaultLab } from '../editor/lab'
import { detailParameters, neutralAdjustments } from '../editor/parameters'
import { encode } from '../platform/export'
import { renderOutput, renderOutputSurface, renderSized, type OutputCache, type SurfaceFactory } from './output'

export interface CopyTask {
  copy: ImageBitmap
  name: string
  edits: Edits
  options: OutputOptions
}

export async function renderCopy({ copy, name, edits, options }: CopyTask, create: SurfaceFactory) {
  let canvas
  try {
    canvas = renderOutput(copy, edits, options, create)
  } finally {
    copy.close()
  }
  try {
    return await encode(canvas, name, options)
  } finally {
    canvas.width = 0
  }
}

export type ProfileTask =
  | { analyze: 'original', pixels: Uint8ClampedArray }
  | { analyze: 'palette', file: File, edits: Edits }

export async function profile(task: ProfileTask, create: SurfaceFactory, signal?: AbortSignal) {
  if (task.analyze === 'original') return analyze(task.pixels)
  const image = await createImageBitmap(task.file, { imageOrientation: 'from-image' })
  try {
    signal?.throwIfAborted()
    const { edits } = task
    const adjustments = { ...edits.adjustments, paletteTransfer: undefined, dithering: neutralAdjustments.dithering }
    for (const key of detailParameters) adjustments[key] = neutralAdjustments[key]
    const context = renderOutputSurface(image, { ...edits, adjustments, lab: defaultLab }, create)
    const { width, height } = context.canvas
    try {
      const analysis = createAnalysis()
      for (let y = 0; y < height; y += 256) {
        analysis.add(context.getImageData(0, y, width, Math.min(256, height - y)).data)
      }
      if (context.isContextLost?.()) throw new Error('Analysis canvas lost')
      return analysis.profile()
    } finally {
      context.canvas.width = 0
    }
  } finally {
    image.close()
  }
}

export function nativePixels(source: ImageBitmap, edits: Edits, size: Size, create: SurfaceFactory, cache?: OutputCache) {
  const context = renderSized(source, edits, size, create, cache)
  try {
    const pixels = context.getImageData(0, 0, size.width, size.height)
    if (context.isContextLost?.()) throw new Error('Preview canvas lost')
    return pixels
  } finally {
    context.canvas.width = 0
  }
}

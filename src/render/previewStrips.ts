import type { Edits } from '../editor/history'
import { hasDithering } from '../editor/dithering'
import { hasLab } from '../editor/lab'
import { reusableGlow, sameAdjustmentsBeforeDither } from '../editor/parameters'
import { orientedSize, sameProjection, sameRect, type Rect, type Size } from '../editor/geometry'
import type { PreviewStrip, PreviewTask } from './preview.worker'
import { needsProjection } from './project'
import { createDetail } from './detail'
import { localPadding } from './local'

// Only one frame is in flight. Each worker keeps its source and receives
// the previous output buffer back on the next pass.
export function createStripRenderer() {
  const workers: Worker[] = []
  let previous: ImageData | undefined
  let fullSource = false
  let sourcePadding = 0
  let previousCount = 0
  let last: { edits: Edits, region: Rect, scale: number, strips: PreviewStrip[] } | undefined

  function dispose() {
    for (const worker of workers) worker.terminate()
    workers.length = 0
    last = undefined
    previous = undefined
  }

  async function render(pixels: ImageData, edits: Edits, region: Rect, scale: number, originalSize: Size,
    stripPixels: number, signal: AbortSignal) {
    const projection = needsProjection(edits.geometry) ? edits.geometry : undefined
    const size = projection ? orientedSize(pixels, projection) : { width: pixels.width, height: pixels.height }
    const { width, height } = size
    const padding = (createDetail(edits.adjustments, size, scale, region)?.padding ?? 0) + localPadding(edits.local, scale)
    const count = Math.min(6, Math.max(1, navigator.hardwareConcurrency - 1), Math.ceil(width * height / stripPixels))
    const needsFullSource = !!projection || edits.local.some(edit => edit.tool === 'healing')
    const changed = previous !== pixels || count !== previousCount ||
      needsFullSource !== fullSource || (!fullSource && padding > sourcePadding)
    const countHistogram = !hasDithering(edits.adjustments.dithering) && !hasLab(edits.lab)
    // Dithering and Lab work on a copy. Until the next transfer the previous
    // strip buffers still contain the complete, unmodified input to both.
    const reusable = !changed && last && last.scale === scale && sameRect(last.region, region) &&
      sameProjection(last.edits.geometry, edits.geometry) && last.edits.local === edits.local ? last : undefined
    if (reusable && !countHistogram && sameAdjustmentsBeforeDither(reusable.edits.adjustments, edits.adjustments)) {
      return reusable.strips
    }
    const glow = reusable && reusableGlow(edits.adjustments, reusable.edits.adjustments)
    while (workers.length < count) {
      workers.push(new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module' }))
    }

    const tasks = workers.slice(0, count).map((worker, i) => new Promise<PreviewStrip>((resolve, reject) => {
      const top = Math.floor(i * height / count)
      const rows = Math.floor((i + 1) * height / count) - top
      let output = last?.strips[i]?.pixels
      if (output?.length !== width * rows * 4) output = new Uint8ClampedArray(width * rows * 4)
      const transfer: Transferable[] = [output.buffer]
      let source: PreviewTask['source']
      if (changed) {
        // Retain neighboring rows for blur and the full source for projection or Healing.
        const first = needsFullSource ? 0 : Math.max(0, top - padding)
        const end = Math.min(height, top + rows + padding)
        const data = needsFullSource ? pixels.data.slice() : pixels.data.slice(first * width * 4, end * width * 4)
        source = { data, width: pixels.width, top: first }
        transfer.push(data.buffer)
      }
      const task: PreviewTask = {
        source, output, size, top, region, scale, projection, adjustments: edits.adjustments,
        geometry: edits.geometry, local: edits.local, originalSize,
        countHistogram, glow,
      }
      worker.onmessage = event => resolve(event.data)
      worker.onmessageerror = worker.onerror = reject
      worker.postMessage(task, transfer)
    }))

    try {
      const strips = await Promise.race([
        Promise.all(tasks),
        new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
      ])
      previous = pixels
      previousCount = count
      if (changed) {
        fullSource = needsFullSource
        sourcePadding = padding
      }
      last = { edits, region, scale, strips }
      return strips
    } catch (error) {
      dispose()
      throw error
    }
  }

  return { render, dispose }
}

import { useLayoutEffect, useRef, useState } from 'react'
import type { Edits } from '../editor/history'
import type { Format, OutputOptions } from '../editor/output'
import { decodeImage } from '../platform/import'
import { download } from '../platform/export'
import { createSurface } from '../render/canvas'
import { renderCopy } from '../render/native'
import { canvasWorkers, runNativeTask } from '../render/workers'

export async function prepareCopy(file: File, edits: Edits, options: OutputOptions, signal: AbortSignal) {
  const image = await decodeImage(file)
  try {
    signal.throwIfAborted()
    const task = { copy: image, name: file.name, edits, options }
    // Give large renders their own interruptible worker. Small copies avoid its startup cost.
    const large = Math.max(image.width * image.height, options.width * options.height) >= 2_000_000
    if (large && canvasWorkers && typeof OffscreenCanvas.prototype.convertToBlob === 'function') {
      return await runNativeTask<File>(task, signal)
    }
    return await renderCopy(task, createSurface)
  } catch (error) {
    // Also cover cancellation before transferring ownership to the renderer.
    image.close()
    throw error
  }
}

export function useExport(file?: File) {
  const active = useRef<AbortController>(null)
  const [busy, setBusy] = useState<Format>()
  const [failed, setFailed] = useState<Format>()

  // The task belongs to the app so a new workspace cannot discard a pending download.
  useLayoutEffect(() => () => active.current?.abort(), [])

  function cancel() {
    active.current?.abort()
    active.current = null
    setBusy(undefined)
  }

  async function start(edits: Edits, options: OutputOptions) {
    if (!file || active.current) return
    active.current = new AbortController()
    const { signal } = active.current
    try {
      setBusy(options.format)
      const copy = await prepareCopy(file, edits, options, signal)
      if (signal.aborted) return
      await download(copy, signal)
      setFailed(undefined)
    } catch {
      if (!signal.aborted) setFailed(options.format)
    } finally {
      if (!signal.aborted) {
        active.current = null
        setBusy(undefined)
      }
    }
  }

  return { start, busy, failed, cancel, dismiss: () => setFailed(undefined) }
}

export type ExportTask = ReturnType<typeof useExport>

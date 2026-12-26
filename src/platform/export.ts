import { copyName, type OutputOptions } from '../editor/output'
import { imageFormat } from './format'
import { saveCopy } from './desktop'

export async function encode(canvas: HTMLCanvasElement | OffscreenCanvas, originalName: string, options: OutputOptions) {
  const type = options.format === 'JPEG' ? 'image/jpeg' : 'image/png'
  const quality = options.format === 'JPEG' ? options.quality / 100 : undefined
  const blob = 'convertToBlob' in canvas
    ? await canvas.convertToBlob({ type, quality })
    : await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality))
  if (!blob?.size || blob.type !== type || await imageFormat(blob) !== options.format) {
    throw new Error('Image encoding failed')
  }
  return new File([blob], copyName(originalName, options.format), { type })
}

export async function download(file: File, signal?: AbortSignal) {
  if (window.desktop) return saveCopy(window.desktop, file, signal)
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  try {
    link.href = url
    link.download = file.name
    link.click()
  } finally {
    // Allow time for the browser to start reading the URL.
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

export function sharingAvailable() {
  return typeof navigator.share === 'function' && typeof navigator.canShare === 'function'
}

export function canShare(file: File) {
  try {
    return sharingAvailable() && navigator.canShare({ files: [file] })
  } catch {
    return false
  }
}

export async function shareFile(file: File) {
  if (!canShare(file)) return 'unsupported'
  try {
    await navigator.share({ files: [file] })
    // Resolution can mean that the sheet opened. Delivery is not observable.
    return 'opened'
  } catch (reason) {
    if (reason instanceof DOMException) {
      if (reason.name === 'AbortError') return 'cancelled'
      if (reason.name === 'NotAllowedError') return 'blocked'
    }
    return 'failed'
  }
}

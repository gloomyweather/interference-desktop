import type { DitherTask } from './dither.worker'
import type { ProfileTask, CopyTask } from './native'
import type { LabDraftTask, NativePreviewTask } from './nativePreview.worker'

export const canvasWorkers = typeof Worker === 'function' && typeof OffscreenCanvas === 'function'

export async function requestWorker<Result>(worker: Worker, task: DitherTask | NativePreviewTask | ProfileTask | LabDraftTask | CopyTask,
  signal: AbortSignal, transfer: Transferable[] = []) {
  signal.throwIfAborted()
  let abort: (() => void) | undefined
  try {
    return await new Promise<Result>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onmessage = event => resolve(event.data)
      worker.onmessageerror = worker.onerror = reject
      worker.postMessage(task, transfer)
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

export function createNativeWorker() {
  return new Worker(new URL('./nativePreview.worker.ts', import.meta.url), { type: 'module' })
}

export async function runNativeTask<Result>(task: ProfileTask | CopyTask, signal: AbortSignal) {
  const worker = createNativeWorker()
  try {
    return await requestWorker<Result>(worker, task, signal, 'copy' in task ? [task.copy] : [])
  } finally {
    worker.terminate()
  }
}

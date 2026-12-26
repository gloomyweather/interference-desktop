type Command = 'open' | 'export' | 'share'
type Result = 'ready' | 'cancelled' | 'saved' | 'failed'

declare global {
  interface Window {
    desktop?: {
      onCommand: (callback: (command: Command) => void) => () => void
      beginCopy: (name: string, size: number) => Promise<Result>
      writeCopy: (bytes: Uint8Array) => Promise<Result>
      abortCopy: () => Promise<Result>
    }
  }
}

export async function saveCopy(desktop: NonNullable<Window['desktop']>, file: File, signal?: AbortSignal) {
  const result = await desktop.beginCopy(file.name, file.size)
  if (result === 'cancelled') return
  if (result !== 'ready') throw new Error('Cannot open output file')
  const chunk = 1024 * 1024
  try {
    for (let offset = 0; offset < file.size; offset += chunk) {
      const bytes = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer())
      signal?.throwIfAborted()
      const status = await desktop.writeCopy(bytes)
      if (status === 'saved') return
      if (status !== 'ready') break
    }
    throw new Error('Incomplete export')
  } catch (error) {
    await desktop.abortCopy()
    throw error
  }
}

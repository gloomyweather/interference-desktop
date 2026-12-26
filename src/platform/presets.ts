import type { Preset } from '../editor/presets.ts'
import { validAdjustments } from '../editor/validation.ts'

const key = 'interference.presets'
const backupKey = 'interference.presets.backups'

export function parsePresets(raw: string) {
  const data = JSON.parse(raw)
  if (data?.version !== 1 || !Array.isArray(data.presets)) throw new Error('Unsupported preset library')
  const items: Preset[] = []
  const names = new Set<string>()
  for (const entry of data.presets as (Partial<Preset> | null)[]) {
    const name = entry?.name
    const values = entry?.values
    if (typeof name !== 'string' || !name || name !== name.trim() || name.length > 48 ||
      names.has(name) || !values || !validAdjustments(values)) continue
    names.add(name)
    items.push({ name, values })
  }
  return { items, damaged: data.presets.length - items.length }
}

export function loadPresets() {
  try {
    const raw = localStorage.getItem(key)
    return { raw, ...(raw === null ? { items: [], damaged: 0 } : parsePresets(raw)) }
  } catch {
    // Unknown formats remain read-only.
    return undefined
  }
}

export function watchPresets(update: (library: ReturnType<typeof loadPresets>) => void) {
  function changed(event: StorageEvent) {
    if (event.key === key || event.key === null) update(loadPresets())
  }
  window.addEventListener('storage', changed)
  update(loadPresets())
  return () => window.removeEventListener('storage', changed)
}

function writePresets(previous: string | null, items: Preset[]) {
  if (localStorage.getItem(key) !== previous) throw new Error('Library changed')
  const raw = JSON.stringify({ version: 1, presets: items })
  localStorage.setItem(key, raw)
  return { raw, items, damaged: 0 }
}

async function lockPresets<T>(write: () => T, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!navigator.locks) return write()
  // Firefox reports a failed lock callback as a page error even when the
  // caller handles the rejection. Propagate storage errors after release.
  const result = await navigator.locks.request(key, { signal }, () => {
    try { return { value: write() } }
    catch (error) { return { error } }
  })
  if ('error' in result) throw result.error
  return result.value
}

export function savePresets(previous: string | null, items: Preset[], signal: AbortSignal) {
  return lockPresets(() => writePresets(previous, items), signal)
}

export function recoverPresets(previous: string, items: Preset[]) {
  return lockPresets(() => {
    if (localStorage.getItem(key) !== previous) throw new Error('Library changed')
    const backups: unknown = JSON.parse(localStorage.getItem(backupKey) ?? '[]')
    if (!Array.isArray(backups) || backups.some(entry => typeof entry !== 'string')) throw new Error('Invalid backup')
    if (!backups.includes(previous)) localStorage.setItem(backupKey, JSON.stringify([...backups, previous]))
    return writePresets(previous, items)
  })
}

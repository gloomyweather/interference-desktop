import type { Size } from '../editor/geometry.ts'
import { sameEdits, type Edits } from '../editor/history.ts'
import { validEdits } from '../editor/validation.ts'

export interface SavedDocument {
  key: ArrayBuffer
  revision: number
  edits?: Edits
}

interface Snapshot extends Size {
  version: 1
  revision: number
  edits: Edits
}

function validSnapshot(stored: Snapshot, size: Size) {
  return stored?.version === 1 && stored.width === size.width && stored.height === size.height &&
    Number.isSafeInteger(stored.revision) && stored.revision >= 1 && validEdits(stored.edits, size)
}

function openDatabase(signal?: AbortSignal) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    signal?.throwIfAborted()
    const request = indexedDB.open('interference', 1)
    const abort = () => reject(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    request.onupgradeneeded = () => request.result.createObjectStore('documents')
    request.onerror = () => {
      signal?.removeEventListener('abort', abort)
      reject(request.error)
    }
    request.onblocked = () => {
      signal?.removeEventListener('abort', abort)
      request.onsuccess = () => request.result.close()
      reject(new Error('Storage blocked'))
    }
    request.onsuccess = () => {
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) request.result.close()
      else resolve(request.result)
    }
  })
}

async function transaction(key: ArrayBuffer, signal?: AbortSignal, update?: (stored?: Snapshot) => Snapshot) {
  const db = await openDatabase(signal)
  try {
    return await new Promise<Snapshot | undefined>((resolve, reject) => {
      signal?.throwIfAborted()
      const tx = db.transaction('documents', update ? 'readwrite' : 'readonly')
      const store = tx.objectStore('documents')
      const read = store.openCursor(key)
      let result: Snapshot | undefined
      const abort = () => {
        try {
          tx.abort()
          // A queued transaction may not dispatch its abort event until an
          // unrelated writer releases the lock. The write is already cancelled.
          reject(signal?.reason)
        } catch { /* Commit already started. Its completion decides the outcome. */ }
      }
      signal?.addEventListener('abort', abort, { once: true })
      read.onsuccess = () => {
        try {
          // A stored undefined is a damaged record, distinct from an absent key.
          const cursor = read.result
          if (cursor && cursor.value === undefined) throw new SaveConflict()
          result = cursor?.value
          if (update) {
            result = update(result)
            store.put(result, key)
          }
        } catch (error) {
          tx.abort()
          reject(error)
        }
      }
      tx.onabort = () => {
        signal?.removeEventListener('abort', abort)
        reject(tx.error ?? signal?.reason)
      }
      tx.oncomplete = () => {
        signal?.removeEventListener('abort', abort)
        resolve(result)
      }
    })
  } finally {
    db.close()
  }
}

export async function loadDocument(file: File, size: Size): Promise<SavedDocument | undefined> {
  try {
    // Match the exact bytes even when two images have the same name and dimensions.
    const key = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    // A stalled writer in another tab must not prevent opening the original.
    const stored = await transaction(key, AbortSignal.timeout(3000))
    if (stored === undefined) return { key, revision: 0 }
    if (!validSnapshot(stored, size)) return
    const { edits, revision } = stored
    return { key, revision, edits }
  } catch {
    // An unreadable record must never stop import or be silently replaced.
    return
  }
}

export class SaveConflict extends Error {}

export async function saveDocument(saved: SavedDocument, { width, height }: Size, edits: Edits, signal: AbortSignal) {
  const revision = saved.revision + 1
  if (!Number.isSafeInteger(revision) || !validEdits(edits, { width, height })) throw new Error('Invalid document')
  await transaction(saved.key, signal, stored => {
    // Clearing site data and saving in a new tab can reuse a revision number.
    const unchanged = stored === undefined ? saved.revision === 0 :
      saved.edits && stored?.revision === saved.revision && validSnapshot(stored, { width, height }) &&
      sameEdits(saved.edits, stored.edits)
    if (!unchanged) throw new SaveConflict()
    return { version: 1, revision, width, height, edits }
  })
  return { key: saved.key, revision, edits }
}

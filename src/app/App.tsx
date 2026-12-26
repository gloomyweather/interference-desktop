import { useEffect, useRef, useState } from 'react'
import { decodeImage, readCamera } from '../platform/import'
import { ImageTooLarge, isSupportedImage } from '../platform/format'
import { loadDocument, type SavedDocument } from '../platform/documents'
import { renderPreview } from '../render/preview'
import { Workspace } from '../ui/Workspace'
import { useExport } from './useExport'

export interface Photo {
  id: number
  file: File
  width: number
  height: number
  camera: Awaited<ReturnType<typeof readCamera>>
  preview: ReturnType<typeof renderPreview>
  saved?: SavedDocument
}

const focusKeys = new Set([
  'Tab', 'Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'Home', 'End', 'PageUp', 'PageDown',
])

export function App() {
  const picker = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const [photo, setPhoto] = useState<Photo>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const output = useExport(photo?.file)

  useEffect(() => {
    const root = document.documentElement
    // Browsers can match :focus-visible on pointer-focused controls after Shift.
    const pointer = () => root.setAttribute('data-pointer-focus', '')
    const keyboard = (event: KeyboardEvent) => {
      if (focusKeys.has(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
        root.removeAttribute('data-pointer-focus')
      }
    }
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', keyboard, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', keyboard, true)
      root.removeAttribute('data-pointer-focus')
    }
  }, [])

  async function open(file: File) {
    const id = ++request.current
    setLoading(true)
    try {
      const supported = await isSupportedImage(file)
      if (id !== request.current) return
      if (!supported) {
        setError('Unsupported file. Choose a JPEG or PNG image.')
        return
      }

      const [image, camera] = await Promise.all([decodeImage(file), readCamera(file)])
      const { width, height } = image
      let preview
      try {
        if (id !== request.current) return
        preview = renderPreview(image, file)
      } finally {
        image.close()
      }
      const saved = await loadDocument(file, { width, height })
      if (id !== request.current) return
      setPhoto({ id, file, width, height, camera, preview, saved })
      setError(saved ? undefined : 'Could not read saved edits. Opened the original. Check browser storage or use Save as Copy.')
    } catch (reason) {
      if (id === request.current) setError(reason instanceof ImageTooLarge ? reason.message :
        'Could not open image. Check the file or choose another JPEG or PNG.')
    } finally {
      if (id === request.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!window.desktop) return
    const drag = (event: DragEvent) => event.preventDefault()
    function receive(event: DragEvent | ClipboardEvent) {
      if (document.querySelector('dialog[open]')) return
      const drop = 'dataTransfer' in event
      if (!drop && event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input, textarea'))) return
      const file = (drop ? event.dataTransfer : event.clipboardData)?.files[0]
      if (drop || file) event.preventDefault()
      if (file) void open(file)
    }
    window.addEventListener('dragover', drag)
    window.addEventListener('drop', receive)
    window.addEventListener('paste', receive)
    return () => {
      window.removeEventListener('dragover', drag)
      window.removeEventListener('drop', receive)
      window.removeEventListener('paste', receive)
    }
  }, [])

  return (
    <>
      <input hidden ref={picker} type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png"
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void open(file)
        }}
      />
      <Workspace key={photo?.id} photo={photo} loading={loading} error={error} output={output}
        onOpen={() => picker.current?.click()} onDismiss={() => setError(undefined)} />
    </>
  )
}

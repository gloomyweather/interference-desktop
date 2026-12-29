import { Download, Link2, RotateCcw, Save, Unlink2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Photo } from '../app/App'
import { prepareCopy } from '../app/useExport'
import type { Editor } from '../app/useEditor'
import type { Size } from '../editor/geometry'
import { copyName, linkedSide, sizeError, type Format, type OutputOptions } from '../editor/output'
import { saveDocument, SaveConflict, type SavedDocument } from '../platform/documents'
import { sharingAvailable } from '../platform/export'
import { PreparedShare } from './PreparedShare'
import { PrecisionControl } from './PrecisionSlider'
import './export.css'

const qualityConfig = {
  label: 'Quality', min: 1, max: 100, step: 1, page: 10, precision: 0, unit: '%', default: 92, pixelsPerUnit: 2,
}

interface ExportDialogProps {
  action: 'Share' | 'Export'
  photo: Photo
  saved?: SavedDocument
  editor: Editor
  onExport: (options: OutputOptions) => void
  onSaved: (next: SavedDocument, tooLate: boolean) => void
  onClose: () => void
}

export function ExportDialog({ action, photo, saved, editor, onExport, onSaved, onClose }: ExportDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const message = useRef<HTMLDivElement>(null)
  const dimensionError = useRef<HTMLDivElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  const pending = useRef<AbortController>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [prepared, setPrepared] = useState<File>()
  const sharing = action === 'Share' && sharingAvailable()
  const [format, setFormat] = useState<Format>('PNG')
  const [quality, setQuality] = useState(qualityConfig.default)
  const [startQuality, setStartQuality] = useState<number>()
  const name = copyName(photo.file.name, format)
  const original = editor.dimensions!
  const [dimensions, setDimensions] = useState({ width: String(original.width), height: String(original.height) })
  const [locked, setLocked] = useState(true)
  const size = { width: Number(dimensions.width), height: Number(dimensions.height) }
  const invalid = sizeError(size, original)
  const [delayedError, setDelayedError] = useState('')
  const sizeMessage = invalid?.message === delayedError ? delayedError : ''
  const options: OutputOptions = format === 'PNG' ? { ...size, format } : { ...size, format, quality }

  function resize(side: keyof Size, value: string, linked = locked) {
    const other = side === 'width' ? 'height' : 'width'
    const paired = linked && linkedSide(side, value, original)
    setDimensions({ ...dimensions, [side]: value, [other]: paired || dimensions[other] })
  }

  function field(side: keyof Size, label: string) {
    return <label>{label} (px)
      <input type="number" min="1" step="1" required value={dimensions[side]}
        aria-invalid={!!invalid?.[side]} aria-describedby={invalid?.[side] && sizeMessage ? 'size-error' : undefined}
        onChange={event => resize(side, event.currentTarget.value)} />
    </label>
  }

  useLayoutEffect(() => {
    if (editor.previewFailed) dismiss()
    else dialog.current!.showModal()
  }, [editor.previewFailed])
  useLayoutEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    // Validate immediately, but let screen readers finish echoing the typed digit.
    if (!invalid) return setDelayedError('')
    const timer = setTimeout(() => setDelayedError(invalid.message), 220)
    return () => clearTimeout(timer)
  }, [invalid?.message])
  useLayoutEffect(() => {
    if (dialog.current?.querySelector('.output-fields :focus')) {
      dimensionError.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [sizeMessage])

  useLayoutEffect(() => {
    if (!dialog.current?.open || prepared) return
    if (busy) cancel.current?.focus()
    else if (error) message.current?.focus()
    else if (!dialog.current.contains(document.activeElement)) confirm.current?.focus()
  }, [busy, error, prepared])

  function finish() {
    if (!dialog.current) return
    // The native close event may arrive after the next press of Enter.
    dialog.current.close()
    onClose()
  }

  function dismiss() {
    pending.current?.abort()
    // IndexedDB may already have committed. Wait for its definitive result.
    if (pending.current && action === 'Export') return
    finish()
  }

  async function run(task: 'save' | 'prepare') {
    if (pending.current) return
    const { signal } = pending.current = new AbortController()
    setBusy(true)
    try {
      if (task === 'prepare') {
        const file = await prepareCopy(photo.file, editor.current, options, signal)
        if (!signal.aborted) {
          setPrepared(file)
          setError('')
        }
      } else if (saved) {
        const next = await saveDocument(saved, photo, editor.current, signal)
        onSaved(next, signal.aborted)
        finish()
      }
    } catch (reason) {
      if (signal.aborted) {
        finish()
        return
      }
      if (task === 'prepare') setError('Could not prepare the image. Try again or choose a smaller size.')
      else setError(reason instanceof SaveConflict
        ? 'Saved edits changed in another tab or could not be verified. Use Save as Copy or reopen the original.'
        : 'Could not save edits. Check browser storage and try again, or use Save as Copy.')
    } finally {
      pending.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  function submit() {
    if (sharing) return run('prepare')
    dismiss()
    onExport(options)
  }

  return (
    <dialog ref={dialog} aria-labelledby="export-title" className="export-dialog output-dialog"
      onCancel={event => { event.preventDefault(); dismiss() }}
      onKeyDown={event => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault()
        if (event.key !== 'Tab') return
        const controls = event.currentTarget.querySelectorAll<HTMLElement>(
          ':is(button:enabled, input:enabled, [tabindex="0"]):not([inert] *)')
        const first = controls[0]!, last = controls[controls.length - 1]!
        if (event.target === (event.shiftKey ? first : last) || event.target === event.currentTarget) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next.focus()
        }
      }}>
      <h2 id="export-title">{action} image</h2>
      {prepared ? <PreparedShare file={prepared} options={options} back={() => setPrepared(undefined)} close={dismiss} /> : <>
        <div className="output-body" inert={busy}>
          {action === 'Export' ? <div className="save-document">
            <button disabled={!saved} aria-describedby="save-help" onClick={() => run('save')}><Save />Save</button>
            <span id="save-help">{window.desktop
              ? saved ? 'Save edits on this device. Reopen the original to continue editing.' : 'Saved edits are unavailable.'
              : saved ? 'Save edits in this browser. Reopen the original to continue editing.' : 'Saved edits are unavailable in this browser.'}</span>
          </div> : <div>{sharing
            ? 'Prepare an edited copy, then choose an app in the system share sheet.'
            : window.desktop ? 'Use Save as Copy, then share the file from your file manager.'
              : 'File sharing is unavailable in this browser. Use Save as Copy, then share the downloaded file.'}</div>}
          {error && <div ref={message} tabIndex={0} role="alert">{error}</div>}
          <bdi tabIndex={0} title={name}>{name}</bdi>
          <div className="selection-chips" role="group" aria-label="Format">
            {(['PNG', 'JPEG'] as const).map(choice => <button key={choice} aria-pressed={format === choice}
              onClick={() => setFormat(choice)}>{choice}</button>)}
          </div>
          <div>
            <div className="output-size">
              Dimensions
              <button title="Reset dimensions" aria-label="Reset dimensions" onClick={() => {
                setDimensions({ width: String(original.width), height: String(original.height) })
              }}><RotateCcw />{original.width} × {original.height} px</button>
            </div>
            <div className="output-fields">
              {field('width', 'Width')}
              <button aria-pressed={locked} aria-label="Lock aspect ratio" title="Lock aspect ratio" onClick={() => {
                if (!locked) {
                  const side = linkedSide('width', dimensions.width, original) ? 'width' : 'height'
                  resize(side, dimensions[side], true)
                }
                setLocked(!locked)
              }}>{locked ? <Link2 /> : <Unlink2 />}</button>
              {field('height', 'Height')}
            </div>
            <div aria-live="polite" aria-atomic="true">
              {sizeMessage && <div ref={dimensionError} role="alert" id="size-error">{sizeMessage}</div>}
            </div>
          </div>
          {format === 'JPEG' && <div>
            <PrecisionControl config={qualityConfig} current={quality} onChange={value => setQuality(Math.round(value))}
              onReset={() => setQuality(qualityConfig.default)}
              editor={{ editing: startQuality !== undefined, dispatch(command) {
                if (command === 'start') setStartQuality(quality)
                else {
                  if (command === 'cancel' && startQuality !== undefined) setQuality(startQuality)
                  setStartQuality(undefined)
                }
              } }} />
            <p>JPEG flattens transparency onto a white background.</p>
          </div>}
          {editor.labHidden && <div>The {format} includes the Lab effects hidden during retouching.</div>}
        </div>
        <footer>
          {busy && <div role="status">{sharing ? 'Preparing file…' : 'Saving edits…'}</div>}
          <button ref={cancel} onClick={dismiss}>Cancel</button>
          {!busy && <button ref={confirm} disabled={!!invalid || startQuality !== undefined} className="export" onClick={submit}>
            {sharing ? 'Prepare file' : <><Download />Save as Copy</>}
          </button>}
        </footer>
      </>}
    </dialog>
  )
}

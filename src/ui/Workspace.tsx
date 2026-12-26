import {
  Brush, Columns2, Crop, Download, FolderOpen, ImagePlus, Maximize, Minus, Plus,
  Redo2, RotateCcw, Share, SlidersHorizontal, Sparkles, Undo2, X,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler, type Ref } from 'react'
import { useEditor, type Editor } from '../app/useEditor'
import type { ExportTask } from '../app/useExport'
import { CropPanel } from './CropPanel'
import { AdjustPanel } from './AdjustPanel'
import { PresetsPanel } from './PresetsPanel'
import { LabPanel } from './LabPanel'
import { ExportDialog } from './ExportDialog'
import { useNavigation } from './useNavigation'
import type { Photo } from '../app/App'
import { CameraInfo, Histogram, ImagePreview } from './Photo'
import { Mark } from './Mark'
import { RetouchPanel } from './RetouchPanel'
import { useRetouch, type Retouch } from './useRetouch'

const tools = [
  { id: 'adjust', label: 'Adjust', shortcut: 'A', icon: SlidersHorizontal },
  { id: 'crop', label: 'Crop & Transform', shortcut: 'C', icon: Crop },
  { id: 'retouch', label: 'Retouch & Local', shortcut: 'B', icon: Brush },
] as const

interface WorkspaceProps {
  output: ExportTask
  photo?: Photo
  loading: boolean
  error?: string
  onOpen: () => void
  onDismiss: () => void
}

interface ImageProps {
  photo?: Photo
  editor: Editor
  onOpen: MouseEventHandler<HTMLButtonElement>
}

type RetouchProps = { retouch: Retouch }

function OpenButton({ inViewport, onOpen, ref }: {
  inViewport?: boolean
  onOpen: MouseEventHandler<HTMLButtonElement>
  ref?: Ref<HTMLButtonElement>
}) {
  const label = inViewport ? 'Open Image' : 'Open'
  return (
    <button ref={ref} type="button" className="open" onClick={onOpen} aria-label={label}>
      {inViewport ? <ImagePlus /> : <FolderOpen />}
      <span>{label}</span>
    </button>
  )
}

type OutputAction = 'Export' | 'Share'

function TopBar({ photo, editor, onOpen, openRef, exportRef, shareRef, onOutput }: ImageProps & {
  openRef: Ref<HTMLButtonElement>
  exportRef: Ref<HTMLButtonElement>
  shareRef: Ref<HTMLButtonElement>
  onOutput?: (action: OutputAction) => void
}) {
  const resolution = editor.before || editor.previewFailed ? photo : editor.dimensions
  return (
    <header className="top-bar">
      <div className="source">
        <OpenButton ref={openRef} onOpen={onOpen} />
        {photo && <>
          <span className="filename" tabIndex={0}>
            <bdi>{photo.file.name}</bdi>
          </span>
          {resolution && <span className="resolution">{resolution.width} × {resolution.height}</span>}
        </>}
      </div>
      <div className="actions" role="group" aria-label="Edits">
        <button disabled={!editor.canUndo} aria-label="Undo" onClick={() => editor.dispatch('undo')}><Undo2 /></button>
        <button disabled={!editor.canRedo} aria-label="Redo" onClick={() => editor.dispatch('redo')}><Redo2 /></button>
        <span className="divider" />
        <button disabled={!photo || editor.editing || editor.previewFailed || editor.autoStatus === 'empty' ||
          editor.autoStatus === 'analyzing'} aria-label="Auto Enhance"
          onClick={editor.autoEnhance}><Sparkles /><span>Auto Enhance</span></button>
        <button disabled={!editor.modified} aria-label="Revert" onClick={() => editor.dispatch('revert')}><RotateCcw /><span>Revert</span></button>
      </div>
      <div className="actions output" role="group" aria-label="Output">
        {(['Share', 'Export'] as const).map(action => (
          <button key={action} ref={action === 'Share' ? shareRef : exportRef} disabled={!photo} aria-disabled={!onOutput}
            onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault() }}
            onClick={() => onOutput?.(action)} onPointerDown={event => { if (!onOutput) event.preventDefault() }}
            className={action === 'Export' ? 'export' : undefined} aria-label={action} aria-haspopup="dialog">
            {action === 'Share' ? <Share /> : <Download />}<span>{action}</span>
          </button>
        ))}
      </div>
    </header>
  )
}

function ToolRail({ editor }: { editor: Editor }) {
  return (
    <div className="tool-rail" role="group" aria-label="Tools">
      {tools.map(({ id, label, shortcut, icon: Icon }) => (
        <button key={id} disabled={!editor.dimensions}
          aria-label={label} aria-pressed={id === editor.tool}
          aria-keyshortcuts={shortcut} onClick={() => editor.switchTool(id)}>
          <Icon /><span aria-hidden="true">{label} <kbd>{shortcut}</kbd></span>
        </button>
      ))}
    </div>
  )
}

function Compare({ editor, disabled }: { editor: Editor, disabled: boolean }) {
  const release = () => editor.setBefore(false)
  return (
    <button disabled={disabled} aria-label="Before / After" aria-pressed={editor.before}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.currentTarget.setPointerCapture(event.pointerId)
        editor.setBefore(true)
      }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release}
      onKeyDown={event => {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault()
          if (!event.repeat) editor.setBefore(true)
        }
      }}
      onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') release() }}>
      <Columns2 /><span>Before / After</span>
    </button>
  )
}

function Viewport({ photo, editor, onOpen, retouch }: ImageProps & RetouchProps) {
  const view = useNavigation(editor.frame?.size)
  return (
    <main aria-busy={editor.rendering} className="viewport" aria-label="Image viewport">
      {photo ? <ImagePreview photo={photo} editor={editor} view={view} retouch={retouch} /> : <div className="empty">
        <Mark />
        <h1>Interference</h1>
        <OpenButton inViewport onOpen={onOpen} />
      </div>}
      <div className="hud" role="group" aria-label="Image navigation">
        <button disabled={!view.canZoomOut} onClick={view.zoomOut} aria-label="Zoom out"><Minus /></button>
        {photo && <button className="zoom" aria-label="Reset zoom to 100%" onClick={view.actual}>
          {Number((view.scale * 100).toFixed(view.scale < 0.1 ? 2 : 0))}%
        </button>}
        <button disabled={!view.canZoomIn} onClick={view.zoomIn} aria-label="Zoom in"><Plus /></button>
        <button disabled={!photo} onClick={view.fit} aria-label="Fit to viewport"><Maximize /></button>
        <span className="divider" />
        <Compare editor={editor} disabled={!photo} />
      </div>
    </main>
  )
}

function Inspector({ photo, editor, retouch }: Pick<ImageProps, 'photo' | 'editor'> & RetouchProps) {
  return (
    <aside className="inspector" aria-label="Inspector">
      <div className="inspector-header">
        <div className="histogram" aria-label="Histogram" role="group">
          {editor.frame ? <Histogram bins={editor.frame.histogram} /> : <span>No image</span>}
        </div>
        {photo?.camera && <CameraInfo camera={photo.camera} />}
        {editor.tool === 'adjust' && <div className="tabs" role="tablist" aria-label="Adjust">
          {(['Tone / FX', 'Presets', 'Lab'] as const).map(label => (
            <button key={label} role="tab" disabled={!photo} aria-selected={label === editor.tab}
              onClick={() => editor.switchTab(label)}>
              {label}
            </button>
          ))}
        </div>}
      </div>
      <CropPanel editor={editor} />
      <AdjustPanel editor={editor} />
      <LabPanel editor={editor} />
      {editor.tool === 'adjust' && editor.tab === 'Presets' && <PresetsPanel editor={editor} />}
      {editor.tool === 'retouch' && <RetouchPanel editor={editor} retouch={retouch} />}
    </aside>
  )
}

function Confirmation({ message }: { message: string }) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    setVisible(false)
    if (!message) return
    // Let modal focus return before updating the live region. Otherwise a
    // screen reader can replace the Save result with the name of the trigger.
    const show = setTimeout(() => setVisible(true), 150)
    const hide = setTimeout(() => setVisible(false), 1950)
    return () => { clearTimeout(show); clearTimeout(hide) }
  }, [message])
  return <section aria-live="polite" aria-atomic="true">
    {visible && message && <div className="confirmation" role="status">{message}</div>}
  </section>
}

export function Workspace({ photo, loading, error, onOpen, onDismiss, output }: WorkspaceProps) {
  const editor = useEditor(photo)
  const retouch = useRetouch(editor)
  const [dialog, setDialog] = useState<OutputAction>()
  const [saved, setSaved] = useState(photo?.saved)
  const [notice, setNotice] = useState(photo?.saved?.edits ? 'Saved edits restored' : '')
  const exportRef = useRef<HTMLButtonElement>(null)
  const shareRef = useRef<HTMLButtonElement>(null)
  const canExport = photo && !loading && !editor.editing && editor.autoStatus !== 'analyzing' &&
    !editor.previewFailed && !editor.retryingPreview && !output.busy
  const openRef = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!window.desktop) return
    const buttons = { open: openRef, export: exportRef, share: shareRef }
    function run(command: keyof typeof buttons) {
      if (!document.querySelector('dialog[open]')) buttons[command].current?.click()
    }
    function shortcut(event: KeyboardEvent) {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented || event.isComposing) return
      const command = event.shiftKey ? event.code === 'KeyS' && 'share'
        : event.code === 'KeyO' ? 'open' : event.code === 'KeyE' && 'export'
      if (!command) return
      event.preventDefault()
      if (!event.repeat) run(command)
    }
    const unsubscribe = window.desktop.onCommand(run)
    document.addEventListener('keydown', shortcut)
    return () => {
      unsubscribe()
      document.removeEventListener('keydown', shortcut)
    }
  }, [])
  const choose: MouseEventHandler<HTMLButtonElement> = event => {
    opener.current = event.currentTarget
    onOpen()
  }
  useLayoutEffect(() => {
    // The viewport button disappears after the first successful import.
    if (photo && document.activeElement === document.body) openRef.current?.focus()
  }, [photo])

  function dismiss() {
    // On a successful import with unreadable storage the new workspace no
    // longer owns the original picker button.
    const trigger = opener.current ?? openRef.current
    onDismiss()
    trigger?.focus()
  }

  function cancelExport() {
    output.cancel()
    exportRef.current?.focus()
  }

  function dismissExportError() {
    output.dismiss()
    exportRef.current?.focus()
  }

  useEffect(() => {
    if (!error && !output.busy && !output.failed) return
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      if (output.busy) cancelExport()
      else if (output.failed) dismissExportError()
      else dismiss()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [error, dismiss, output, cancelExport, dismissExportError])

  return (
    <div className="workspace">
      <TopBar photo={photo} editor={editor} onOpen={choose} openRef={openRef} exportRef={exportRef}
        shareRef={shareRef} onOutput={canExport ? action => { setNotice(''); setDialog(action) } : undefined} />
      <ToolRail editor={editor} />
      <Viewport photo={photo} editor={editor} onOpen={choose} retouch={retouch} />
      <Inspector photo={photo} editor={editor} retouch={retouch} />
      {dialog && photo && editor.dimensions && <ExportDialog action={dialog}
        photo={photo} saved={saved} editor={editor} onSaved={(next, tooLate) => {
          setSaved(next)
          setNotice(tooLate ? 'Edits were already saved before cancellation' :
            window.desktop ? 'Edits saved on this device' : 'Edits saved in this browser')
        }} onClose={() => {
          setDialog(undefined)
          const trigger = dialog === 'Share' ? shareRef : exportRef
          trigger.current?.focus()
        }} onExport={options => {
          if (canExport) output.start(editor.current, options)
        }} />}
      <div className="notifications">
        {loading && <div role="status">Opening image…</div>}
        <Confirmation message={dialog ? '' : notice} />
        {editor.autoStatus === 'analyzing' && <div role="status">Analyzing image…</div>}
        {editor.autoStatus === 'empty' && <div role="status">No visible pixels to enhance.</div>}
        {editor.autoStatus === 'failed' && <div role="alert">Could not analyze the image. Try Auto Enhance again.</div>}
        {editor.previewFailed && <div role="alert">
          Could not update preview. Showing the original.
          <button onClick={editor.retryPreview}>Retry preview</button>
        </div>}
        {output.busy && <div role="status">Exporting {output.busy}…
          <button onClick={cancelExport} aria-label="Cancel export"><X /></button>
        </div>}
        {output.failed && <div role="alert">
          Could not export {output.failed}. Try again or use a smaller image.
          <button onClick={dismissExportError} aria-label="Dismiss export error"><X /></button>
        </div>}
        {error && <div role="alert">
          {error}
          <button onClick={dismiss} aria-label="Dismiss error"><X /></button>
        </div>}
        {photo && <bdi className="full-name" aria-hidden="true">{photo.file.name}</bdi>}
      </div>
    </div>
  )
}

import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { edit, initialHistory, sameEdits, type Edits, type Gesture } from '../editor/history'
import { fullFrame, orientedSize, sameProjection, sameRect } from '../editor/geometry'
import { createAdjustment, editGesturePreview, requestProfile, sameImage, type Frame, type LivePreview } from '../render/preview'
import { flushSync } from 'react-dom'
import type { Photo } from './App'
import { enhance, type Profile } from '../editor/analysis'
import { defaultLab, displacesPixels } from '../editor/lab'

interface Request {
  edits: Edits
  cropping: boolean
  gesture?: Gesture
  live?: LivePreview
  settle?: boolean
}

interface Preview extends Request {
  frame: Frame
  refining?: boolean
}

type EditingTool = 'adjust' | 'crop' | 'retouch'
const toolShortcuts = { KeyA: 'adjust', KeyB: 'retouch', KeyC: 'crop' } as const

// Finish one frame while dragging and keep just the latest position for the
// next pass. Cancelling every in-flight job would starve a continuous drag.
function previewQueue(source: Photo['preview'], publish: (result: Preview | null) => void) {
  let renderer: ReturnType<typeof createAdjustment> | undefined
  let active: Request | undefined
  let queued: Request | undefined
  let controller: AbortController | undefined
  let discard = false
  let refining = false
  let scheduled = 0
  let held: Gesture | undefined
  let resume: (() => void) | undefined

  function setGesture(gesture?: Gesture) {
    held = gesture
    resume?.()
  }

  async function run() {
    scheduled = 0
    if (!queued) return
    const job = active = queued
    // A release can arrive while the final pointer sample is still queued.
    // Finish that draft, then refine it without rendering an extra large draft.
    queued = job.live && job.settle ? { edits: job.edits, cropping: job.cropping, settle: true } : undefined
    discard = false
    refining = false
    controller = new AbortController()
    const { signal } = controller
    try {
      renderer ??= createAdjustment(source)
      const frame = await renderer.render(job.edits, job.cropping, signal, () => discard, async paint => {
        if (signal.aborted || discard) return false
        refining = true
        publish({ ...job, frame: paint(), refining: true })
        // Keep displaying completed positions during a drag. Refine only when
        // there is no newer position ready to render.
        if (queued) {
          controller?.abort()
          return false
        }
        // A continuous pointer drag can deliver its React update just after
        // rAF. Let that update cancel refinement without killing a warm worker.
        if (held && held === job.gesture && !held.arrow) await new Promise<void>(resolve => {
          const timer = setTimeout(finish, 32)
          resume = finish
          function finish() {
            resume = undefined
            clearTimeout(timer)
            signal.removeEventListener('abort', finish)
            resolve()
          }
          signal.addEventListener('abort', finish, { once: true })
        })
        return !signal.aborted && !discard
      }, job.live, job.settle)
      if (frame && !signal.aborted && !discard) publish({ ...job, frame })
    } catch {
      if (!signal.aborted && !discard && !queued) {
        publish(null)
      }
    } finally {
      active = undefined
      controller = undefined
      if (queued) void run()
    }
  }

  function request(next?: Request, gesture = next?.gesture) {
    if (active?.live && queued?.live && queued.gesture === active.gesture && next && !next.live &&
      next.edits === queued.edits && next.cropping === queued.cropping) {
      // Aborting here also throws away the decoded source and all native inputs.
      discard = true
      queued.settle = true
      return
    }
    if (active?.live && next && !next.live && next.edits === active.edits && next.cropping === active.cropping) {
      // The final draft is already rendering. Publish it before requesting exact pixels.
      queued = { ...next, settle: true }
      return
    }
    queued = next
    if (active) {
      const sameGesture = gesture && active.gesture === gesture
      const movingCrop = next?.gesture && next.cropping && active.cropping && sameImage(active.edits, next.edits)
      // Separate arrow taps create separate history entries but can share the
      // running preview. Never let a discarded drag delay a new gesture.
      const stepping = next && gesture?.arrow && active.gesture?.arrow === gesture.arrow
      const returningToStart = next && next.edits === active.gesture?.start
      if (returningToStart || (sameGesture && !next)) discard = true
      if ((refining && next) || (!sameGesture && (discard || (!movingCrop && !stepping)))) controller?.abort()
    } else if (!next) {
      cancelAnimationFrame(scheduled)
      scheduled = 0
    } else if (!scheduled) {
      scheduled = requestAnimationFrame(run)
    }
  }

  return { request, setGesture, dispose() { request(); renderer?.dispose() } }
}

function useFrame(source: Photo['preview'] | undefined, documentEdits: Edits, tool: EditingTool, gesture?: Gesture, preset = false) {
  const cropping = tool === 'crop'
  // Brush positions and donors address the image before Lab. Sorting and
  // smearing cannot be inverted reliably while the underlying pixels change.
  const labHidden = tool === 'retouch' && displacesPixels(documentEdits.lab)
  const edits = useMemo(() => labHidden ? { ...documentEdits, lab: defaultLab } : documentEdits, [labHidden, documentEdits])
  const neutral = sameEdits(edits, initialHistory.current)
  const [preview, setPreview] = useState<Preview | null>()
  // Crossing the starting value mid-drag should not switch rasters twice.
  const moved = gesture && (gesture.start !== documentEdits || preview?.gesture === gesture && preview.live)
  const live = source && gesture && !preset && !cropping && moved &&
    gesture.start.geometry === edits.geometry
    ? editGesturePreview(source, edits, labHidden ? { ...gesture.start, lab: defaultLab } : gesture.start) : undefined
  const queue = useRef<ReturnType<typeof previewQueue>>(null)
  const [retrying, setRetrying] = useState(false)
  const failed = preview === null
  const pending = !neutral && !failed &&
    (preview?.edits !== edits || preview.cropping !== cropping || preview.live !== live || !!preview.refining)

  useLayoutEffect(() => {
    if (!source || failed) return
    const session = previewQueue(source, result => flushSync(() => setPreview(result)))
    queue.current = session
    return () => {
      queue.current = null
      session.dispose()
    }
  }, [source, failed])

  useLayoutEffect(() => {
    queue.current?.setGesture(preset ? undefined : gesture)
  }, [source, failed, gesture, preset])

  useLayoutEffect(() => {
    if (!queue.current) return
    if (neutral) {
      queue.current.request(undefined, gesture)
      setPreview(undefined)
    } else if (preview?.edits === edits && preview.cropping === cropping && preview.live === live && !preview.refining) {
      // The gesture returned to the frame already on screen.
      queue.current.request(undefined, gesture)
    } else {
      const settle = !live && !!preview?.live && preview.edits === edits && preview.cropping === cropping
      queue.current.request({ edits, cropping, gesture, live, settle })
    }
    // A commit retains the draft object. Only a temporary preview needs another pass.
  }, [source, edits, cropping, failed, live])

  useLayoutEffect(() => {
    if (retrying && !pending) setRetrying(false)
  }, [retrying, pending])

  return {
    frame: neutral ? source : preview?.frame ?? source,
    labHidden, displaced: !neutral && !!preview && displacesPixels(preview.edits.lab),
    pending, failed, retrying,
    retry() {
      setRetrying(true)
      setPreview(undefined)
    },
  }
}

export function useEditor(photo?: Photo) {
  const [history, dispatch] = useReducer(edit, photo?.saved?.edits,
    saved => saved ? { ...initialHistory, current: saved } : initialHistory)
  const { current, draft, past, future } = history
  const edits = draft && !sameEdits(draft.edits, current) ? draft.edits : current
  const [tool, setTool] = useState<EditingTool>('adjust')
  const [tab, setTab] = useState<'Tone / FX' | 'Presets' | 'Lab'>('Tone / FX')
  const cropping = tool === 'crop'
  const preview = useFrame(photo?.preview, edits, tool, draft?.gesture, !!draft?.preset)
  const profile = useRef<Profile | null>(null)
  const analysis = useRef<AbortController>(null)
  const [autoStatus, setAutoStatus] = useState<'idle' | 'analyzing' | 'empty' | 'failed'>('idle')
  const bounds = photo && orientedSize(photo, edits.geometry)
  const [before, setComparing] = useState(false)
  const frame = before ? photo?.preview : preview.frame
  const mapping = frame?.mapping
  const area = edits.geometry.crop ?? (bounds && fullFrame(bounds))
  const retouchReady = tool === 'retouch' && !before && !preview.failed && !preview.displaced && !!mapping && !!area &&
    sameProjection(mapping.geometry, edits.geometry) && sameRect(mapping.area, area)

  useLayoutEffect(() => {
    // A failed preview removes the crop handles and their pointer capture.
    if (preview.failed) dispatch('cancel')
  }, [preview.failed])

  useLayoutEffect(() => () => analysis.current?.abort(), [])

  async function autoEnhance() {
    if (!photo || draft || preview.failed || analysis.current || autoStatus === 'empty') return
    if (profile.current) {
      dispatch({ adjustments: enhance(current.adjustments, profile.current) })
      return
    }

    const controller = new AbortController()
    analysis.current = controller
    const { signal } = controller
    setAutoStatus('analyzing')
    try {
      const result = await requestProfile({ analyze: 'original', pixels: photo.preview.pixels.data }, signal)
      if (signal.aborted) return
      profile.current = result ?? null
      setAutoStatus(result ? 'idle' : 'empty')
      if (result) dispatch({ enhance: result, expected: history })
    } catch {
      if (!signal.aborted) setAutoStatus('failed')
    } finally {
      analysis.current = null
    }
  }

  function setBefore(value: boolean) {
    if (value && draft && !draft.preset) dispatch('cancel')
    setComparing(value)
  }

  function switchTool(next: EditingTool) {
    if (next === tool) return
    dispatch('cancel')
    setComparing(false)
    setTool(next)
  }

  useEffect(() => {
    if (!photo) return
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return
      const target = event.target
      if (target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role=textbox]'))) return

      if (event.key === 'Escape' && (draft || before)) {
        event.preventDefault()
        cancel()
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
        Object.hasOwn(toolShortcuts, event.code)) {
        event.preventDefault()
        switchTool(toolShortcuts[event.code as keyof typeof toolShortcuts])
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey &&
        (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')) {
        event.preventDefault()
        dispatch(event.shiftKey ? 'redo' : 'undo')
      }
    }
    function cancel() {
      setComparing(false)
      dispatch('cancel')
    }
    function blur() {
      if (draft?.preset) setComparing(false)
      else cancel()
    }
    document.addEventListener('keydown', shortcut, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('keydown', shortcut, true)
      window.removeEventListener('blur', blur)
    }
  }, [photo, !!draft, !!draft?.preset, before, tool])

  return {
    dispatch, current, adjustments: edits.adjustments, local: edits.local, lab: edits.lab, cropping, tool, switchTool, retouchReady,
    sourceFile: photo?.file,
    tab, preset: draft?.preset, labHidden: preview.labHidden,
    switchTab(next: typeof tab) {
      if (next === tab) return
      dispatch('cancel')
      setTab(next)
    },
    autoEnhance, autoStatus,
    geometry: edits.geometry, bounds, dimensions: edits.geometry.crop ?? bounds,
    frame, editing: !!draft,
    rendering: !before && (preview.pending || autoStatus === 'analyzing'), previewFailed: preview.failed,
    retryingPreview: preview.retrying, retryPreview: preview.retry,
    before, setBefore,
    canUndo: past.length > 0, canRedo: future.length > 0,
    modified: !sameEdits(current, initialHistory.current),
  }
}

export type Editor = ReturnType<typeof useEditor>

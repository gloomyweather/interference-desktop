import { useLayoutEffect, useRef } from 'react'
import type { Editor } from '../app/useEditor'
import { CropOverlay } from './CropOverlay'
import type { Photo } from '../app/App'
import type { useNavigation } from './useNavigation'
import type { Retouch } from './useRetouch'
import { RetouchOverlay } from './RetouchOverlay'

export function ImagePreview({ photo, editor, view, retouch }: {
  photo: Photo
  editor: Editor
  view: ReturnType<typeof useNavigation>
  retouch: Retouch
}) {
  const host = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number, x: number, y: number }>(null)
  const frame = editor.frame!
  const { width, height } = frame.size
  // A previous Adjust frame can still be cropped while the full image renders.
  // Capture a drag only when its coordinate system matches the visible frame.
  const crop = editor.cropping && !editor.before && !editor.previewFailed &&
    width === editor.bounds?.width && height === editor.bounds.height
  const { canvas } = frame
  useLayoutEffect(() => {
    host.current!.append(canvas)
    return () => canvas.remove()
  }, [canvas])

  return (
    <div ref={view.stage} className="stage">
      <div className="photo" data-pan={view.canPan}
        style={{ aspectRatio: width / height,
          width: view.fitted ? `min(100cqw, 100cqh * ${width / height})` : width * view.scale,
          transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px)` }}
        onPointerDown={event => {
          const leftPan = event.button === 0 && (editor.tool !== 'retouch' || editor.before)
          if (!view.canPan || (!leftPan && event.button !== 1) || !event.isPrimary) return
          event.preventDefault()
          host.current?.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { id: event.pointerId, x: event.clientX - view.x, y: event.clientY - view.y }
        }}
        onPointerMove={event => {
          const start = drag.current
          if (start?.id === event.pointerId) view.pan(event.clientX - start.x, event.clientY - start.y)
        }}
        onLostPointerCapture={() => { drag.current = null }}
        onKeyDown={event => {
          switch (event.key) {
            case 'ArrowLeft': view.pan(view.x + 40, view.y); break
            case 'ArrowRight': view.pan(view.x - 40, view.y); break
            case 'ArrowUp': view.pan(view.x, view.y + 40); break
            case 'ArrowDown': view.pan(view.x, view.y - 40); break
            default: return
          }
          event.preventDefault()
        }}>
        <div ref={host} role="img" aria-label={photo.file.name} tabIndex={view.canPan ? 0 : undefined} />
        {crop && <CropOverlay editor={editor} view={view} />}
        {editor.retouchReady && <RetouchOverlay editor={editor} retouch={retouch} view={view} photo={photo} />}
      </div>
    </div>
  )
}

export function Histogram({ bins }: { bins: Float64Array }) {
  const peak = Math.max(...bins) || 1
  const points = Array.from(bins, (count, i) => `${i + 0.5},${44 - 43.5 * count / peak}`)
  return (
    <svg viewBox="0 0 256 44" preserveAspectRatio="none" role="img" aria-label="Luminance">
      <path d={`M0,44 L${points.join(' ')} L256,44`} />
    </svg>
  )
}

function shutter(seconds: number) {
  const denominator = Math.round(1 / seconds)
  return seconds < 1 && 1 / denominator === seconds ? `1/${denominator} s` : `${seconds} s`
}

export function CameraInfo({ camera }: { camera: NonNullable<Photo['camera']> }) {
  const { model, focalLength, aperture, seconds, iso } = camera
  const settings = [
    focalLength && `${focalLength} mm`,
    aperture && `f/${aperture}`,
    seconds && shutter(seconds),
    iso && `ISO ${iso}`,
  ].filter(Boolean).join(' · ')
  if (!model && !settings) return null
  return (
    <div className="camera">
      {model && <div title={model}>{model}</div>}
      {settings && <div>{settings}</div>}
    </div>
  )
}

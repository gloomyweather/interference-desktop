import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { useEditGesture } from './useEditGesture'
import type { useNavigation } from './useNavigation'
import type { Editor } from '../app/useEditor'
import { dragCrop, handles, type Handle } from '../editor/crop'
import { fullFrame, sameRect, withCrop, type Rect } from '../editor/geometry'
import './crop.css'

interface Drag {
  id: number
  handle: Handle
  rect: Rect
  last: Rect
  x: number
  y: number
  sx: number
  sy: number
}

const keyboardFocus = ':root:not([data-pointer-focus]) :focus-visible'

export function CropOverlay({ editor, view }: { editor: Editor, view: ReturnType<typeof useNavigation> }) {
  const { geometry, dispatch, editing } = editor
  const bounds = editor.bounds!
  const rect = geometry.crop ?? fullFrame(bounds)
  const { drag, beginKey, handlers } = useEditGesture<Drag>(editor)
  const layer = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null)

  // Keep the guides together in the pointer event, even when React hasn't
  // published the next integer selection and histogram yet.
  function position({ x, y, width, height }: Rect, active?: Drag) {
    // Translate from the original edges. An absolute fractional transform
    // would blur the one-pixel lines even when the frame is at rest.
    if (active?.handle === 'move') {
      const dx = (x - active.rect.x) / active.sx, dy = (y - active.rect.y) / active.sy
      const offset = `translate(${dx}px, ${dy}px)`
      frame.current!.style.transform = offset
      shade.current!.style.transform = offset
      return
    }
    for (const { style } of [frame.current!, shade.current!]) {
      style.transform = ''
      style.left = x / bounds.width * 100 + '%'
      style.top = y / bounds.height * 100 + '%'
      style.width = width / bounds.width * 100 + '%'
      style.height = height / bounds.height * 100 + '%'
    }
  }

  useLayoutEffect(() => {
    if (drag.current) return
    position(rect)
    const focused = layer.current?.querySelector<HTMLElement>(keyboardFocus)
    if (focused) view.reveal(focused)
  }, [geometry, view.scale, editing])

  function start(event: PointerEvent<HTMLButtonElement>, handle: Handle) {
    if (event.button !== 0 || !event.isPrimary || event.altKey || editing) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    const box = layer.current!.getBoundingClientRect()
    drag.current = {
      id: event.pointerId, handle, rect, last: rect, x: event.clientX, y: event.clientY,
      sx: bounds.width / box.width, sy: bounds.height / box.height,
    }
    dispatch('start')
  }

  function move(event: PointerEvent) {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return
    const dx = (event.clientX - active.x) * active.sx
    const dy = (event.clientY - active.y) * active.sy
    position(dragCrop(active.rect, bounds, active.handle, dx, dy, geometry.aspect, 'overlay'), active)
    const next = dragCrop(active.rect, bounds, active.handle, dx, dy, geometry.aspect)
    // Multiple pointer events can arrive before the next React render.
    if (sameRect(active.last, next)) return
    active.last = next
    dispatch({ preview: withCrop(geometry, bounds, next) })
  }

  function nudge(event: KeyboardEvent, handle: Handle) {
    const step = event.shiftKey ? 10 : 1
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    if (!dx && !dy) return
    event.stopPropagation()
    if (!beginKey(event)) return
    const next = dragCrop(rect, bounds, handle, dx, dy, geometry.aspect, 'keyboard')
    dispatch({ preview: withCrop(geometry, bounds, next) })
  }

  return (
    <div className="crop-layer" ref={layer} role="group" aria-label="Crop frame"
      onFocus={event => { if (event.target.matches(keyboardFocus)) view.reveal(event.target) }}
      onPointerMove={move} {...handlers}>
      <div className="crop-shade" aria-hidden="true"><div ref={shade} /></div>
      <div className="crop-frame" ref={frame}>
        <button className="crop-move" aria-label="Move crop"
          onPointerDown={event => start(event, 'move')} onKeyDown={event => nudge(event, 'move')} />
        {handles.map(handle => (
          <button key={handle} className="crop-handle" data-handle={handle}
            aria-label={`Resize crop ${handle}`}
            onPointerDown={event => start(event, handle)} onKeyDown={event => nudge(event, handle)} />
        ))}
      </div>
    </div>
  )
}

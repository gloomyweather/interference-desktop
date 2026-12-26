import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import type { Photo } from '../app/App'
import type { Editor } from '../app/useEditor'
import type { Ellipse, LocalEdit, Point, Stroke } from '../editor/local'
import type { Frame } from '../render/preview'
import { createProjection } from '../render/project'
import { ellipsePath, strokePath } from './retouchShapes'
import { useEditGesture } from './useEditGesture'
import type { useNavigation } from './useNavigation'
import type { Retouch } from './useRetouch'

type AreaEdit = Extract<LocalEdit, { area: Ellipse }>
type BrushEdit = Extract<LocalEdit, { tool: 'brush' | 'healing' }>
type Handle = 'move' | 'top left' | 'top right' | 'bottom left' | 'bottom right'

interface Drag {
  id: number
  start: Point
  previous: Point
  edit: LocalEdit
  handle?: Handle
  viewport: ReturnType<typeof mapViewport>
}

const handles: Handle[] = ['move', 'top left', 'top right', 'bottom left', 'bottom right']
const keyboardFocus = ':root:not([data-pointer-focus]) :focus-visible'

function mapViewport(mapping: Frame['mapping']) {
  const { source, area, geometry } = mapping
  const raster = mapping.raster ?? mapping
  const projection = createProjection(raster.source, geometry)
  const sx = raster.source.width / source.width, sy = raster.source.height / source.height
  const vx = raster.area.width / area.width, vy = raster.area.height / area.height
  const limit = (value: number, size: number) => Math.min(size, Math.max(0, value))

  function toView(point: Point) {
    const displayed = projection.toFrame(point.x * sx, point.y * sy)
    return { x: (displayed.x - raster.area.x) / vx, y: (displayed.y - raster.area.y) / vy }
  }

  function fromView(x: number, y: number) {
    const point = projection.toSource(raster.area.x + limit(x, area.width) * vx,
      raster.area.y + limit(y, area.height) * vy)
    return { x: limit(point.x / sx, source.width), y: limit(point.y / sy, source.height) }
  }

  return {
    toView, fromView, area,
    keepVisible(point: Point) {
      const { x, y } = toView(point)
      return x >= 0 && x <= area.width && y >= 0 && y <= area.height ? point : fromView(x, y)
    },
  }
}

function areaFromPoints(start: Point, end: Point, feather: number): Ellipse {
  return {
    center: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
    radiusX: Math.max(0.5, Math.abs(start.x - end.x) / 2),
    radiusY: Math.max(0.5, Math.abs(start.y - end.y) / 2),
    feather,
  }
}

function handlePoint(area: Ellipse, handle: Handle) {
  if (handle === 'move') return area.center
  return {
    x: area.center.x + (handle.endsWith('left') ? -area.radiusX : area.radiusX),
    y: area.center.y + (handle.startsWith('top') ? -area.radiusY : area.radiusY),
  }
}

function changeArea(area: Ellipse, handle: Handle, dx: number, dy: number): Ellipse {
  const point = handlePoint(area, handle)
  if (handle === 'move') return { ...area, center: { x: point.x + dx, y: point.y + dy } }
  const opposite = { x: 2 * area.center.x - point.x, y: 2 * area.center.y - point.y }
  return areaFromPoints(opposite, { x: point.x + dx, y: point.y + dy }, area.feather)
}

function appendPoint(edit: BrushEdit, point: Point): BrushEdit {
  if (edit.tool === 'healing') {
    const stroke = { ...edit.stroke, points: [...edit.stroke.points, point] }
    return { ...edit, stroke }
  }
  const index = edit.strokes.length - 1
  const stroke = edit.strokes[index]!
  return { ...edit, strokes: [...edit.strokes.slice(0, index), { ...stroke, points: [...stroke.points, point] }] }
}

function hasDonorPixels(photo: Photo, point: Point, radius: number) {
  const { width, height, data } = photo.preview.pixels
  const sx = width / photo.width, sy = height / photo.height
  const centerX = point.x * sx, centerY = point.y * sy
  const radiusX = Math.max(0.75, radius * sx), radiusY = Math.max(0.75, radius * sy)
  for (let y = Math.max(0, Math.floor(centerY - radiusY)); y < Math.min(height, centerY + radiusY); y++) {
    for (let x = Math.max(0, Math.floor(centerX - radiusX)); x < Math.min(width, centerX + radiusX); x++) {
      const dx = (x + 0.5 - centerX) / radiusX, dy = (y + 0.5 - centerY) / radiusY
      if (dx * dx + dy * dy <= 1 && data[4 * (y * width + x) + 3]) return true
    }
  }
  return false
}

export function RetouchOverlay({ editor, retouch, view, photo }: {
  editor: Editor
  retouch: Retouch
  view: ReturnType<typeof useNavigation>
  photo: Photo
}) {
  const layer = useRef<HTMLDivElement>(null)
  const cursor = useRef<SVGPathElement>(null)
  const hover = useRef<Point>(null)
  const { drag, beginKey, handlers } = useEditGesture<Drag>(editor)
  const viewport = mapViewport(editor.frame!.mapping)
  const { area, toView, fromView } = viewport
  const brush = retouch.tool === 'brush' || retouch.tool === 'healing'
  const selected = retouch.active
  const selectedArea = selected && 'area' in selected ? selected.area : undefined

  function toSource(event: PointerEvent, current = viewport) {
    const bounds = layer.current!.getBoundingClientRect()
    return current.fromView((event.clientX - bounds.left) * current.area.width / bounds.width,
      (event.clientY - bounds.top) * current.area.height / bounds.height)
  }

  function position(point?: Point) {
    const outline = point && brush && !retouch.choosingDonor
      ? ellipsePath({ center: point, radiusX: retouch.config.diameter / 2,
        radiusY: retouch.config.diameter / 2, feather: 0 }, toView)
      : ''
    cursor.current?.setAttribute('d', outline)
  }

  useLayoutEffect(() => position(hover.current ?? undefined))

  function start(event: PointerEvent<HTMLElement>, handle?: Handle) {
    if (event.button !== 0 || !event.isPrimary || editor.editing) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    const point = toSource(event)
    if (retouch.choosingDonor) {
      if (hasDonorPixels(photo, point, retouch.config.diameter / 2)) retouch.applyDonor(point)
      else retouch.rejectDonor()
      return
    }
    const stroke: Stroke = { points: [point], diameter: retouch.config.diameter, feather: retouch.config.feather }
    let edit: LocalEdit
    if (handle && selected && 'area' in selected) {
      edit = selected
    } else {
      const id = selected?.tool === 'brush' ? selected.id : retouch.allocateId()
      switch (retouch.tool) {
        case 'brush':
          edit = selected?.tool === 'brush' ? { ...selected, strokes: [...selected.strokes, stroke] }
            : { id, tool: 'brush', strokes: [stroke], exposure: retouch.config.exposure }
          break
        case 'healing':
          if (!retouch.donor) return
          if (!hasDonorPixels(photo, retouch.donor, stroke.diameter / 2)) {
            retouch.rejectDonor()
            return
          }
          edit = { id, tool: 'healing', stroke, donor: retouch.donor }
          break
        case 'selective':
          edit = { id, tool: 'selective', area: areaFromPoints(point, point, retouch.config.feather),
            exposure: retouch.config.exposure, saturation: retouch.config.saturation, blur: retouch.config.blur }
          break
        case 'redEye':
          edit = { id, tool: 'redEye', area: areaFromPoints(point, point, retouch.config.feather),
            strength: retouch.config.strength }
          break
      }
    }
    layer.current!.setPointerCapture(event.pointerId)
    // Native refinement can replace a rounded raster crop mid-gesture.
    // Keep every point in the same display-to-source mapping until release.
    drag.current = { id: event.pointerId, start: point, previous: point, edit, handle, viewport }
    retouch.select(edit.id)
    editor.dispatch('start')
    if (!handle) editor.dispatch({ local: edit })
  }

  function move(event: PointerEvent) {
    const gesture = drag.current?.id === event.pointerId ? drag.current : null
    const point = toSource(event, gesture?.viewport)
    hover.current = point
    position(point)
    if (!gesture) return
    if (point.x === gesture.previous.x && point.y === gesture.previous.y) return
    gesture.previous = point
    const { edit, handle, start } = gesture
    if ('area' in edit) {
      if (handle) {
        const anchor = handlePoint(edit.area, handle)
        const next = gesture.viewport.keepVisible({ x: anchor.x + point.x - start.x, y: anchor.y + point.y - start.y })
        editor.dispatch({ local: { ...edit, area: changeArea(edit.area, handle, next.x - anchor.x, next.y - anchor.y) } })
      } else {
        editor.dispatch({ local: { ...edit, area: areaFromPoints(start, point, edit.area.feather) } })
      }
    } else {
      gesture.edit = appendPoint(edit, point)
      editor.dispatch({ local: gesture.edit })
    }
  }

  function nudge(event: KeyboardEvent, edit: AreaEdit, handle: Handle) {
    const step = event.shiftKey ? 10 : 1
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    if (!dx && !dy) return
    event.stopPropagation()
    if (!beginKey(event)) return
    const point = handlePoint(edit.area, handle)
    const projected = toView(point)
    const next = fromView(projected.x + dx, projected.y + dy)
    if (Math.hypot(next.x - point.x, next.y - point.y) < 0.000001) return
    const changed = changeArea(edit.area, handle, next.x - point.x, next.y - point.y)
    editor.dispatch({ local: { ...edit, area: changed } })
  }

  const donor = retouch.tool === 'healing' && (retouch.donor ?? (selected?.tool === 'healing' ? selected.donor : undefined))
  const donorView = donor && toView(donor)
  const positions = (point: Point) => ({
    left: `${100 * point.x / area.width}%`, top: `${100 * point.y / area.height}%`,
  })
  const strokes = selected?.tool === 'brush' ? selected.strokes : selected?.tool === 'healing' ? [selected.stroke] : []

  return (
    <div className="retouch-layer" ref={layer} tabIndex={-1}
      role="group" aria-label="Local adjustment area"
      onFocus={event => { if (event.target.matches(keyboardFocus)) view.reveal(event.target) }}
      onPointerDown={event => start(event)} onPointerMove={move}
      onPointerLeave={() => { hover.current = null; position() }}
      {...handlers}
      onPointerUp={event => {
        if (drag.current?.id === event.pointerId) move(event)
        handlers.onPointerUp(event)
      }}>
      <svg className="retouch-preview" viewBox={`0 0 ${area.width} ${area.height}`}
        preserveAspectRatio="none" aria-hidden="true">
        {retouch.showMask && selected && <g data-mask-overlay="">
          {[0, 0.33, 0.66].map(weight => {
            const scale = (feather: number) => 1 - weight * feather / 100
            const path = selectedArea ? ellipsePath(selectedArea, toView, scale(selectedArea.feather))
              : strokes.map(stroke => strokePath(stroke, toView, scale(stroke.feather))).join('')
            return <path key={weight} className="retouch-mask" d={path} />
          })}
        </g>}
        {selectedArea && <path className="retouch-outline" d={ellipsePath(selectedArea, toView)} />}
        <path ref={cursor} className="retouch-cursor" />
      </svg>
      {donorView && <span className="retouch-donor" style={positions(donorView)} aria-hidden="true">+</span>}
      {selected && 'area' in selected && handles.map(handle => {
        const point = toView(handlePoint(selected.area, handle))
        const epsilon = 0.000001
        if (point.x < -epsilon || point.y < -epsilon || point.x > area.width + epsilon || point.y > area.height + epsilon) return null
        return (
          <button type="button" className="retouch-handle" key={handle} data-move={handle === 'move'}
            style={positions(point)} aria-label={handle === 'move' ? 'Move mask' : `Resize mask ${handle}`}
            onPointerDown={event => start(event, handle)} onKeyDown={event => nudge(event, selected, handle)} />
        )
      })}
    </div>
  )
}

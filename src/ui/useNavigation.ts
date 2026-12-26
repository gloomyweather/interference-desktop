import { useLayoutEffect, useRef, useState } from 'react'
import type { Size } from '../editor/geometry'

const center = { x: 0, y: 0 }
const constrain = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v))

export function useNavigation(photo?: Size) {
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState<number>()
  const [offset, setOffset] = useState(center)

  useLayoutEffect(() => {
    const element = stage.current
    if (!element) return
    function measure() {
      setSize({ width: element!.clientWidth, height: element!.clientHeight })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [])

  const fit = photo && size.width && size.height
    ? Math.min(size.width / photo.width, size.height / photo.height) : 1
  const scale = zoom ?? fit
  const minimum = Math.min(fit, 0.05)
  const maximum = Math.max(fit * 2, 16)
  const limitX = Math.max(0, ((photo?.width ?? 0) * scale - size.width) / 2)
  const limitY = Math.max(0, ((photo?.height ?? 0) * scale - size.height) / 2)
  const x = constrain(offset.x, limitX)
  const y = constrain(offset.y, limitY)

  function changeZoom(next?: number) {
    setZoom(next)
    setOffset(next ? { x: x * next / scale, y: y * next / scale } : center)
  }

  return {
    reveal(element: HTMLElement) {
      const area = stage.current!.getBoundingClientRect()
      const box = element.getBoundingClientRect()
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2
      const dx = Math.max(area.left - cx, 0) + Math.min(area.right - cx, 0)
      const dy = Math.max(area.top - cy, 0) + Math.min(area.bottom - cy, 0)
      if (dx || dy) setOffset({ x: constrain(x + dx, limitX), y: constrain(y + dy, limitY) })
    },
    stage, scale, x, y, fitted: zoom === undefined,
    zoomIn: () => changeZoom(Math.min(maximum, scale * 1.25)),
    zoomOut: () => changeZoom(Math.max(minimum, scale / 1.25)),
    canZoomIn: !!photo && scale < maximum,
    canZoomOut: !!photo && scale > minimum,
    fit: () => changeZoom(),
    actual: () => { setZoom(1); setOffset(center) },
    canPan: limitX > 0 || limitY > 0,
    pan: (x: number, y: number) => setOffset({ x: constrain(x, limitX), y: constrain(y, limitY) }),
  }
}

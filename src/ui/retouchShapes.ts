import type { Ellipse, Point, Stroke } from '../editor/local'

type Project = (point: Point) => Point

function polygon(points: readonly Point[], project: Project) {
  const coordinates = points.map(point => {
    const { x, y } = project(point)
    return `${x.toFixed(3)},${y.toFixed(3)}`
  })
  return `M${coordinates.join('L')}Z`
}

export function ellipsePath(area: Ellipse, project: Project, scale = 1, steps = 32) {
  const points = Array.from({ length: steps }, (_, index) => {
    const angle = 2 * Math.PI * index / steps
    return {
      x: area.center.x + area.radiusX * scale * Math.cos(angle),
      y: area.center.y + area.radiusY * scale * Math.sin(angle),
    }
  })
  return polygon(points, project)
}

export function strokePath(stroke: Stroke, project: Project, scale = 1) {
  const radius = stroke.diameter * scale / 2
  let path = ''
  for (let index = 0; index < stroke.points.length; index++) {
    const point = stroke.points[index]!
    path += ellipsePath({ center: point, radiusX: radius, radiusY: radius, feather: 0 }, project, 1, 16)
    const previous = stroke.points[index - 1]
    if (!previous) continue
    const dx = point.x - previous.x
    const dy = point.y - previous.y
    const length = Math.hypot(dx, dy)
    if (!length) continue
    const x = -dy * radius / length
    const y = dx * radius / length
    path += polygon([
      { x: previous.x - x, y: previous.y - y },
      { x: point.x - x, y: point.y - y },
      { x: point.x + x, y: point.y + y },
      { x: previous.x + x, y: previous.y + y },
    ], project)
  }
  return path
}

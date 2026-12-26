import { orientedSize, type Geometry, type Rect } from '../editor/geometry'

export function drawGeometry(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: ImageBitmap | HTMLCanvasElement, geometry: Geometry, area: Rect) {
  const { width, height } = orientedSize(source, geometry)
  context.save()
  context.clearRect(0, 0, area.width, area.height)
  context.translate(width / 2 - area.x, height / 2 - area.y)
  context.rotate(geometry.turns * Math.PI / 2)
  if (geometry.mirrored) context.scale(-1, 1)
  context.drawImage(source, -source.width / 2, -source.height / 2)
  context.restore()
}

import { orientedSize, type Geometry, type Size } from '../editor/geometry.ts'
import type { Point } from '../editor/local.ts'

export function needsProjection(geometry: Geometry) {
  return geometry.straighten !== 0 || geometry.horizontal !== 0 || geometry.vertical !== 0
}

export function projectFrame(source: ImageData, geometry: Geometry) {
  const { width, height } = orientedSize(source, geometry)
  const target = new ImageData(width, height)
  project(source, target, geometry, 0, 0)
  return target
}

// Inverse map, centred on pixel boundaries. Scale enough to cover every corner
// even on the side where perspective makes the denominator smallest.
function projection(source: Size, geometry: Geometry) {
  const { width, height } = orientedSize(source, geometry)
  const angle = geometry.straighten * Math.PI / 180
  const px = geometry.horizontal * 0.004
  const py = geometry.vertical * 0.004
  const scale = Math.cos(angle) + Math.abs(Math.sin(angle)) * Math.max(width / height, height / width)
    + Math.abs(px) + Math.abs(py)
  const rotation = angle + geometry.turns * Math.PI / 2
  const cos = Math.cos(rotation), sin = Math.sin(rotation)
  const sign = geometry.mirrored ? -1 : 1
  return {
    xx: sign * cos, xy: sign * sin, yx: -sin, yy: cos,
    dx: 2 * px / width, dy: 2 * py / height, scale, width, height,
  }
}

// Both directions use pixel-edge coordinates. The centre of the first pixel is
// at (0.5, 0.5), while the interpolation indices in project() start at zero.
export function createProjection(source: Size, geometry: Geometry) {
  const { xx, xy, yx, yy, dx, dy, scale, width, height } = projection(source, geometry)
  return {
    toSource(frameX: number, frameY: number): Point {
      const x = frameX - width / 2
      const y = frameY - height / 2
      const factor = 1 / (scale + dx * x + dy * y)
      return { x: source.width / 2 + (xx * x + xy * y) * factor,
        y: source.height / 2 + (yx * x + yy * y) * factor }
    },
    toFrame(sourceX: number, sourceY: number): Point {
      const x = sourceX - source.width / 2
      const y = sourceY - source.height / 2
      const u = xx * x + yx * y
      const v = xy * x + yy * y
      const factor = scale / (1 - dx * u - dy * v)
      return { x: width / 2 + u * factor, y: height / 2 + v * factor }
    },
  }
}

type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>

// Sample the original directly, including quarter-turns, to avoid accumulating
// interpolation errors. Offsets refer to the full frame, including for strips.
export function project(source: Pixels, target: Pixels, geometry: Geometry, left: number, top: number) {
  const { xx, xy, yx, yy, dx, dy, scale, width, height } = projection(source, geometry)
  const input = source.data, output = target.data
  const maxX = source.width - 1, maxY = source.height - 1
  const stride = source.width * 4
  let i = 0
  for (let row = 0; row < target.height; row++) {
    const y = top + row + 0.5 - height / 2
    for (let col = 0; col < target.width; col++) {
      const x = left + col + 0.5 - width / 2
      const factor = 1 / (scale + dx * x + dy * y)
      const u = Math.min(maxX, Math.max(0, maxX / 2 + (xx * x + xy * y) * factor))
      const v = Math.min(maxY, Math.max(0, maxY / 2 + (yx * x + yy * y) * factor))
      const x0 = Math.floor(u), y0 = Math.floor(v)
      const a = y0 * stride + x0 * 4
      const b = x0 === maxX ? a : a + 4
      const c = y0 === maxY ? a : a + stride
      const d = c + (b - a)
      // Interpolate premultiplied colour to avoid dark fringes at alpha edges.
      const fx = u - x0, fy = v - y0
      const wa = (1 - fx) * (1 - fy) * input[a + 3]!
      const wb = fx * (1 - fy) * input[b + 3]!
      const wc = (1 - fx) * fy * input[c + 3]!
      const wd = fx * fy * input[d + 3]!
      const alpha = wa + wb + wc + wd
      const gain = alpha ? 1 / alpha : 0
      output[i++] = (wa * input[a]! + wb * input[b]! + wc * input[c]! + wd * input[d]!) * gain
      output[i++] = (wa * input[a + 1]! + wb * input[b + 1]! + wc * input[c + 1]! + wd * input[d + 1]!) * gain
      output[i++] = (wa * input[a + 2]! + wb * input[b + 2]! + wc * input[c + 2]! + wd * input[d + 2]!) * gain
      output[i++] = alpha
    }
  }
}

import type { Dithering } from '../editor/dithering'
import { blendDither, createDither } from './dither'
import { histogram } from './histogram'

export interface DitherTask {
  pixels: Uint8ClampedArray<ArrayBuffer>
  width: number
  settings: Dithering
  scale: number
  reuse: boolean
  forLab: boolean
}

export interface DitherResult {
  pixels: Uint8ClampedArray<ArrayBuffer>
  bins: Float64Array
}

let surface: OffscreenCanvasRenderingContext2D | undefined
let quantized: ImageData | undefined

self.onmessage = ({ data }: MessageEvent<DitherTask>) => {
  const { pixels, width, settings, scale, reuse } = data
  const image = new ImageData(pixels, width)
  // Intensity mixes with the same quantized image. Diffusion need only run again
  // when the input, grid, palette or method changes.
  if (!reuse || !quantized) {
    quantized = new ImageData(pixels.slice(), width)
    createDither({ ...settings, intensity: 100 }, scale)?.apply(quantized)
  }
  blendDither(pixels, quantized.data, settings.intensity)
  if (data.forLab) {
    // Lab consumes the raw pixels and counts its own final histogram.
    self.postMessage({ pixels, bins: new Float64Array(0) }, { transfer: [pixels.buffer] })
    return
  }
  let visible = image
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] === 255) continue
    // The preview canvas stores premultiplied colours.
    if (!surface || surface.canvas.width !== width || surface.canvas.height !== image.height) {
      surface = new OffscreenCanvas(width, image.height).getContext('2d', { willReadFrequently: true })!
    }
    surface.putImageData(image, 0, 0)
    visible = surface.getImageData(0, 0, width, image.height)
    if (surface.isContextLost?.()) throw new Error('Dithering preview canvas lost')
    break
  }
  const result: DitherResult = { pixels, bins: histogram(visible) }
  self.postMessage(result, { transfer: [pixels.buffer] })
}

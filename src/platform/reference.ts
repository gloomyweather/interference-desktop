import { analyze } from '../editor/analysis'
import { resize } from '../render/preview'
import { decodeImage } from './import'
import { isSupportedImage } from './format'

export async function readReference(file: File) {
  if (!await isSupportedImage(file)) throw new Error('Unsupported image')
  const image = await decodeImage(file)
  try {
    const { canvas, pixels } = resize(image, 768)
    canvas.width = 0
    const profile = analyze(pixels.data)
    if (!profile) throw new Error('Transparent image')
    return profile
  } finally {
    image.close()
  }
}

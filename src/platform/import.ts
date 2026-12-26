import { parse } from 'exifr'

export function decodeImage(file: File) {
  return createImageBitmap(file, { imageOrientation: 'from-image' })
}

function positive(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function label(value: unknown) {
  return typeof value === 'string' ? value.trim() : undefined
}

export async function readCamera(file: File) {
  try {
    const tags = await parse(file, {
      pick: ['Make', 'Model', 'FocalLength', 'FNumber', 'ExposureTime', 'ISO'],
      gps: false,
      ihdr: false,
    })
    if (!tags) return
    return {
      model: label(tags.Model) || label(tags.Make),
      focalLength: positive(tags.FocalLength),
      aperture: positive(tags.FNumber),
      seconds: positive(tags.ExposureTime),
      iso: positive(tags.ISO),
    }
  } catch {
    // Missing or damaged EXIF must not prevent opening a decodable image.
    return
  }
}

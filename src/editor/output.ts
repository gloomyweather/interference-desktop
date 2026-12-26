import type { Size } from './geometry.ts'

export type OutputOptions = Size & ({ format: 'PNG' } | { format: 'JPEG', quality: number })
export type Format = OutputOptions['format']

export function copyName(name: string, format: Format) {
  const suffix = format === 'JPEG' ? '-edited.jpg' : '-edited.png'
  const clean = name.replace(/\.[^.]+$/, '').trim().replace(/[\p{Cc}\p{Bidi_Control}<>:"/\\|?*\u2060\ufeff]/gu, '_')
  // Leave room for the extension even on filesystems counting UTF-8 bytes.
  const encoder = new TextEncoder()
  let remaining = 255 - suffix.length
  let stem = ''
  const parts = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter().segment(clean) : clean
  for (const part of parts) {
    const segment = typeof part === 'string' ? part : part.segment
    remaining -= encoder.encode(segment).length
    if (remaining < 0) break
    stem += segment
  }
  return (stem.replace(/[. ]+$/, '') || 'image') + suffix
}

export const maxSide = 16_384
export const maxPixels = 64_000_000

export function sizeError({ width, height }: Size, original: Size) {
  const invalid = (value: number) => !Number.isSafeInteger(value) || value < 1
  if (invalid(width) || invalid(height)) {
    return { message: 'Enter a positive whole number of pixels for each side.', width: invalid(width), height: invalid(height) }
  }
  if (width === original.width && height === original.height) return
  const tooMany = width * height > maxPixels
  if (width > maxSide || height > maxSide || tooMany) {
    return {
      message: 'Choose up to 16,384 px per side and 64 megapixels, or reset to the original size.',
      width: width > maxSide || tooMany, height: height > maxSide || tooMany,
    }
  }
}

export function linkedSide(side: keyof Size, value: string, original: Size) {
  const other = side === 'width' ? 'height' : 'width'
  const pixels = Number(value)
  if (Number.isSafeInteger(pixels) && pixels > 0) {
    return String(Math.max(1, Math.round(pixels * original[other] / original[side])))
  }
  return ''
}

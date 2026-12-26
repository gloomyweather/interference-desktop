const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const jpeg = [0xff, 0xd8, 0xff]

export async function imageFormat(file: Blob) {
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  if (png.every((byte, i) => header[i] === byte)) return 'PNG'
  if (jpeg.every((byte, i) => header[i] === byte)) return 'JPEG'
}

export class ImageTooLarge extends Error {
  constructor() {
    super('Image too large. Choose up to 100 MP, 32,767 px per side and 256 MiB.')
  }
}

function checkSize(width: number, height: number) {
  if (!width || !height) throw new Error('Invalid dimensions')
  if (width > 32_767 || height > 32_767 || width * height > 100_000_000) throw new ImageTooLarge()
}

// Skip length-delimited metadata. A JPEG can have several large APP segments
// before the frame header, including thumbnails with their own dimensions.
async function checkJpeg(file: File) {
  let start = 2
  let bytes = new DataView(new ArrayBuffer(0))
  for (let offset = start; offset < file.size;) {
    if (offset + 9 > start + bytes.byteLength) {
      start = offset
      bytes = new DataView(await file.slice(start, start + 65536).arrayBuffer())
    }
    const i = offset - start
    if (i + 9 > bytes.byteLength || bytes.getUint8(i) !== 0xff) break
    const marker = bytes.getUint8(i + 1)
    if (marker === 0xff) { offset++; continue }
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const length = bytes.getUint16(i + 2)
    if (length < 2 || offset + 2 + length > file.size) break
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) break
      checkSize(bytes.getUint16(i + 7), bytes.getUint16(i + 5))
      return
    }
    offset += 2 + length
  }
  throw new Error('Missing JPEG frame')
}

export async function isSupportedImage(file: File) {
  const format = await imageFormat(file)
  if (!format) return false
  if (file.size > 256 * 1024 * 1024) throw new ImageTooLarge()
  if (format === 'PNG') {
    const header = new DataView(await file.slice(0, 24).arrayBuffer())
    if (header.byteLength < 24 || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) throw new Error('Missing IHDR')
    checkSize(header.getUint32(16), header.getUint32(20))
  } else await checkJpeg(file)
  return true
}

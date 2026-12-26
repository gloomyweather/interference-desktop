import type { Page } from 'playwright'

export async function colorChart(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 4
    const context = canvas.getContext('2d')!
    const pixels = context.createImageData(256, 4)
    for (let x = 0; x < 256; x++) {
      pixels.data.set([x, x, x, 255], x * 4)
      pixels.data.set([x, 255 - x, 96, 255], (256 + x) * 4)
      pixels.data.set([140, 120, 100, x], (512 + x) * 4)
      pixels.data.set([20, x, 224, 128], (768 + x) * 4)
    }
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL().split(',')[1]!
  })
  return { name: 'chart.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
}

export async function gridImage(page: Page, width = 96, height = 64) {
  const data = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.fillStyle = '#888'
    context.fillRect(0, 0, width, height)
    context.fillStyle = '#222'
    for (let x = 8; x < width; x += 8) context.fillRect(x, 0, 1, height)
    for (let y = 8; y < height; y += 8) context.fillRect(0, y, width, 1)
    for (const [x, y, color] of [
      [0, 0, '#f00'], [width - 8, 0, '#0f0'], [0, height - 8, '#00f'], [width - 8, height - 8, '#ff0'],
    ] as const) {
      context.fillStyle = color
      context.fillRect(x, y, 8, 8)
    }
    return canvas.toDataURL().split(',')[1]!
  }, { width, height })
  return { name: 'grid.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
}

interface ImageOptions {
  width?: number
  height?: number
  model?: string
  exposureDenominator?: number
  marker?: boolean
}

export async function testImage(page: Page, name: string, options: ImageOptions = {}) {
  const { width = 64, height = 32, model = 'TestCam', exposureDenominator = 125 } = options
  const mimeType = name.endsWith('.jpg') ? 'image/jpeg' : 'image/png'
  const data = await page.evaluate(({ width, height, mimeType, marker }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width / 2, height)
    if (mimeType === 'image/jpeg') {
      context.fillStyle = '#000'
      context.fillRect(width / 2, 0, width / 2, height)
    } else {
      context.fillStyle = 'rgba(80, 80, 80, 0.5)'
      context.fillRect(width / 2, 0, width / 4, height)
      if (marker) {
        context.fillStyle = '#ff0000'
        context.fillRect(1, 0, 1, 1)
      }
    }
    return canvas.toDataURL(mimeType, 1).split(',')[1]!
  }, { width, height, mimeType, marker: options.marker })
  const buffer = Buffer.from(data, 'base64')
  if (mimeType === 'image/png') return { name, mimeType, buffer }

  // Little-endian TIFF. IFD0: model after the numeric values, orientation 6, Exif IFD at 58.
  const exif = Buffer.from([
    '457869660000', '49492a0008000000', '0300',
    '100102000000000088000000', // Model at 136
    '120103000100000006000000',
    '69870400010000003a000000',
    '00000000', '0000000000000000',
    '0400',
    '9a8205000100000070000000', // ExposureTime at 112
    '9d8205000100000078000000', // FNumber at 120
    '278803000100000090010000', // ISO 400
    '0a9205000100000080000000', // FocalLength at 128
    '00000000',
    '0100000000000000', '1c0000000a000000', '3200000001000000',
    Buffer.from(model + '\0', 'ascii').toString('hex'),
  ].join(''), 'hex')
  const tiff = 6
  exif.writeUInt32LE(model.length + 1, tiff + 14)
  exif.writeUInt32LE(exposureDenominator, tiff + 116)
  const app1 = Buffer.from([0xff, 0xe1, 0, 0])
  app1.writeUInt16BE(exif.length + 2, 2)
  return { name, mimeType, buffer: Buffer.concat([buffer.subarray(0, 2), app1, exif, buffer.subarray(2)]) }
}

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImageTooLarge, isSupportedImage } from './format.ts'

// These are only headers. Browser decoding is exercised separately with real images.
function png(width: number, height: number) {
  const header = Buffer.alloc(24)
  header.write('89504e470d0a1a0a0000000d49484452', 'hex')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return new File([header], 'sample.png')
}

test('Preflight recognizes progressive JPEGs and skips embedded thumbnails across header chunks', async () => {
  const start = Buffer.from([0xff, 0xd8])
  const metadata = Buffer.alloc(65534)
  metadata.write('ffe1fffc', 'hex')
  metadata.write('ffc0000b08ffffeeee01011100', 32, 'hex')
  const frame = Buffer.from('ffffc2000b080100020001011100', 'hex')
  assert.ok(await isSupportedImage(new File([start, metadata, metadata, frame], 'image.jpg')))
  await assert.rejects(isSupportedImage(new File([start, metadata], 'empty.jpg')), /Missing JPEG frame/)
  await assert.rejects(isSupportedImage(new File([start, frame.subarray(0, 5)], 'truncated.jpg')), /Missing JPEG frame/)
})

test('Input limits are inclusive and do not depend on the filename or MIME type', async () => {
  assert.ok(await isSupportedImage(png(10_000, 10_000)))
  assert.ok(await isSupportedImage(png(32_767, 1)))
  await assert.rejects(isSupportedImage(png(10_000, 10_001)), ImageTooLarge)
  await assert.rejects(isSupportedImage(png(32_768, 1)), ImageTooLarge)
  await assert.rejects(isSupportedImage(png(0, 1)), /Invalid dimensions/)
  const oversized = png(1, 1)
  Object.defineProperty(oversized, 'size', { value: 256 * 1024 * 1024 + 1 })
  await assert.rejects(isSupportedImage(oversized), ImageTooLarge)
  assert.equal(await isSupportedImage(new File(['GIF89a'], 'fake.png', { type: 'image/png' })), false)
})

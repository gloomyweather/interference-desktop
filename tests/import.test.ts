import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, decodedPoints, download, workspace } from './browser.ts'
import { readFile } from 'node:fs/promises'
import { testImage } from './images.ts'

async function choose(page: Page, name = 'Open') {
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name, exact: true }).click()
  return picker
}

async function pixel(page: Page, x: number, y: number) {
  return page.locator('canvas').evaluate((canvas, { x, y }) =>
    [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, 1, 1).data], { x, y })
}

test('Open Image rotates JPEG and Open replaces it with a transparent PNG', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const edits = page.getByRole('group', { name: 'Edits' })
  // Compare both layouts with Inter loaded, even on a busy parallel test run.
  await page.evaluate(async () => { await document.fonts.ready })
  const initial = await edits.boundingBox()
  const jpeg = await testImage(page, 'portrait.jpg')
  await (await choose(page, 'Open Image')).setFiles(jpeg)
  await page.getByRole('banner').getByText('32 × 64').waitFor()
  assert.ok(await page.getByText('TestCam').isVisible())
  assert.ok(await page.getByText('50 mm · f/2.8 · 1/125 s · ISO 400').isVisible())
  // Quality 1, solid black/white blocks sampled well away from the aligned edge.
  // Chromium reproduces both endpoints exactly without a JPEG tolerance.
  assert.deepEqual(await pixel(page, 16, 8), [255, 255, 255, 255])
  assert.deepEqual(await pixel(page, 16, 56), [0, 0, 0, 255])
  assert.deepEqual(await page.locator('canvas').boundingBox(), { x: 266, y: 72, width: 252, height: 504 })
  const graph = page.locator('.histogram path')
  const original = await graph.getAttribute('d')
  assert.match(original!, /M0,44 L0.5,0.5 /)

  const png = await testImage(page, 'very-long-name-'.repeat(10) + 'A    B.png')
  await (await choose(page)).setFiles(png)
  await page.getByRole('banner').getByText('64 × 32').waitFor()
  assert.equal(await page.locator('.camera').count(), 0)
  assert.deepEqual(await pixel(page, 40, 16), [80, 80, 80, 128])
  assert.deepEqual(await pixel(page, 56, 16), [0, 0, 0, 0])
  const histogram = await graph.getAttribute('d')
  assert.match(histogram!, /M0,44 L0.5,44 /)
  assert.match(histogram!, / 80.5,33\.\d+ /)
  assert.match(histogram!, / 255.5,0.5 /)
  assert.deepEqual(await edits.boundingBox(), initial)
  const name = page.locator('.filename')
  assert.ok(await name.locator('bdi').first().evaluate(el => el.scrollWidth > el.clientWidth))
  const tooltip = page.locator('bdi[aria-hidden=true]')
  await name.hover()
  assert.ok(await tooltip.isVisible())
  await page.mouse.move(0, 0)
  await page.keyboard.press('Tab')
  assert.ok(await tooltip.isVisible())
  assert.equal(await tooltip.innerText(), png.name)

  await page.setViewportSize({ width: 640, height: 300 })
  const bounds = await page.locator('canvas').boundingBox()
  assert.deepEqual(bounds, { x: 72, y: 90, width: 256, height: 128 })
  const resolution = await page.locator('.resolution').boundingBox()
  assert.ok(resolution && resolution.x + resolution.width < (await edits.boundingBox())!.x)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 640)

  await (await choose(page)).setFiles({ ...png, buffer: Buffer.alloc(0) })
  const alert = page.getByRole('alert')
  await alert.waitFor()
  await name.focus()
  const message = await alert.boundingBox()
  const fullName = await tooltip.boundingBox()
  assert.ok(message && fullName && message.y + message.height <= fullName.y)
  await page.getByRole('button', { name: 'Dismiss error' }).click()
  assert.equal(await alert.count(), 0)
})

test('Long EXIF fields stay inside the inspector and fractional shutter speed stays readable', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const model = 'TestCam\n'.repeat(55).trim()
  const jpeg = await testImage(page, 'metadata.jpg', { model, exposureDenominator: 49 })
  await (await choose(page)).setFiles(jpeg)
  await page.getByText(model).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1024)
  assert.equal(await page.locator('.histogram').evaluate(el => el.clientWidth), 255)
  assert.equal((await page.locator('.camera [title]').boundingBox())!.height, 14)
  await page.setViewportSize({ width: 460, height: 300 })
  const image = (await page.locator('canvas').boundingBox())!
  const hud = (await page.getByRole('group', { name: 'Image navigation' }).boundingBox())!
  assert.ok(image.height > 0 && image.y + image.height <= hud.y)
  assert.ok(await page.getByText('50 mm · f/2.8 · 1/49 s · ISO 400').isVisible())
})

test('A PNG with a Display P3 profile is converted to the sRGB preview and both copies', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const { png, srgb } = await page.evaluate(() => {
    const source = document.createElement('canvas')
    source.width = source.height = 16
    const context = source.getContext('2d', { colorSpace: 'display-p3' })!
    context.fillStyle = 'color(display-p3 0.8 0.4 0.2)'
    context.fillRect(0, 0, 16, 16)
    return {
      png: source.toDataURL().split(',')[1]!,
      srgb: [...context.getImageData(0, 0, 1, 1, { colorSpace: 'srgb' }).data],
    }
  })
  const buffer = Buffer.from(png, 'base64')
  assert.ok(buffer.includes('iCCP'))
  await (await choose(page)).setFiles({ name: 'profile.png', mimeType: 'image/png', buffer })
  const actual = await pixel(page, 8, 8)
  // Allow one rounding step per channel in the embedded ICC profile conversion.
  assert.ok(actual.every((channel, i) => Math.abs(channel - srgb[i]!) <= 1), actual.join(', '))
  const pngCopy = await decodedPoints(page, await download(page), [[8, 8]])
  assert.deepEqual(pngCopy.pixels[0], actual)
  await button(page, 'Export').click()
  await button(page, 'JPEG').click()
  await page.getByRole('slider', { name: 'Quality' }).press('End')
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Save as Copy').click()])
  const jpeg = await decodedPoints(page, { buffer: await readFile(await file.path()) }, [[8, 8]])
  // The field is uniform. Allow two levels for the RGB to YCbCr round trip.
  assert.ok(jpeg.pixels[0]!.every((channel, i) => Math.abs(channel - actual[i]!) <= 2), jpeg.pixels[0]!.join(', '))
})

test('Cancel and invalid replacements keep the current preview until recovery', async t => {
  const page = await workspace(t, '/', 1440, 900)
  const image = await testImage(page, 'original.png', { width: 3200, height: 1600 })
  const alert = page.getByRole('alert')
  const corrupt = { ...image, buffer: image.buffer.subarray(0, 16) }
  await (await choose(page, 'Open Image')).setFiles(corrupt)
  await alert.filter({ hasText: 'Could not open' }).waitFor()
  assert.ok(await page.getByText('No image').isVisible())
  assert.ok(await page.getByRole('button', { name: 'Open Image' }).isEnabled())
  await page.keyboard.press('Escape')
  assert.ok(await page.getByRole('button', { name: 'Open Image' }).evaluate(el => el.matches(':focus')))
  await (await choose(page)).setFiles(image)
  await page.getByRole('banner').getByText('3200 × 1600').waitFor()
  const canvas = await page.locator('canvas').elementHandle()
  assert.equal(await canvas!.getAttribute('width'), '2560')
  await (await choose(page)).element().dispatchEvent('cancel')
  assert.equal(await alert.count(), 0)
  assert.ok(await canvas!.evaluate(el => el.isConnected))

  await (await choose(page)).setFiles({ ...image, buffer: Buffer.from('GIF89a') })
  await alert.filter({ hasText: 'Unsupported file' }).waitFor()
  await page.locator('canvas').click()
  await page.keyboard.press('Escape')
  assert.equal(await alert.count(), 0)
  assert.ok(await page.getByRole('button', { name: 'Open', exact: true }).evaluate(el => el.matches(':focus')))
  await (await choose(page)).setFiles(corrupt)
  await alert.filter({ hasText: 'Could not open' }).waitFor()
  assert.ok(await canvas!.evaluate(el => el.isConnected))
  assert.ok(await page.getByRole('banner').getByText('3200 × 1600').isVisible())
  await page.getByRole('button', { name: 'Dismiss error' }).click()
  assert.equal(await alert.count(), 0)
  await (await choose(page)).setFiles({ ...image, buffer: Buffer.alloc(0) })
  await alert.waitFor()
  await (await choose(page)).setFiles(image)
  await alert.waitFor({ state: 'detached' })
  assert.equal(await canvas!.evaluate(el => el.isConnected), false)
  assert.deepEqual(await pixel(page, 12, 12), [255, 255, 255, 255])
})

test('A slow first decode cannot replace the latest image or its histogram', async t => {
  const page = await workspace(t, '/', 1440, 900)
  const first = await testImage(page, 'slow.jpg')
  const second = await testImage(page, 'fast.png')
  // Hold a real decoded bitmap until the second file is already on screen.
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window)
    window.createImageBitmap = async (file, options) => {
      const bitmap = await decode(file, options as ImageBitmapOptions)
      if (file instanceof File && file.name === 'slow.jpg') {
        Object.assign(window, { held: bitmap })
        await new Promise(resolve => window.addEventListener('release', resolve, { once: true }))
      }
      return bitmap
    }
  })
  await (await choose(page)).setFiles(first)
  await page.waitForFunction(() => 'held' in window)
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[role=status]')!).opacity === '1')
  await (await choose(page, 'Open Image')).setFiles(second)
  await page.getByRole('banner').getByText('64 × 32').waitFor()
  const graph = page.locator('.histogram path')
  const latest = await graph.getAttribute('d')
  await page.evaluate(() => window.dispatchEvent(new Event('release')))
  await page.waitForFunction(() => Reflect.get(window, 'held').width === 0)
  assert.equal(await graph.getAttribute('d'), latest)
  assert.equal(await page.locator('.camera, [role=status], [role=alert]').count(), 0)
  assert.ok(await page.getByRole('img', { name: 'fast.png' }).isVisible())
})

test('Oversized PNG and JPEG headers are rejected before decoding, preserving the open image and history', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]').first()
  await input.setInputFiles(await testImage(page, 'active.png'))
  const exposure = page.getByRole('slider', { name: 'Exposure' })
  await exposure.press('PageDown')
  await page.locator('main[aria-busy=false]').waitFor()
  const before = await pixel(page, 4, 4)
  const png = await testImage(page, 'very-wide.png')
  png.buffer.writeUInt32BE(50000, 16)
  const jpeg = await testImage(page, 'many-pixels.jpg')
  const baseline = jpeg.buffer.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(baseline > 0)
  jpeg.buffer.writeUInt16BE(16000, baseline + 5)
  jpeg.buffer.writeUInt16BE(16000, baseline + 7)
  const calls = await page.evaluateHandle(() => {
    let count = 0
    window.createImageBitmap = async () => { count++; throw new Error('Rejected by test guard') }
    return () => count
  })
  for (const image of [png, jpeg]) {
    await input.setInputFiles(image)
    const alert = page.getByRole('alert')
    await alert.waitFor()
    assert.equal(await calls.evaluate(getCount => getCount()), 0)
    assert.match(await alert.innerText(), /too large/i)
    await page.keyboard.press('Escape')
    await page.getByRole('img', { name: 'active.png' }).waitFor()
    assert.deepEqual(await pixel(page, 4, 4), before)
    assert.ok(await page.getByRole('button', { name: 'Undo' }).isEnabled())
  }
  await page.getByRole('tab', { name: 'Presets' }).click()
  await page.getByLabel('Reference image').setInputFiles(jpeg)
  await page.getByRole('alert').waitFor()
  assert.equal(await calls.evaluate(getCount => getCount()), 0)
})

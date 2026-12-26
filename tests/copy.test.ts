import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, openImage, decodedPoints, previewPixels, sliderByName, workspace } from './browser.ts'
import { gridImage, testImage } from './images.ts'

async function saveCopy(page: Page) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Save as Copy').click()])
  return { name: file.suggestedFilename(), buffer: await readFile(await file.path()) }
}

function dimension(page: Page, name: 'Width' | 'Height') {
  return page.getByRole('spinbutton', { name })
}

test('Copy scales the rendered crop, keeps alpha and leaves the view, document, Undo and Redo untouched', async t => {
  const page = await openImage(t, 192, 96)
  await sliderByName(page, 'Exposure').press('PageDown')
  await button(page, 'Crop & Transform').click()
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, '1:1').click()
  await button(page, 'Resize crop bottom').press('ArrowUp')
  await button(page, 'Undo').click()
  const edited = await previewPixels(page)
  await button(page, 'Export').click()
  assert.equal(await dimension(page, 'Width').inputValue(), '96')
  assert.equal(await dimension(page, 'Height').inputValue(), '96')
  assert.equal(await button(page, 'PNG').getAttribute('aria-pressed'), 'true')
  assert.ok(await sliderByName(page, 'Quality').isHidden())
  await dimension(page, 'Width').fill('48')
  assert.equal(await dimension(page, 'Height').inputValue(), '48')
  const copy = await saveCopy(page)
  assert.equal(copy.name, 'scale-edited.png')
  assert.equal(copy.buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.deepEqual(await decodedPoints(page, copy, [[12, 12], [24, 36]]), {
    width: 48, height: 48, pixels: [[188, 188, 188, 255], [56, 56, 56, 128]],
  })
  assert.deepEqual(await previewPixels(page), edited)
  assert.ok(await button(page, 'Undo').isEnabled())
  assert.ok(await button(page, 'Redo').isEnabled())
  await button(page, 'Redo').click()
  assert.ok(await button(page, 'Redo').isDisabled())
})

test('JPEG composites transparency over white, reflects quality and reopens with the chosen dimensions', async t => {
  const page = await openImage(t, 512, 128)
  const input = page.locator('input[type=file]')
  await sliderByName(page, 'Exposure').press('PageDown')
  await button(page, 'Export').click()
  await button(page, 'JPEG').click()
  const quality = sliderByName(page, 'Quality')
  assert.equal(await quality.getAttribute('aria-valuenow'), '92')
  await quality.press('End')
  await page.getByText(/white background/i).waitFor()
  await dimension(page, 'Height').fill('64')
  assert.equal(await dimension(page, 'Width').inputValue(), '256')
  const jpeg = await saveCopy(page)
  assert.equal(jpeg.name, 'scale-edited.jpg')
  assert.equal(jpeg.buffer.subarray(0, 3).toString('hex'), 'ffd8ff')
  assert.equal(jpeg.buffer.subarray(-2).toString('hex'), 'ffd9')
  await input.setInputFiles({ ...jpeg, mimeType: 'image/jpeg' })
  await page.getByRole('img', { name: jpeg.name }).waitFor()
  await page.getByRole('banner').getByText('256 × 64').waitFor()
  const rgba = await previewPixels(page)
  // Flat grey blocks away from JPEG edges permit two levels for DCT rounding.
  for (const [x, target] of [[48, 188], [160, 155], [224, 255]] as const) {
    const i = (32 * 256 + x) * 4
    for (const channel of rgba.slice(i, i + 3)) assert.ok(Math.abs(channel - target) <= 2, String(channel))
    assert.equal(rgba[i + 3], 255)
  }

  await input.setInputFiles(await gridImage(page, 512, 256))
  await page.getByRole('img', { name: 'grid.png' }).waitFor()
  async function gridCopy(key: string) {
    await button(page, 'Export').click()
    await button(page, 'JPEG').click()
    await quality.press(key)
    return saveCopy(page)
  }
  const low = await gridCopy('Home')
  const high = await gridCopy('End')
  assert.ok(low.buffer.length < high.buffer.length)
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('Resizing handles invalid input, aspect lock, independent dimensions, reset and cancelling', async t => {
  const page = await openImage(t, 120, 80)
  await button(page, 'Export').click()
  const width = dimension(page, 'Width')
  const height = dimension(page, 'Height')
  const copy = button(page, 'Save as Copy')
  for (const invalid of ['', '0', '-1', '3.2', '16385', '15000']) {
    await width.fill(invalid)
    assert.ok(await copy.isDisabled(), invalid)
    await page.getByRole('alert').waitFor()
  }
  await width.fill('32')
  assert.equal(await height.inputValue(), '21')
  await button(page, 'Lock aspect ratio').click()
  await height.fill('60')
  assert.equal(await width.inputValue(), '32')
  await width.fill('')
  assert.equal(await width.getAttribute('aria-invalid'), 'true')
  assert.equal(await height.getAttribute('aria-invalid'), 'false')
  await button(page, 'Lock aspect ratio').click()
  assert.equal(await height.inputValue(), '60')
  assert.equal(await width.inputValue(), '90')
  await button(page, 'Lock aspect ratio').click()
  await button(page, 'Reset dimensions').click()
  assert.equal(await width.inputValue(), '120')
  assert.equal(await height.inputValue(), '80')
  await height.fill('162')
  assert.deepEqual(await decodedPoints(page, await saveCopy(page), []), { width: 120, height: 162, pixels: [] })
  await button(page, 'Export').click()
  await button(page, 'JPEG').click()
  await sliderByName(page, 'Quality').press('Home')
  await button(page, 'PNG').click()
  assert.ok(await sliderByName(page, 'Quality').isHidden())
  await width.fill('13')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
  assert.equal(await width.inputValue(), '120')
  assert.ok(await page.getByText('scale-edited.png').isVisible())
})

test('In a short window an invalid dimension and its error are visible together without stealing keyboard focus', async t => {
  const page = await openImage(t, 120, 80)
  await page.setViewportSize({ width: 460, height: 300 })
  await button(page, 'Export').click()
  await button(page, 'JPEG').click()
  await button(page, 'Save').focus()
  const width = dimension(page, 'Width')
  await width.fill('15000')
  const error = page.getByRole('dialog').getByRole('alert')
  await error.waitFor()
  assert.ok(await width.evaluate(el => el.matches(':focus')))
  assert.ok(await error.evaluate(message => {
    const container = message.closest('.output-body')!
    const body = container.getBoundingClientRect()
    const field = container.querySelector('input')!.getBoundingClientRect()
    return field.top >= body.top && message.getBoundingClientRect().bottom <= body.bottom + 1
  }))
  assert.equal(await width.getAttribute('aria-describedby'), await error.getAttribute('id'))
  await width.fill('90')
  await error.waitFor({ state: 'hidden' })
  assert.equal(await width.getAttribute('aria-describedby'), null)
  assert.ok(await button(page, 'Save as Copy').isEnabled())
})

test('Oriented JPEG uses baked pixels, omits source EXIF and never accepts a silent PNG fallback', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]')
  await input.setInputFiles(await testImage(page, 'test.v1.jpg', { width: 160, height: 96, model: 'SyntheticCam' }))
  await page.getByText('SyntheticCam').waitFor()
  await button(page, 'Export').click()
  await button(page, 'JPEG').click()
  const jpeg = await saveCopy(page)
  assert.equal(jpeg.name, 'test.v1-edited.jpg')
  assert.equal(jpeg.buffer.includes('SyntheticCam'), false)
  assert.equal(jpeg.buffer.includes('Exif\0\0'), false)
  await input.setInputFiles({ ...jpeg, mimeType: 'image/jpeg' })
  await page.getByRole('img', { name: jpeg.name }).waitFor()
  await page.getByRole('banner').getByText('96 × 160').waitFor()
  const rgba = await previewPixels(page)
  assert.ok(rgba[0]! > 250 && rgba.at(-4)! < 5)
  const downloads: string[] = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback) { encode.call(this, callback, 'image/png') }
  })
  await button(page, 'Export').click()
  await button(page, 'JPEG').click()
  await button(page, 'Save as Copy').click()
  await page.getByRole('alert').filter({ hasText: 'Could not export JPEG' }).waitFor()
  assert.deepEqual(downloads, [])
})

async function openStripes(page: Page, stripe: number) {
  const data = await page.evaluate(stripe => {
    const canvas = document.createElement('canvas')
    canvas.width = 5120
    canvas.height = 96
    const context = canvas.getContext('2d')!
    context.fillStyle = '#000'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#fff'
    for (let x = 0; x < canvas.width; x += 2 * stripe) context.fillRect(x, 0, stripe, canvas.height)
    return canvas.toDataURL().split(',')[1]!
  }, stripe)
  await page.locator('input[type=file]').setInputFiles({
    name: 'stripes.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64'),
  })
  await page.locator('canvas').waitFor()
}

test('A crop between reduced pixel boundaries is sampled from the original in preview and copy', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openStripes(page, 2)
  await button(page, 'Crop & Transform').click()
  await button(page, 'Resize crop left').press('ArrowRight')
  await button(page, 'Resize crop right').press('ArrowLeft')
  await button(page, 'Adjust').click()
  await page.locator('main[aria-busy=false]').waitFor()
  const pixel = await page.locator('canvas').evaluate(canvas =>
    [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(100, 10, 1, 1).data])
  await button(page, 'Export').click()
  assert.equal(await dimension(page, 'Width').inputValue(), '5118')
  await dimension(page, 'Width').fill('2559')
  const result = await decodedPoints(page, await saveCopy(page), [[100, 10]])
  assert.ok(Math.abs(result.pixels[0]![0]! - 128) <= 1)
  assert.deepEqual(pixel, result.pixels[0])
})

test('The settled reduced preview and histogram apply tone before downsampling, just like Save as Copy', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openStripes(page, 1)
  await sliderByName(page, 'Exposure').press('PageUp')
  await sliderByName(page, 'Exposure').press('PageUp')
  await page.locator('main[aria-busy=false]').waitFor()
  const pixel = await page.locator('canvas').evaluate(canvas =>
    [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(400, 18, 1, 1).data])
  const histogram = await page.locator('.histogram path').getAttribute('d')
  await button(page, 'Export').click()
  await dimension(page, 'Width').fill('2560')
  const result = await decodedPoints(page, await saveCopy(page), [[400, 18]])
  assert.equal(result.height, 48)
  assert.ok(Math.abs(result.pixels[0]![0]! - 128) <= 1)
  assert.deepEqual(pixel, result.pixels[0])
  assert.ok(histogram!.includes(` ${pixel[0]}.5,0.5 `))
})

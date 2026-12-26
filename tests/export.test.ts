import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, sliderByName, download, frame, openImage, pauseNextWorker, pngPoints, previewPixels, workspace } from './browser.ts'
import { testImage } from './images.ts'

test('100% exports original PNG detail, exposure and alpha beyond the preview limit', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const input = page.locator('input[type=file]')
  await input.setInputFiles(await testImage(page, 'scale.v1.png', { width: 3200, height: 1600, marker: true }))
  const slider = sliderByName(page, 'Exposure')
  await slider.press('PageDown')
  await slider.press('PageDown')
  await button(page, 'Reset zoom to 100%').click()
  assert.equal(await page.locator('canvas').evaluate(canvas => (canvas as HTMLCanvasElement).width), 2560)
  assert.ok(await button(page, 'Export').isEnabled())
  const file = await download(page)
  assert.equal(file.name, 'scale.v1-edited.png')
  const result = await pngPoints(page, file, [
    [0, 0], [1, 0], [2, 0], [2000, 255], [0, 256], [2000, 1599], [3199, 1599],
  ])
  assert.deepEqual(result, {
    width: 3200, height: 1600,
    pixels: [[137, 137, 137, 255], [137, 0, 0, 255], [137, 137, 137, 255],
      [40, 40, 40, 128], [137, 137, 137, 255], [40, 40, 40, 128], [0, 0, 0, 0]],
  })
})

test('Export dialog contains focus, ignores edit shortcuts and restores focus on cancel', async t => {
  const page = await workspace(t, '/', 460, 300)
  const downloads: string[] = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await page.locator('input').setInputFiles(await testImage(page, 'long'.repeat(50) + '.png'))
  await sliderByName(page, 'Exposure').press('PageDown')
  const trigger = button(page, 'Export')
  await trigger.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Export image' })
  await dialog.waitFor()
  assert.equal((await dialog.boundingBox())!.width, 340)
  assert.ok(await dialog.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight))
  const name = dialog.locator('bdi')
  assert.equal(await name.getAttribute('title'), 'long'.repeat(50) + '-edited.png')
  assert.ok(await name.evaluate(el => el.scrollWidth > el.clientWidth))
  await name.focus()
  assert.ok(await name.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight > el.clientHeight))
  assert.ok(await dialog.getByText('64 × 32 px').isVisible())
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
  }
  await dialog.getByRole('heading').click()
  await page.keyboard.press('Shift+Tab')
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => el.matches(':focus')))
  assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '-1')
  await trigger.click()
  await button(page, 'Cancel').click()
  assert.ok(await trigger.evaluate(el => el.matches(':focus')))
  assert.equal(await page.getByRole('status').count(), 0)
  assert.deepEqual(downloads, [])
})

test('A physical click on disabled Export cannot interrupt a keyboard edit', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await page.locator('input').setInputFiles(await testImage(page, 'hold.png'))
  await sliderByName(page, 'Exposure').focus()
  await page.keyboard.down('PageDown')
  const trigger = button(page, 'Export')
  assert.ok(await trigger.isDisabled())
  const box = (await trigger.boundingBox())!
  await page.mouse.click(box.x + 10, box.y + 10)
  await page.keyboard.up('PageDown')
  assert.ok(await page.getByRole('dialog').isHidden())
  assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '-1')
})

test('A preview failure closes Export and blocks it until preview recovery', async t => {
  const page = await openImage(t, 1600, 800)
  const worker = await pauseNextWorker(page)
  const slider = sliderByName(page, 'Exposure')
  await slider.press('PageDown')
  await worker.waitForPost()
  const trigger = button(page, 'Export')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Export image' })
  await dialog.waitFor()

  await worker.fail()
  await frame(page, 255)
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => el.matches(':focus')))
  const alert = page.getByRole('alert').filter({ hasText: 'Showing the original' })
  assert.ok(await alert.isVisible())
  assert.ok(await trigger.isDisabled())

  const retry = await pauseNextWorker(page)
  await button(page, 'Retry preview').click()
  await retry.waitForPost()
  assert.ok(await trigger.isDisabled())
  await retry.resume()
  await frame(page, 188)
  assert.ok(await trigger.isEnabled())
  assert.ok(await alert.isHidden())

  const next = await pauseNextWorker(page)
  await slider.press('PageDown')
  await next.waitForPost()
  await holdEncoding(page)
  await next.fail()
  await alert.waitFor()
  assert.ok(await page.getByRole('status').isVisible())
  const done = page.waitForEvent('download')
  await page.evaluate(() => window.dispatchEvent(new Event('release')))
  const file = await done
  assert.deepEqual(await pngPoints(page, { buffer: await readFile(await file.path()) }, [[0, 0]]), {
    width: 1600, height: 800, pixels: [[137, 137, 137, 255]],
  })
})

async function holdEncoding(page: Page) {
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = encode
      encode.call(this, blob => {
        window.addEventListener('release', () => callback(blob), { once: true })
        Object.assign(window, { encoded: true })
      })
    }
  })
  await button(page, 'Export').click()
  await button(page, 'Save as Copy').click()
  await page.waitForFunction(() => 'encoded' in window)
}

async function holdDecoding(page: Page) {
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window)
    const ready = new Promise(resolve => window.addEventListener('release', resolve, { once: true }))
    window.createImageBitmap = async (file, options) => {
      window.createImageBitmap = decode
      const bitmap = await decode(file, options as ImageBitmapOptions)
      await ready
      return bitmap
    }
  })
}

test('Opening another image leaves an active export attached to its original file', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input')
  await input.setInputFiles(await testImage(page, 'first.jpg'))
  await sliderByName(page, 'Exposure').press('PageDown')
  await holdEncoding(page)
  await input.setInputFiles(await testImage(page, 'second.png'))
  await page.getByRole('img', { name: 'second.png' }).waitFor()
  assert.ok(await page.getByRole('status').isVisible())
  const done = page.waitForEvent('download')
  await page.evaluate(() => window.dispatchEvent(new Event('release')))
  const first = await done
  assert.equal(first.suggestedFilename(), 'first-edited.png')
  assert.equal((await download(page)).name, 'second-edited.png')
  await input.setInputFiles({ name: first.suggestedFilename(), mimeType: 'image/png', buffer: await readFile(await first.path()) })
  await page.getByRole('banner').getByText('32 × 64').waitFor()
  await frame(page, 188)
})

test('A pending PNG keeps its committed brush mask after another stroke and a new image', async t => {
  const page = await openImage(t, 96, 64)
  await button(page, 'Retouch & Local').click()
  await sliderByName(page, 'Exposure').press('PageDown')
  const canvas = page.locator('.photo canvas')
  const paint = async (x: number, y: number) => {
    const box = (await canvas.boundingBox())!
    await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
    return await previewPixels(page)
  }
  const initial = await paint(0.25, 0.3)
  const first = await download(page)
  await holdDecoding(page)
  const pending = download(page)
  await page.getByRole('status').filter({ hasText: 'Exporting PNG' }).waitFor()
  assert.notDeepEqual(await paint(0.25, 0.75), initial)
  const replacement = await testImage(page, 'replacement.png')
  await page.locator('input').setInputFiles(replacement)
  await page.getByRole('img', { name: replacement.name }).waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('release')))
  const completed = await pending
  assert.equal(completed.name, first.name)
  assert.deepEqual(completed.buffer, first.buffer)
  const { pixels } = await pngPoints(page, completed, [[24, 19], [24, 48]])
  assert.ok(pixels[0]![0]! < 200)
  assert.deepEqual(pixels[1], [255, 255, 255, 255])
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('An export error survives a cancelled retry, late results are discarded and the next retry works', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await page.locator('input').setInputFiles(await testImage(page, 'alpha.png'))
  await sliderByName(page, 'Exposure').press('PageDown')
  const downloads: string[] = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (fail) {
      HTMLCanvasElement.prototype.toBlob = encode
      fail(null)
    }
  })
  await button(page, 'Export').click()
  await button(page, 'Save as Copy').click()
  const alert = page.getByRole('alert')
  await alert.waitFor()
  assert.match(await alert.innerText(), /Could not export PNG/)
  await holdEncoding(page)
  assert.ok(await button(page, 'Export').isDisabled())
  await button(page, 'Cancel export').click()
  await page.evaluate(() => window.dispatchEvent(new Event('release')))
  assert.ok(await button(page, 'Export').evaluate(el => el.matches(':focus')))
  assert.equal(await page.getByRole('status').count(), 0)
  await button(page, 'Undo').click()
  await button(page, 'Redo').click()
  assert.ok(await alert.isVisible())
  await page.keyboard.press('Escape')
  assert.ok(await alert.isHidden())
  assert.ok(await button(page, 'Export').evaluate(el => el.matches(':focus')))
  assert.deepEqual(downloads, [])
  assert.equal((await download(page)).name, 'alpha-edited.png')
  assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '-1')
})

for (const name of ['portrait.jpg', 'alpha.png']) {
  test(`${name} export captures committed edits before later changes and reopens pixel for pixel`, async t => {
    const page = await workspace(t, '/', 1024, 640)
    const picker = page.locator('input')
    await picker.setInputFiles(await testImage(page, name))
    const slider = sliderByName(page, 'Exposure')
    await slider.press('PageDown')
    await frame(page, 188)
    await button(page, 'Before / After').focus()
    await page.keyboard.down('Space')
    await frame(page, 255)
    await page.keyboard.up('Space')
    await frame(page, 188)
    await button(page, 'Undo').click()
    await frame(page, 255)
    await button(page, 'Redo').click()
    await frame(page, 188)
    const edited = await previewPixels(page)
    const portrait = name.endsWith('.jpg')
    assert.deepEqual(edited.slice(-4), [0, 0, 0, portrait ? 255 : 0])
    const fitted = await download(page)
    await button(page, 'Zoom in').click()
    await page.getByRole('img', { name, exact: true }).press('ArrowDown')
    await holdDecoding(page)
    const pending = download(page)
    await page.getByRole('status').waitFor()
    await slider.press('PageDown')
    await frame(page, 137)
    await sliderByName(page, 'Brightness').press('End')
    await page.getByRole('switch', { name: 'Black & White' }).click()
    await page.keyboard.press('c')
    await button(page, 'Rotate 90° clockwise').click()
    await button(page, '1:1').click()
    await page.keyboard.press('a')
    await page.evaluate(() => window.dispatchEvent(new Event('release')))
    const zoomed = await pending
    assert.deepEqual(zoomed.buffer, fitted.buffer)
    assert.equal(await slider.getAttribute('aria-valuenow'), '-2')
    await picker.setInputFiles(zoomed)
    await page.getByRole('img', { name: zoomed.name, exact: true }).waitFor()
    await page.getByText(portrait ? '32 × 64' : '64 × 32', { exact: true }).waitFor()
    assert.deepEqual(await previewPixels(page), edited)
    assert.ok(await button(page, 'Undo').isDisabled())
  })
}

test('Cancelling a large copy stops its render worker and a new export uses a fresh snapshot', async t => {
  const page = await openImage(t, 3200, 1600)
  const downloads: string[] = []
  page.on('download', file => downloads.push(file.suggestedFilename()))
  const render = await pauseNextWorker(page)
  await button(page, 'Export').click()
  await button(page, 'Save as Copy').click()
  await render.waitForPost()
  await page.getByRole('status').filter({ hasText: 'Exporting PNG' }).waitFor()
  await button(page, 'Cancel export').click()
  assert.equal(await render.waitForOutcome(), 'stopped')
  await render.resume()
  assert.deepEqual(downloads, [])
  assert.ok(await button(page, 'Export').isEnabled())

  await sliderByName(page, 'Exposure').press('PageDown')
  await page.locator('main[aria-busy=false]').waitFor()
  const file = await download(page)
  assert.deepEqual(downloads, [file.name])
  assert.deepEqual(await pngPoints(page, file, [[5, 5]]), {
    width: 3200, height: 1600, pixels: [[188, 188, 188, 255]],
  })
})

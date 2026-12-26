import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, download, pauseNextWorker, pngPoints, sliderByName, workspace } from './browser.ts'

async function gradient(page: Page, width: number, height: number) {
  const png = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    const pixels = context.createImageData(width, height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        pixels.data[i] = Math.floor(255 * x / (width - 1))
        pixels.data[i + 1] = Math.floor(255 * y / (height - 1))
        pixels.data[i + 2] = 128
        pixels.data[i + 3] = x < width - 12 ? 255 : x < width - 4 ? 128 : 0
      }
    }
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  }, { width, height })
  await page.locator('input[type=file]').setInputFiles({
    name: 'dither-gradient.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
}

async function snapshot(page: Page) {
  await page.locator('main[aria-busy=false]').waitFor()
  return page.locator('canvas').evaluate(el => (el as HTMLCanvasElement).toDataURL())
}

function choose(page: Page, group: string, name: string) {
  return page.getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true })
}

test('Seven Dithering presets render distinct images and select the intended methods and palettes', async t => {
  const page = await workspace(t, '/interference/', 460, 300)
  await gradient(page, 96, 64)
  const original = await snapshot(page)
  const enable = page.getByRole('switch', { name: 'Enable Dithering' })
  assert.equal(await enable.isChecked(), false)
  await enable.press('Space')
  const seen = new Set([original])
  const presets = [
    ['Ordered (Bayer)', 'Bayer', '4 Grays'],
    ['Floyd–Steinberg', 'Floyd–Steinberg', '4 Grays'],
    ['Atkinson', 'Atkinson', '4 Grays'],
    ['Blue Noise', 'Blue Noise', '4 Grays'],
    ['Monochrome', 'Bayer', 'Black & White'],
    ['Game Boy', 'Bayer', 'Game Boy'],
    ['Retro 16-Color', 'Floyd–Steinberg', 'Retro 16-Color'],
  ] as const
  for (const [preset, method, palette] of presets) {
    await choose(page, 'Preset', preset).click()
    assert.equal(await choose(page, 'Preset', preset).getAttribute('aria-pressed'), 'true')
    assert.equal(await choose(page, 'Method', method).getAttribute('aria-pressed'), 'true')
    assert.equal(await choose(page, 'Palette', palette).getAttribute('aria-pressed'), 'true')
    const image = await snapshot(page)
    assert.ok(!seen.has(image), preset)
    seen.add(image)
    const file = await download(page)
    // At matching resolution both paths produce the same encoded pixels.
    assert.equal(file.buffer.toString('base64'), image.split(',')[1], preset)
  }
  const retro = await snapshot(page)
  await choose(page, 'Method', 'Blue Noise').press('Enter')
  const otherMethod = await snapshot(page)
  assert.notEqual(otherMethod, retro)
  await choose(page, 'Palette', 'Game Boy').press('Enter')
  assert.notEqual(await snapshot(page), otherMethod)
  await button(page, 'Undo').click()
  assert.equal(await snapshot(page), otherMethod)
  await sliderByName(page, 'Intensity').press('Home')
  assert.equal(await snapshot(page), original)
  await button(page, 'Reset Intensity').press('Enter')
  assert.equal(await snapshot(page), otherMethod)
  await enable.press('Space')
  assert.equal(await snapshot(page), original)
  await enable.press('Space')
  assert.equal(await snapshot(page), otherMethod)
  await button(page, 'Dithering').click()
  assert.equal(await snapshot(page), otherMethod)
  await button(page, 'Before / After').focus()
  await page.keyboard.down('Space')
  assert.equal(await snapshot(page), original)
  await page.keyboard.up('Space')
  assert.equal(await snapshot(page), otherMethod)
})

test('An eight-pixel dither grid stays aligned through crop, Worker processing and PNG strips', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  await gradient(page, 1200, 800)
  await sliderByName(page, 'Clarity / Structure').press('PageUp')
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  await choose(page, 'Preset', 'Floyd–Steinberg').click()
  const pixelSize = sliderByName(page, 'Pixel Size')
  await pixelSize.press('PageUp')
  await pixelSize.press('ArrowUp')
  await pixelSize.press('ArrowUp')
  await pixelSize.press('ArrowUp')
  assert.equal(await pixelSize.getAttribute('aria-valuetext'), '8 px')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  await sliderByName(page, 'Straighten').press('PageUp')
  await button(page, 'Move crop').press('Shift+ArrowRight')
  await button(page, 'Adjust').click()
  const displayed = await snapshot(page)
  const graph = page.locator('.histogram path')
  const bins = await graph.getAttribute('d')
  const file = await download(page)
  const first: [number, number][] = [[0, 248], [7, 255], [0, 256], [7, 263]]
  const output = await pngPoints(page, file, first)
  assert.equal(output.width, 800)
  assert.equal(output.height, 800)
  assert.deepEqual(output.pixels[0], output.pixels[1])
  assert.deepEqual(output.pixels[2], output.pixels[3])
  await page.locator('input[type=file]').setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.equal(await snapshot(page), displayed)
  assert.equal(await graph.getAttribute('d'), bins)
})

test('Cancelling a slow dither preview preserves the original and allows a new edit', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await gradient(page, 1024, 512)
  const original = await snapshot(page)
  const worker = await pauseNextWorker(page)
  const enable = page.getByRole('switch', { name: 'Enable Dithering' })
  await enable.press('Space')
  await worker.waitForPost()
  await button(page, 'Undo').click()
  assert.equal(await snapshot(page), original)
  await worker.resume()
  await enable.press('Space')
  assert.notEqual(await snapshot(page), original)
})

test('Reduced preview distinguishes one- and two-pixel ordered dither grids', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 5120
    canvas.height = 128
    const context = canvas.getContext('2d')!
    context.fillStyle = '#808080'
    context.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL()
  })
  await page.locator('input[type=file]').setInputFiles({
    name: 'pixel-grid.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  await choose(page, 'Preset', 'Monochrome').click()
  const single = await snapshot(page)
  await sliderByName(page, 'Pixel Size').press('ArrowUp')
  const double = await snapshot(page)
  assert.notEqual(double, single)
  await sliderByName(page, 'Intensity').press('PageDown')
  const mixed = await snapshot(page)
  await sliderByName(page, 'Intensity').press('PageDown')
  assert.notEqual(await snapshot(page), mixed)
  await sliderByName(page, 'Intensity').press('PageUp')
  assert.equal(await snapshot(page), mixed)
  const file = await download(page)
  await page.locator('input[type=file]').setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.equal(await snapshot(page), mixed)
})

test('A mixed edit previews promptly while the full-resolution pass can be superseded', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await gradient(page, 3200, 512)
  await sliderByName(page, 'Bloom').press('PageUp')
  const start = await snapshot(page)
  const worker = await pauseNextWorker(page, 'native')
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  await worker.waitForPost()
  assert.equal(await page.locator('main').getAttribute('aria-busy'), 'true')
  const interim = await page.locator('canvas').evaluate(el => (el as HTMLCanvasElement).toDataURL())
  assert.notEqual(interim, start)
  await sliderByName(page, 'Pixel Size').press('ArrowUp')
  const enhanced = await snapshot(page)
  assert.equal(await worker.waitForOutcome(), 'stopped')
  assert.notEqual(enhanced, interim)
  const file = await download(page)
  await button(page, 'Revert').click()
  assert.equal(await page.getByRole('switch', { name: 'Enable Dithering' }).isChecked(), false)
  assert.equal(await sliderByName(page, 'Bloom').getAttribute('aria-valuenow'), '0')
  await button(page, 'Undo').click()
  assert.equal(await snapshot(page), enhanced)
  await page.locator('input[type=file]').setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.equal(await snapshot(page), enhanced)
})

test('A mixed edit publishes queued positions during a gesture and Escape restores the committed frame', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await gradient(page, 3200, 512)
  await sliderByName(page, 'Sharpness').press('PageUp')
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  const committed = await snapshot(page)
  const histogram = page.locator('.histogram path')
  const bins = await histogram.getAttribute('d')
  const intensity = sliderByName(page, 'Intensity')
  await intensity.focus()
  if (!await page.evaluate(() => typeof OffscreenCanvas === 'function')) {
    // The synchronous fallback has no worker messages to hold or release.
    let previous = committed
    for (const value of ['90', '80', '70']) {
      await page.keyboard.down('PageDown')
      assert.equal(await intensity.getAttribute('aria-valuenow'), value)
      const current = await snapshot(page)
      assert.notEqual(current, previous)
      assert.notEqual(await histogram.getAttribute('d'), bins)
      previous = current
    }
    await page.keyboard.press('Escape')
    await page.keyboard.up('PageDown')
    assert.equal(await intensity.getAttribute('aria-valuenow'), '100')
    assert.ok(await snapshot(page) === committed)
    assert.equal(await histogram.getAttribute('d'), bins)
    return
  }
  const gate = await page.evaluateHandle(() => {
    const send = Worker.prototype.postMessage
    const pending = new Map<number, () => void>()
    Worker.prototype.postMessage = function (data, options) {
      const request = () => send.call(this, data, options as StructuredSerializeOptions)
      // Intensity can reuse all upstream strips. Gate the dither pass itself.
      const intensity = data.settings?.intensity
      if (intensity === 90 || intensity === 80 || intensity === 70) pending.set(intensity, request)
      else request()
    }
    return {
      has: (intensity: number) => pending.has(intensity),
      release: (intensity: number) => { pending.get(intensity)!(); pending.delete(intensity) },
    }
  })
  const pixels = () => page.locator('canvas').evaluate(el => (el as HTMLCanvasElement).toDataURL())
  await page.keyboard.down('PageDown')
  await page.waitForFunction(gate => gate.has(90), gate)
  await page.keyboard.down('PageDown')
  assert.equal(await intensity.getAttribute('aria-valuenow'), '80')
  await gate.evaluate(gate => gate.release(90))
  await page.waitForFunction(gate => gate.has(80), gate)
  const firstFrame = await pixels()
  assert.ok(firstFrame !== committed, 'The first position renders even while the next position is queued')
  const firstBins = await histogram.getAttribute('d')
  assert.ok(firstBins !== bins)
  await page.keyboard.down('PageDown')
  assert.equal(await intensity.getAttribute('aria-valuenow'), '70')
  await gate.evaluate(gate => gate.release(80))
  await page.waitForFunction(gate => gate.has(70), gate)
  assert.ok(await pixels() !== firstFrame, 'The next position renders while the gesture is still active')
  assert.ok(await histogram.getAttribute('d') !== firstBins)
  await page.keyboard.press('Escape')
  await page.keyboard.up('PageDown')
  assert.equal(await intensity.getAttribute('aria-valuenow'), '100')
  assert.ok(await snapshot(page) === committed, 'Escape restores the committed canvas')
  assert.equal(await histogram.getAttribute('d'), bins)
  await gate.evaluate(gate => gate.release(70))
})

test('A one-pixel crop move refreshes the native dither histogram at the same preview rectangle', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 5120
    canvas.height = 128
    const context = canvas.getContext('2d')!
    context.fillStyle = 'black'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = 'white'
    context.fillRect(2497, 0, 1, canvas.height)
    return canvas.toDataURL()
  })
  await page.locator('input[type=file]').setInputFiles({
    name: 'crop-edge.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  const move = button(page, 'Move crop')
  const graph = page.locator('.histogram path')
  const ready = () => page.locator('main[aria-busy=false]').waitFor()
  await ready()
  await move.press('ArrowRight')
  await ready()
  const before = await graph.getAttribute('d')
  await move.press('ArrowRight')
  await ready()
  const after = await graph.getAttribute('d')
  assert.ok(after !== before, 'Crop histogram must track the exact source rectangle')
  await button(page, 'Adjust').click()
  await ready()
  assert.equal(await graph.getAttribute('d'), after)
  const exported = await pngPoints(page, await download(page), [[0, 0], [127, 127]])
  assert.deepEqual(exported, { width: 128, height: 128, pixels: [[0, 0, 0, 255], [0, 0, 0, 255]] })
})

test('A pending mixed Crop frame never appears after Escape', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await gradient(page, 3200, 800)
  await sliderByName(page, 'Sharpness').press('PageUp')
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  const move = button(page, 'Move crop')
  await move.press('Shift+ArrowRight')
  const committed = await snapshot(page)
  const histogram = page.locator('.histogram path')
  const before = await histogram.getAttribute('d')
  await button(page, 'Undo').click()
  await snapshot(page)
  // Start the next drag while the committed crop is still being refined.
  const refinement = await pauseNextWorker(page, 'native')
  await move.press('Shift+ArrowRight')
  await refinement.waitForPost()
  const approximate = await histogram.getAttribute('d')
  const original = await move.boundingBox()
  assert.ok(original)
  const worker = await pauseNextWorker(page)
  const x = original.x + original.width / 2, y = original.y + original.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 65, y)
  await worker.waitForPost()
  const draft = await move.boundingBox()
  assert.ok(draft && draft.x > original.x)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.deepEqual(await move.boundingBox(), original)
  const changes = await histogram.evaluateHandle(path => {
    const values: string[] = []
    const observer = new MutationObserver(() => values.push(path.getAttribute('d')!))
    observer.observe(path, { attributeFilter: ['d'] })
    return () => { observer.disconnect(); return values }
  })
  await worker.resume()
  await worker.waitForOutcome()
  assert.ok(await snapshot(page) === committed)
  const published = await changes.evaluate(read => read())
  assert.ok(published.every(value => value === before || value === approximate), 'The cancelled Crop histogram was never published')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, download, pauseNextWorker, previewPixels, sliderByName, workspace } from './browser.ts'

async function openLab(page: Page, width: number, height: number, pattern: 'chart' | 'sort' | 'trail' | 'flat' = 'chart') {
  const png = await page.evaluate(({ width, height, pattern }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    const pixels = ctx.createImageData(width, height)
    const levels = [210, 120, 30, 0, 230, 80]
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 4) {
        if (pattern === 'flat') {
          pixels.data.set([80, 80, 80, 255], i)
        } else if (pattern === 'sort') {
          const value = levels[x]!
          pixels.data.set([value, value, value, x === 3 ? 0 : 255], i)
        } else if (pattern === 'trail') {
          const value = x >= 18 && x < 36 && y < 12 ? 255 : 0
          pixels.data.set([value, value, value, 255], i)
        } else {
          pixels.data[i] = (x % 97) * 2.65
          pixels.data[i + 1] = (y % 89) * 2.89
          pixels.data[i + 2] = (7 * x + 3 * y) % 256
          pixels.data[i + 3] = x % 97 < 81 ? 255 : x % 97 < 90 ? 128 : 0
        }
      }
    }
    ctx.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  }, { width, height, pattern })
  await page.locator('input[type=file]').setInputFiles({
    name: 'lab.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  await page.locator('canvas').waitFor()
  await page.getByRole('tab', { name: 'Lab', exact: true }).press('Enter')
  await page.getByRole('tabpanel', { name: 'Lab', exact: true }).waitFor()
}

function choose(page: Page, group: string, name: string) {
  return page.getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true })
}

function effect(page: Page, name: string) {
  return page.getByRole('switch', { name, exact: true })
}

function ready(page: Page) {
  return page.locator('main[aria-busy=false]').waitFor()
}

async function checkPng(page: Page, width: number, height: number, exported?: { buffer: Buffer }) {
  await ready(page)
  const file = exported ?? await download(page)
  const result = await page.locator('canvas').evaluate(async (el, data) => {
    const canvas = el as HTMLCanvasElement
    const blob = await (await fetch('data:image/png;base64,' + data)).blob()
    const image = await createImageBitmap(blob)
    const output = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(canvas.width, canvas.height)
      : Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height })
    const ctx = output.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const expected = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const actual = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    const mismatch = actual.findIndex((value, i) => value !== expected[i])
    const details = mismatch < 0 ? null : {
      x: Math.floor(mismatch / 4) % canvas.width, y: Math.floor(mismatch / 4 / canvas.width),
      channel: mismatch % 4, preview: actual[mismatch], png: expected[mismatch],
    }
    const { width, height } = image
    image.close()
    return { width, height, details }
  }, file.buffer.toString('base64'))
  assert.deepEqual(result, { width, height, details: null })
}

function opaqueColors(data: number[]) {
  const colors = new Set<number>()
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 255) colors.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!)
  }
  return colors
}

async function checkRedo(page: Page, before: number[], after: number[]) {
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), before)
  await button(page, 'Redo').click()
  assert.deepEqual(await previewPixels(page), after)
}

test('Pixel Sorting is keyboard accessible and follows Undo, Redo and Before / After', async t => {
  const page = await workspace(t, '/interference/', 690, 390)
  await openLab(page, 6, 4, 'sort')
  const before = await previewPixels(page)
  const graph = page.locator('.histogram path')
  const originalHistogram = await graph.getAttribute('d')
  await effect(page, 'Pixel Sorting').press('Space')
  const sorted = await previewPixels(page)
  assert.deepEqual(sorted.slice(0, 24).filter((_, i) => i % 4 === 0), [30, 120, 210, 0, 80, 230])
  assert.equal(sorted[15], 0)
  assert.equal(await graph.getAttribute('d'), originalHistogram)
  await checkPng(page, 6, 4)
  await checkRedo(page, before, sorted)

  await button(page, 'Before / After').focus()
  await page.keyboard.down('Space')
  assert.deepEqual(await previewPixels(page), before)
  await page.keyboard.up('Space')
  assert.deepEqual(await previewPixels(page), sorted)
  await button(page, 'Algorithmic Effects').click()
  await page.getByRole('tab', { name: 'Tone / FX' }).click()
  await page.getByRole('tab', { name: 'Lab' }).click()
  assert.equal(await button(page, 'Algorithmic Effects').getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await previewPixels(page), sorted)
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  const cropView = await previewPixels(page)
  assert.deepEqual(cropView.slice(0, 24).filter((_, i) => i % 4 === 0), [210, 30, 120, 0, 230, 80])
  await button(page, 'Adjust').click()
  await checkPng(page, 4, 4)
  await button(page, 'Revert').click()
  assert.deepEqual(await previewPixels(page), before)
})

test('Lab quantizes to automatic and validated custom palettes, and retains them through a preset', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  await openLab(page, 97, 52)
  const original = await previewPixels(page)
  await choose(page, 'Palette Quantization', 'Automatic').click()
  await sliderByName(page, 'Palette Size').press('Home')
  const automatic = await previewPixels(page)
  assert.equal(opaqueColors(automatic).size, 2)
  assert.deepEqual(automatic.filter((_, i) => i % 4 === 3), original.filter((_, i) => i % 4 === 3))
  await checkPng(page, 97, 52)

  await choose(page, 'Palette Quantization', 'Custom').click()
  const defaults = await previewPixels(page)
  const field = page.getByRole('textbox', { name: 'Custom colors' })
  await field.fill('#123456, invalid')
  await field.press('Enter')
  assert.equal(await field.getAttribute('aria-invalid'), 'true')
  assert.deepEqual(await previewPixels(page), defaults)
  await field.fill('#000000, #FF0000, #FFFFFF')
  await button(page, 'Apply Palette').click()
  const custom = await previewPixels(page)
  assert.deepEqual(opaqueColors(custom), new Set([0x000000, 0xff0000, 0xffffff]))
  await checkPng(page, 97, 52)
  await checkRedo(page, defaults, custom)
  assert.equal(await field.inputValue(), '#000000, #ff0000, #ffffff')
  await button(page, 'Reset Custom colors').dblclick()
  assert.deepEqual(await previewPixels(page), defaults)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), custom)

  await page.getByRole('tab', { name: 'Presets' }).click()
  await button(page, 'Create Preset').click()
  await page.getByRole('dialog').getByText(/Lab effects stay with this image/).waitFor()
  await page.keyboard.press('Escape')
  await button(page, 'Silver Print').click()
  await button(page, 'Apply').click()
  const filtered = await previewPixels(page)
  assert.notDeepEqual(filtered, custom)
  assert.ok([...opaqueColors(filtered)].every(color => [0x000000, 0xff0000, 0xffffff].includes(color)))
  await checkRedo(page, custom, filtered)
})

test('Datamosh and seeded Pixel Permutation reproduce after history changes and export', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 97, 64)
  const original = await previewPixels(page)
  await effect(page, 'Datamosh Simulation').click()
  const mosh = await previewPixels(page)
  assert.notDeepEqual(mosh, original)
  assert.deepEqual(mosh.filter((_, i) => i % 4 === 3), original.filter((_, i) => i % 4 === 3))
  await checkPng(page, 97, 64)
  await checkRedo(page, original, mosh)
  await effect(page, 'Datamosh Simulation').click()

  await effect(page, 'Pixel Permutation').click()
  await choose(page, 'Permutation Direction', 'Down').click()
  const down = await previewPixels(page)
  await sliderByName(page, 'Random Seed').press('End')
  const seeded = await previewPixels(page)
  assert.notDeepEqual(seeded, down)
  assert.notDeepEqual(seeded, original)
  await checkPng(page, 97, 64)
  await checkRedo(page, down, seeded)
  await sliderByName(page, 'Permutation Intensity').press('Home')
  assert.deepEqual(await previewPixels(page), original)
  await button(page, 'Reset Permutation Intensity').press('Enter')
  assert.deepEqual(await previewPixels(page), seeded)
})

test('ASCII, both Unicode modes and ANSI generate different pixels and survive PNG export', async t => {
  const page = await workspace(t, '/', 900, 480)
  await openLab(page, 97, 52)
  let previous = await previewPixels(page)
  const seen = new Set([previous.join(',')])
  for (const name of ['ASCII Art', 'Unicode Braille', 'Unicode Blocks', 'ANSI Art']) {
    await choose(page, 'Character Style', name).press('Enter')
    const pixels = await previewPixels(page)
    assert.ok(!seen.has(pixels.join(',')), name)
    seen.add(pixels.join(','))
    await checkPng(page, 97, 52)
    await checkRedo(page, previous, pixels)
    previous = pixels
  }
  const size = sliderByName(page, 'Character Size')
  assert.equal(await size.getAttribute('aria-valuetext'), 'Auto 8 px')
  await size.press('PageUp')
  assert.equal(await size.getAttribute('aria-valuetext'), '16 px')
  assert.notDeepEqual(await previewPixels(page), previous)
  await button(page, 'Undo').click()
  await size.press('Home')
  assert.equal(await size.getAttribute('aria-valuetext'), 'Auto 8 px')
  assert.equal(await button(page, 'Redo').isEnabled(), true)
  await button(page, 'Redo').click()
  assert.equal(await size.getAttribute('aria-valuetext'), '16 px')
  await button(page, 'Reset Character Size').press('Enter')
  assert.deepEqual(await previewPixels(page), previous)
})

test('Automatic character size follows the crop, while a manual size survives it until reset', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 1152, 576)
  await choose(page, 'Character Style', 'ASCII Art').click()
  const size = sliderByName(page, 'Character Size')
  assert.equal(await size.getAttribute('aria-valuetext'), 'Auto 16 px')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  await button(page, 'Adjust').click()
  assert.equal(await size.getAttribute('aria-valuetext'), 'Auto 8 px')
  await checkPng(page, 576, 576)
  await button(page, 'Undo').click()
  await size.press('ArrowUp')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  await button(page, 'Adjust').click()
  assert.equal(await size.getAttribute('aria-valuetext'), '17 px')
  await checkPng(page, 576, 576)
  await button(page, 'Reset Character Size').dblclick()
  assert.equal(await size.getAttribute('aria-valuetext'), 'Auto 8 px')
  await checkPng(page, 576, 576)
})

test('Seven display profiles render distinct reproducible images and export matching PNGs', async t => {
  const page = await workspace(t, '/', 900, 480)
  await openLab(page, 97, 83)
  let previous = await previewPixels(page)
  const seen = new Set([previous.join(',')])
  const sizes = { 'Macintosh 1-bit': 2, 'Game Boy': 4, CGA: 4, EGA: 16, Teletext: 8, CRT: Infinity, 'E-Ink': 8 }
  for (const [name, size] of Object.entries(sizes)) {
    await choose(page, 'Display Preset', name).click()
    const pixels = await previewPixels(page)
    assert.ok(!seen.has(pixels.join(',')), name)
    seen.add(pixels.join(','))
    const count = opaqueColors(pixels).size
    if (name === 'CRT') assert.ok(count > 16)
    else if (name === 'EGA') assert.ok(count >= 12 && count <= 16)
    else assert.equal(count, size, name)
    assert.deepEqual(pixels.filter((_, i) => i % 4 === 3), previous.filter((_, i) => i % 4 === 3))
    await checkPng(page, 97, 83)
    await checkRedo(page, previous, pixels)
    previous = pixels
  }
})

test('Retouch targets the unshifted image and PNG keeps the displacement after the brush stroke', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 64, 8, 'flat')
  await effect(page, 'Pixel Permutation').click()
  await ready(page)
  await button(page, 'Retouch & Local').click()
  await page.getByText(/Lab is hidden/).waitFor()
  await sliderByName(page, 'Brush Size').press('Home')
  await sliderByName(page, 'Exposure').press('PageUp')
  await sliderByName(page, 'Exposure').press('PageUp')
  const layer = page.getByRole('group', { name: 'Local adjustment area' })
  const box = await layer.boundingBox()
  assert.ok(box)
  await layer.click({ position: { x: 10.5 * box.width / 64, y: 2.5 * box.height / 8 } })
  const painted = await previewPixels(page)
  const row = (pixels: number[]) => pixels.slice(2 * 64 * 4, 3 * 64 * 4).filter((_, i) => i % 4 === 0)
  assert.equal(row(painted).findIndex(v => v > 80), 10)
  const file = await download(page)
  await button(page, 'Adjust').click()
  const shifted = await previewPixels(page)
  assert.notDeepEqual(shifted, painted)
  assert.equal(row(shifted).filter(v => v > 80).length, 1)
  assert.equal(row(shifted)[10], 80)
  await checkPng(page, 64, 8, file)
  await button(page, 'Undo').click()
  assert.ok(row(await previewPixels(page)).every(v => v === 80))
  await button(page, 'Redo').click()
  assert.deepEqual(await previewPixels(page), shifted)
  await effect(page, 'Pixel Permutation').click()
  assert.deepEqual(await previewPixels(page), painted)
})

test('CRT Persistence leaves a fading still-image trail to the right of a highlight', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 150, 21, 'trail')
  await choose(page, 'Display Preset', 'CRT').click()
  const crt = await previewPixels(page)
  const at = (data: number[], x: number, y = 0) => data[(y * 150 + x) * 4]!
  // The phosphor pattern changes the selected RGB channel, and the last row is darker.
  assert.ok(at(crt, 24) > at(crt, 25))
  assert.ok(at(crt, 24) > at(crt, 24, 2))
  assert.equal(at(crt, 42), 0)
  await sliderByName(page, 'Phosphor Persistence').press('End')
  const trail = await previewPixels(page)
  assert.equal(at(trail, 0), 0)
  assert.ok(at(trail, 42) > at(trail, 54))
  assert.ok(at(trail, 54) > at(trail, 84))
  assert.equal(at(trail, 42, 18), 0)
  await checkPng(page, 150, 21)
  await checkRedo(page, crt, trail)
})

test('Switching displays replaces the reduced draft while an export keeps the exact selected profile', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 3200, 1600)
  const worker = await pauseNextWorker(page, 'native')
  await choose(page, 'Display Preset', 'E-Ink').click()
  await worker.waitForPost()
  const canvas = page.locator('canvas')
  assert.equal(await canvas.getAttribute('width'), '1280')
  assert.equal(await page.locator('main').getAttribute('aria-busy'), 'true')
  const file = await download(page)
  await choose(page, 'Display Preset', 'Game Boy').click()
  assert.equal(await worker.waitForOutcome(), 'stopped')
  await ready(page)
  assert.equal(await canvas.getAttribute('width'), '2560')
  await button(page, 'Undo').click()
  assert.equal(await choose(page, 'Display Preset', 'E-Ink').getAttribute('aria-pressed'), 'true')
  await checkPng(page, 3200, 1600, file)
})

test('A reduced Lab gesture settles to native pixels after crop, rotation and tone adjustments', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 3200, 1600)
  await page.getByRole('tab', { name: 'Tone / FX' }).click()
  await sliderByName(page, 'Exposure').press('PageUp')
  await button(page, 'Crop & Transform').click()
  await button(page, '16:9').click()
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, 'Adjust').click()
  await page.getByRole('tab', { name: 'Lab' }).click()
  await effect(page, 'Datamosh Simulation').click()
  await ready(page)
  const canvas = page.locator('canvas')
  assert.equal(await canvas.getAttribute('width'), '1280')
  await sliderByName(page, 'Datamosh Strength').focus()
  await page.keyboard.down('PageUp')
  await page.waitForFunction(() => document.querySelector('canvas')?.width === 640)
  await page.keyboard.up('PageUp')
  await ready(page)
  assert.equal(await canvas.getAttribute('width'), '1280')
  await checkPng(page, 1600, 2844)
})

test('Releasing a queued Lab step preserves the warm worker and settles the last position', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 3200, 800)
  await effect(page, 'Datamosh Simulation').click()
  await ready(page)
  const strength = sliderByName(page, 'Datamosh Strength')
  await strength.focus()
  const worker = await page.evaluate(() => typeof OffscreenCanvas === 'function') ? await pauseNextWorker(page) : undefined
  await page.keyboard.down('ArrowLeft')
  await worker?.waitForPost()
  await page.keyboard.down('ArrowLeft')
  await page.keyboard.up('ArrowLeft')
  assert.equal(await strength.getAttribute('aria-valuenow'), '63')
  if (worker) {
    await worker.resume()
    assert.equal(await worker.waitForOutcome(), 'message')
  }
  await ready(page)
  if (worker) assert.equal((await worker.stats()).stops, 0)
  await checkPng(page, 3200, 800)
  await button(page, 'Undo').click()
  assert.equal(await strength.getAttribute('aria-valuenow'), '65')
})

test('Layered previews reuse unchanged inputs and invalidate them when earlier edits change', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 3200, 448)
  const tone = page.getByRole('tab', { name: 'Tone / FX' })
  await tone.click()
  await sliderByName(page, 'Sharpness').press('PageUp')
  await effect(page, 'Enable Dithering').press('Space')
  await choose(page, 'Preset', 'Atkinson').click()
  await ready(page)
  const step = async (label: string) => {
    await sliderByName(page, label).press('PageDown')
    await ready(page)
  }
  await step('Intensity')
  await step('Intensity')
  await checkPng(page, 3200, 448)
  await page.getByRole('tab', { name: 'Lab' }).click()
  await effect(page, 'Datamosh Simulation').click()
  await ready(page)
  await step('Datamosh Strength')
  const posts = await page.evaluateHandle(() => {
    const send = Worker.prototype.postMessage
    const counts = { strips: 0, dithers: 0 }
    Worker.prototype.postMessage = function (data, options) {
      if (data.output) counts.strips++
      if (data.settings) counts.dithers++
      send.call(this, data, options as StructuredSerializeOptions)
    }
    return counts
  })
  await step('Datamosh Strength')
  assert.deepEqual(await posts.jsonValue(), { strips: 0, dithers: 0 })
  await checkPng(page, 3200, 448)
  await tone.click()
  await step('Intensity')
  await checkPng(page, 3200, 448)
  await step('Warmth')
  await checkPng(page, 3200, 448)
})

test('Undo discards a pending Lab Worker result and the next render succeeds', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await openLab(page, 97, 52)
  const original = await previewPixels(page)
  const worker = await pauseNextWorker(page, 'native')
  await effect(page, 'Pixel Sorting').click()
  await worker.waitForPost()
  await button(page, 'Undo').click()
  assert.equal(await worker.waitForOutcome(), 'stopped')
  assert.deepEqual(await previewPixels(page), original)
  await button(page, 'Redo').click()
  assert.notDeepEqual(await previewPixels(page), original)
  await checkPng(page, 97, 52)
})

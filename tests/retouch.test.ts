import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { button, download, openImage, pauseNextWorker, pngPoints, previewPixels, sliderByName, workspace } from './browser.ts'

async function retouchGrid(page: Page) {
  const data = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(116, 80)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#686868'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#363636'
    for (let x = 8; x < canvas.width; x += 8) context.fillRect(x, 0, 1, canvas.height)
    for (let y = 8; y < canvas.height; y += 8) context.fillRect(0, y, canvas.width, 1)
    context.fillStyle = '#686868'
    context.fillRect(50, 5, 23, 51)
    context.fillStyle = '#69584c'
    context.fillRect(57, 26, 3, 3)
    context.clearRect(88, 42, 18, 19)
    context.fillStyle = 'rgba(80, 120, 160, 0.5)'
    context.fillRect(88, 42, 9, 19)
    const bytes = await (await canvas.convertToBlob()).arrayBuffer()
    return [...new Uint8Array(bytes)]
  })
  return { name: 'retouch-grid.png', mimeType: 'image/png', buffer: Buffer.from(data) }
}

const oddSize = { width: 3201, height: 1601 }

async function onePixelMarker(page: Page, x: number, y: number) {
  const data = await page.evaluate(({ width, height, x, y }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.fillStyle = '#888'
    context.fillRect(0, 0, width, height)
    context.fillStyle = '#c97858'
    context.fillRect(x, y, 1, 1)
    return canvas.toDataURL().split(',')[1]!
  }, { ...oddSize, x, y })
  return { name: 'one-pixel.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
}

function pixel(pixels: number[], width: number, x: number, y: number) {
  const i = 4 * (width * y + x)
  return pixels.slice(i, i + 4)
}

function cropColumns(pixels: number[], width: number, height: number, left: number, right: number) {
  return Array.from({ length: height }, (_, y) =>
    pixels.slice(4 * (width * y + left), 4 * (width * y + right))).flat()
}

async function canvasPoint(page: Page, x: number, y: number, size?: { width: number, height: number }) {
  return page.locator('.photo canvas').evaluate((element, { x, y, size }) => {
    const canvas = element as HTMLCanvasElement
    const box = canvas.getBoundingClientRect()
    const { width, height } = size ?? canvas
    return { x: box.left + (x + 0.5) * box.width / width, y: box.top + (y + 0.5) * box.height / height }
  }, { x, y, size })
}

async function dragImage(page: Page, from: [number, number], to: [number, number]) {
  const start = await canvasPoint(page, ...from)
  const end = await canvasPoint(page, ...to)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y)
  await page.mouse.up()
}

async function sliderValue(slider: Locator) {
  const value = await slider.getAttribute('aria-valuenow')
  assert.notEqual(value, null)
  return Number(value)
}

function comparePreviewWithPng(page: Page, file: { buffer: Buffer }) {
  return page.locator('.photo canvas').evaluate(async (element, png) => {
    const actual = element as HTMLCanvasElement
    const context = new OffscreenCanvas(actual.width, actual.height).getContext('2d')!
    const blob = await (await fetch('data:image/png;base64,' + png)).blob()
    const image = await createImageBitmap(blob)
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, actual.width, actual.height)
    image.close()
    const wanted = context.getImageData(0, 0, actual.width, actual.height).data
    const shown = actual.getContext('2d')!.getImageData(0, 0, actual.width, actual.height).data
    return { width: actual.width, changed: wanted.reduce((count, channel, i) => count + Number(channel !== shown[i]), 0) }
  }, file.buffer.toString('base64'))
}

test('A feathered brush stays on the marked point as Crop moves through Undo and Redo and exports without the overlay', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const source = await retouchGrid(page)
  const input = page.locator('input[type=file]')
  await input.setInputFiles(source)
  await page.getByRole('img', { name: source.name }).waitFor()
  const original = await previewPixels(page)
  const histogram = page.locator('.histogram path')
  const originalHistogram = await histogram.getAttribute('d')
  const globalExposure = await sliderValue(sliderByName(page, 'Exposure'))

  await button(page, 'Retouch & Local').click({ timeout: 1_500 })
  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Brush Size').press('ArrowRight')
  const diameter = await sliderValue(sliderByName(page, 'Brush Size'))
  await sliderByName(page, 'Feather').press('End')
  await sliderByName(page, 'Exposure').press('PageUp')
  assert.ok(await sliderValue(sliderByName(page, 'Exposure')) > 0)
  await dragImage(page, [54, 27], [62, 27])
  const painted = await previewPixels(page)
  const gain = (x: number, y: number) => pixel(painted, 116, x, y)[0]! - pixel(original, 116, x, y)[0]!
  const core = gain(58, 27)
  const feather = gain(58, 27 + Math.floor(diameter * 0.35))
  assert.ok(core > 10, 'the marked center is lightened between the two recorded pointer positions')
  assert.ok(feather > 0 && feather < core, 'the edge is partially lightened')
  assert.equal(gain(58, 27 + Math.ceil(diameter / 2) + 2), 0, 'pixels outside the brush keep their original luminance')
  assert.equal(pixel(painted, 116, 58, 27)[3], 255)
  assert.notEqual(await histogram.getAttribute('d'), originalHistogram)

  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), original)
  assert.ok(await button(page, 'Undo').isDisabled(), 'the whole stroke produced one history entry')
  await button(page, 'Redo').click()
  assert.deepEqual(await previewPixels(page), painted)

  await page.keyboard.press('a')
  assert.equal(await sliderValue(sliderByName(page, 'Exposure')), globalExposure)
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await page.keyboard.press('b')
  assert.deepEqual(await previewPixels(page), cropColumns(painted, 116, 80, 18, 98))
  await page.keyboard.press('c')
  await button(page, 'Move crop').press('Shift+ArrowRight')
  await page.keyboard.press('b')
  const moved = cropColumns(painted, 116, 80, 28, 108)
  assert.deepEqual(await previewPixels(page), moved)
  await page.keyboard.press('Control+z')
  assert.deepEqual(await previewPixels(page), cropColumns(painted, 116, 80, 18, 98))
  await page.keyboard.press('Control+Shift+z')
  assert.deepEqual(await previewPixels(page), moved)

  const showMask = page.getByRole('switch', { name: 'Show Mask' })
  if (await showMask.getAttribute('aria-checked') === 'false') await showMask.click()
  const overlay = page.locator('[data-mask-overlay]')
  await overlay.waitFor()
  assert.deepEqual(await previewPixels(page), moved, 'mask visibility does not change image pixels')
  await button(page, 'Before / After').focus()
  await page.keyboard.down('Space')
  await overlay.waitFor({ state: 'hidden' })
  assert.deepEqual(await previewPixels(page), original)
  await page.keyboard.up('Space')
  await overlay.waitFor()

  const png = await download(page)
  await input.setInputFiles(png)
  await page.getByRole('img', { name: png.name }).waitFor()
  await page.getByRole('banner').getByText('80 × 80').waitFor()
  assert.deepEqual(await previewPixels(page), moved)
  assert.equal(pixel(moved, 80, 62, 44)[3], 128)
  assert.equal(pixel(moved, 80, 72, 44)[3], 0)
})

test('Escape restores unfinished brush settings without consuming Redo', async t => {
  const page = await openImage(t, 96, 64)
  await button(page, 'Retouch & Local').click()
  await sliderByName(page, 'Exposure').press('PageDown')
  const point = await canvasPoint(page, 24, 32)
  await page.mouse.click(point.x, point.y)
  await previewPixels(page)
  await button(page, 'Undo').click()
  assert.ok(await button(page, 'Redo').isEnabled())
  const size = sliderByName(page, 'Brush Size')
  const starting = await sliderValue(size)
  const track = (await size.boundingBox())!
  await page.mouse.move(track.x + track.width * 0.6, track.y + track.height / 2)
  await page.mouse.down()
  assert.ok(await sliderValue(size) > starting)
  await page.keyboard.press('Escape')
  assert.equal(await sliderValue(size), starting)
  await page.mouse.up()
  assert.equal(await sliderValue(size), starting)
  await size.press('PageUp')
  assert.equal(await sliderValue(size), starting + 10)
  assert.ok(await button(page, 'Redo').isEnabled())
})

test('A brush stamp on a projected, rotated and panned frame returns to its source marker', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const source = await retouchGrid(page)
  await page.locator('input[type=file]').setInputFiles(source)
  await page.getByRole('img', { name: source.name }).waitFor()
  await button(page, 'Crop & Transform').click()
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, 'Flip horizontal').click()
  const transforms = ['Straighten', 'Vertical perspective', 'Horizontal perspective']
  for (const name of transforms) await sliderByName(page, name).press('PageUp')
  await page.keyboard.press('b')
  await button(page, 'Adjustment Brush').click()
  const projected = await previewPixels(page)
  let marker = 0, warmth = 0
  for (let i = 0; i < projected.length; i += 4) {
    const difference = projected[i]! - projected[i + 2]!
    if (difference > warmth) {
      marker = i / 4
      warmth = difference
    }
  }
  assert.ok(warmth > 20, 'the asymmetric marker survives all geometry changes')
  const markerX = marker % 80, markerY = Math.floor(marker / 80)
  await button(page, 'Zoom in').click()
  await button(page, 'Zoom in').click()
  const top = (await page.locator('.photo canvas').boundingBox())!.y
  const beforePan = await canvasPoint(page, markerX, markerY)
  await page.mouse.move(beforePan.x, beforePan.y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(beforePan.x, beforePan.y + 32, { steps: 3 })
  await page.mouse.up({ button: 'middle' })
  await page.waitForFunction(top => document.querySelector('.photo canvas')!.getBoundingClientRect().top > top + 20, top)
  const panned = await canvasPoint(page, markerX, markerY)
  assert.ok(panned.y - beforePan.y > 20, 'middle-button drag pans without painting')
  assert.deepEqual(await previewPixels(page), projected)

  await sliderByName(page, 'Exposure').press('PageUp')
  const point = await canvasPoint(page, markerX, markerY)
  await page.mouse.click(point.x, point.y)
  const edited = await previewPixels(page)
  assert.ok(edited[marker * 4]! > projected[marker * 4]! + 15)
  await page.keyboard.press('c')
  for (const name of transforms) await button(page, 'Reset ' + name).dblclick()
  await button(page, 'Flip horizontal').click()
  for (let turns = 0; turns < 3; turns++) await button(page, 'Rotate 90° clockwise').click()
  await page.keyboard.press('b')
  const restored = await previewPixels(page)
  assert.equal(restored.length, 116 * 80 * 4)
  assert.ok(pixel(restored, 116, 58, 27)[0]! > 120, 'the painted stamp stays on the marked source pixel')
  assert.deepEqual(pixel(restored, 116, 10, 10), [104, 104, 104, 255])
  const file = await download(page)
  await page.locator('input[type=file]').setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.deepEqual(await previewPixels(page), restored)
})

test('Escape discards a pending local preview and leaves the previous stroke in Redo', async t => {
  const page = await openImage(t, 1800, 900)
  const canvas = page.locator('.photo canvas')
  const original = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  await page.keyboard.press('b')
  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Exposure').press('PageDown')
  await dragImage(page, [380, 360], [430, 360])
  await page.locator('main[aria-busy=false]').waitFor()
  const saved = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  assert.notEqual(saved, original)
  await button(page, 'Undo').click()
  assert.equal(await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL()), original)
  assert.ok(await button(page, 'Redo').isEnabled())

  const worker = await pauseNextWorker(page)
  const start = await canvasPoint(page, 490, 420)
  const end = await canvasPoint(page, 550, 420)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y)
  await worker.waitForPost()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await worker.resume()
  await worker.waitForOutcome()
  assert.equal(await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL()), original)
  assert.ok(await button(page, 'Undo').isDisabled())
  assert.ok(await button(page, 'Redo').isEnabled())
  await button(page, 'Redo').click()
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL()), saved)
})

test('A brush over local Blur paints during the gesture and refines after release', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const source = await onePixelMarker(page, 1500, 600)
  await page.locator('input[type=file]').setInputFiles(source)
  await page.getByRole('img', { name: source.name }).waitFor()
  await page.keyboard.press('b')
  await button(page, 'Selective').click()
  await dragImage(page, [900, 280], [1440, 660])
  await sliderByName(page, 'Blur').press('End')
  const ready = () => page.locator('main[aria-busy=false]').waitFor()
  await ready()
  const canvas = page.locator('.photo canvas')
  assert.equal(await canvas.getAttribute('width'), '2560')

  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Exposure').press('PageDown')
  const start = await canvasPoint(page, 430, 200)
  const end = await canvasPoint(page, 900, 200)
  const native = await pauseNextWorker(page, 'native')
  const waitForPaint = (x: number) => page.waitForFunction(x => {
    const canvas = document.querySelector<HTMLCanvasElement>('.photo canvas')!
    if (canvas.width >= 2560) return false
    const sx = Math.floor(x * canvas.width / 2560), sy = Math.floor(200 * canvas.height / 1280)
    return canvas.getContext('2d')!.getImageData(sx, sy, 1, 1).data[0]! < 115
  }, x)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await waitForPaint(430)
  await page.mouse.move(end.x, end.y)
  await waitForPaint(665)
  assert.equal((await native.stats()).posts, 0, 'full-size refinement waits for pointer release')

  await page.mouse.up()
  await native.waitForPost()
  await native.resume()
  await ready()
  assert.deepEqual(await comparePreviewWithPng(page, await download(page)), { width: 2560, changed: 0 })

  const saved = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  const cancelled = await canvasPoint(page, 1400, 200)
  await page.mouse.move(cancelled.x, cancelled.y)
  await page.mouse.down()
  await waitForPaint(1400)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await ready()
  assert.equal(await canvas.getAttribute('width'), '2560')
  assert.equal(await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL()), saved)
})

test('A pending same-sized crop cannot start a brush in the previous frame coordinates', async t => {
  const page = await openImage(t, 1800, 900)
  const canvas = page.locator('.photo canvas')
  const ready = () => page.locator('main[aria-busy=false]').waitFor()
  const shown = () => canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  await page.keyboard.press('b')
  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Exposure').press('PageDown')
  await dragImage(page, [660, 350], [700, 350])
  await ready()
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await button(page, 'Move crop').press('Shift+ArrowRight')
  await page.keyboard.press('b')
  await ready()
  const shifted = await shown()
  assert.equal(await canvas.getAttribute('width'), '900')

  const worker = await pauseNextWorker(page)
  await page.keyboard.press('Control+z')
  await worker.waitForPost()
  assert.equal(await canvas.getAttribute('width'), '900')
  assert.equal(await shown(), shifted, 'the previous crop is still displayed while its replacement is blocked')
  assert.ok(await button(page, 'Redo').isEnabled())
  await dragImage(page, [180, 400], [240, 400])
  assert.ok(await button(page, 'Redo').isEnabled(), 'a stroke cannot branch history through the stale crop')
  await worker.resume()
  await ready()
  const centered = await shown()
  assert.notEqual(centered, shifted)
  await dragImage(page, [180, 400], [240, 400])
  await ready()
  assert.notEqual(await shown(), centered, 'the same stroke is applied once its coordinate system is displayed')
  assert.ok(await button(page, 'Redo').isDisabled())
})

test('A one-pixel stamp survives a one-pixel Crop shift in an odd-sized reduced preview and original-size PNG', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const source = await onePixelMarker(page, 1600, 800)
  const input = page.locator('input[type=file]')
  await input.setInputFiles(source)
  await page.getByRole('img', { name: source.name }).waitFor()
  await page.keyboard.press('b')
  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Brush Size').press('Home')
  await sliderByName(page, 'Brush Size').press('ArrowLeft')
  assert.equal(await sliderValue(sliderByName(page, 'Brush Size')), 1)
  await sliderByName(page, 'Exposure').press('Home')
  await button(page, 'Reset zoom to 100%').click()
  const marker = await canvasPoint(page, 1600, 800, oddSize)
  await page.mouse.click(marker.x, marker.y)
  await page.locator('main[aria-busy=false]').waitFor()
  await button(page, 'Fit to viewport').click()
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await button(page, 'Move crop').press('ArrowRight')
  await page.keyboard.press('b')
  await page.locator('main[aria-busy=false]').waitFor()
  const file = await download(page)
  const result = await pngPoints(page, file, [[798, 800], [799, 800], [800, 800]])
  assert.equal(result.width, 1601)
  assert.equal(result.height, 1601)
  assert.deepEqual(result.pixels[0], [136, 136, 136, 255])
  assert.ok(result.pixels[1]![0]! < 110, 'the marked pixel is darkened at its new coordinates')
  assert.deepEqual(result.pixels[2], [136, 136, 136, 255])

  assert.deepEqual(await comparePreviewWithPng(page, file), { width: 1280, changed: 0 })
})

test('The first stroke on an already cropped preview follows the displayed reduced raster at the crop edge', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const source = await onePixelMarker(page, 802, 802)
  await page.locator('input[type=file]').setInputFiles(source)
  await page.getByRole('img', { name: source.name }).waitFor()
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await button(page, 'Move crop').press('ArrowRight')
  await page.keyboard.press('b')
  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Brush Size').press('Home')
  await sliderByName(page, 'Feather').press('Home')
  await sliderByName(page, 'Exposure').press('Home')
  await page.locator('main[aria-busy=false]').waitFor()
  const canvas = page.locator('.photo canvas')
  assert.equal(await canvas.getAttribute('width'), '1280')
  // The crop starts at x=801. Sampling the cropped original puts the marker
  // mostly in column 1, while sampling before cropping put it in column 0.
  const edge = await canvas.evaluate(el => {
    const data = (el as HTMLCanvasElement).getContext('2d')!.getImageData(0, 641, 3, 1).data
    return [0, 4, 8].map(i => data[i]! - data[i + 2]!)
  })
  const column = edge.indexOf(Math.max(...edge))
  assert.equal(column, 1, JSON.stringify(edge))
  assert.ok(edge[column]! > 5)
  assert.deepEqual(await comparePreviewWithPng(page, await download(page)), { width: 1280, changed: 0 })

  await button(page, 'Reset zoom to 100%').click()
  await button(page, 'Zoom in').click()
  await button(page, 'Zoom in').click()
  const middle = await canvasPoint(page, 640, 641)
  await page.mouse.move(middle.x, middle.y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(middle.x + 1200, middle.y, { steps: 3 })
  await page.mouse.up({ button: 'middle' })
  await page.waitForFunction(() => {
    const photoLeft = document.querySelector('.photo canvas')!.getBoundingClientRect().left
    const stageLeft = document.querySelector('.stage')!.getBoundingClientRect().left
    return Math.abs(photoLeft - stageLeft) < 1
  })
  const marker = await canvasPoint(page, column, 641)
  await page.mouse.click(Math.round(marker.x), Math.round(marker.y))
  await page.locator('main[aria-busy=false]').waitFor()

  const output = await download(page)
  const result = await pngPoints(page, output, [[0, 802], [1, 802], [2, 802]])
  assert.deepEqual(result.pixels[0], [136, 136, 136, 255], 'the adjacent left pixel must stay neutral')
  assert.ok(result.pixels[1]![0]! < 110,
    `the displayed source marker should be darkened, found RGBA ${result.pixels[1]!.join(', ')}`)
  assert.deepEqual(result.pixels[2], [136, 136, 136, 255])
})

test('Selective edits color and softens only the selected area across PNG strips', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 96
    canvas.height = 320
    const context = canvas.getContext('2d')!
    context.fillStyle = '#806448'
    context.fillRect(0, 0, 48, 320)
    context.fillStyle = '#203c60'
    context.fillRect(48, 0, 24, 320)
    context.fillStyle = 'rgba(176,100,40,0.5)'
    context.fillRect(72, 0, 14, 320)
    return canvas.toDataURL().split(',')[1]!
  })
  const input = page.locator('input[type=file]')
  await input.setInputFiles({ name: 'local-blur.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })
  await page.getByRole('img', { name: 'local-blur.png' }).waitFor()
  const original = await previewPixels(page)
  await page.keyboard.press('b')
  await button(page, 'Selective').click()
  await dragImage(page, [16, 220], [88, 296])
  await sliderByName(page, 'Feather').press('Home')
  await sliderByName(page, 'Blur').press('End')
  const blurred = await previewPixels(page)
  assert.ok(pixel(blurred, 96, 46, 255)[0]! < 105, 'the left side of the selected edge softens')
  assert.ok(pixel(blurred, 96, 49, 256)[0]! > 55, 'the right side of the selected edge softens')
  for (const x of [38, 46, 49, 71, 74, 81]) {
    assert.deepEqual(pixel(blurred, 96, x, 255), pixel(blurred, 96, x, 256), `no seam at column ${x}`)
  }
  assert.deepEqual(pixel(blurred, 96, 46, 200), pixel(original, 96, 46, 200))
  assert.deepEqual(pixel(blurred, 96, 91, 255), [0, 0, 0, 0])
  assert.ok(pixel(blurred, 96, 74, 255)[3]! > 128, 'the translucent boundary is blended within the mask')

  await sliderByName(page, 'Saturation').press('Home')
  const desaturated = await previewPixels(page)
  const [r, g, b] = pixel(desaturated, 96, 40, 255)
  assert.ok(Math.max(r!, g!, b!) - Math.min(r!, g!, b!) <= 1, 'a local color change reaches the selected area')
  assert.deepEqual(pixel(desaturated, 96, 40, 200), pixel(original, 96, 40, 200))
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), blurred)

  await button(page, 'Move mask').press('Shift+ArrowUp')
  const repositioned = await previewPixels(page)
  assert.notDeepEqual(repositioned, blurred)
  await button(page, 'Resize mask bottom right').press('Shift+ArrowLeft')
  assert.notDeepEqual(await previewPixels(page), repositioned)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), repositioned)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), blurred)

  await button(page, 'New mask').click()
  await dragImage(page, [22, 234], [68, 282])
  await sliderByName(page, 'Exposure').press('PageUp')
  const combined = await previewPixels(page)
  assert.ok(pixel(combined, 96, 40, 255)[0]! > pixel(blurred, 96, 40, 255)[0]! + 15)
  await button(page, 'Delete mask').click()
  assert.deepEqual(await previewPixels(page), blurred)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), combined)
  const file = await download(page)
  await page.keyboard.press('a')
  assert.equal(await sliderValue(sliderByName(page, 'Blur')), 0)
  assert.equal(await sliderValue(sliderByName(page, 'Saturation')), 0)
  await input.setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.deepEqual(await previewPixels(page), combined)
})

test('Healing keeps its donor outside Crop and Red-Eye changes each pupil independently in the PNG', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 144
    canvas.height = 100
    const context = canvas.getContext('2d')!
    context.fillStyle = '#bc8c78'
    context.fillRect(0, 0, 144, 100)
    for (let x = 0; x < 144; x++) {
      const base = x < 48 ? 88 : 138
      const level = base + (x % 4 < 2 ? 0 : 40)
      context.fillStyle = `rgb(${level},${level},${level})`
      context.fillRect(x, 0, 1, 50)
    }
    context.fillStyle = '#202020'
    context.fillRect(67, 21, 6, 5)
    for (const x of [37, 101]) {
      context.fillStyle = '#3c3128'
      context.fillRect(x - 9, 64, 19, 20)
      context.fillStyle = '#cc262a'
      context.fillRect(x - 4, 69, 9, 9)
      context.fillStyle = '#fff'
      context.fillRect(x - 2, 70, 2, 2)
    }
    context.fillStyle = '#d42a2a'
    context.fillRect(65, 70, 9, 9)
    return canvas.toDataURL().split(',')[1]!
  })
  const input = page.locator('input[type=file]')
  await input.setInputFiles({ name: 'retouch-areas.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })
  await page.getByRole('img', { name: 'retouch-areas.png' }).waitFor()
  const original = await previewPixels(page)
  await page.keyboard.press('b')
  await button(page, 'Healing').click()
  await button(page, 'Set Source').click()
  const donor = await canvasPoint(page, 28, 23)
  await page.mouse.click(donor.x, donor.y)
  await dragImage(page, [68, 23], [72, 23])
  const repaired = await previewPixels(page)
  const repairedLow = pixel(repaired, 144, 68, 23)[0]!
  const repairedHigh = pixel(repaired, 144, 70, 23)[0]!
  assert.ok(repairedLow > 115 && repairedLow < 160, 'healing matches the brighter target background')
  assert.ok(repairedHigh - repairedLow > 20, 'healing brings back the stripe texture')
  assert.deepEqual(pixel(repaired, 144, 70, 23).slice(1), [repairedHigh, repairedHigh, 255])
  assert.deepEqual(pixel(repaired, 144, 28, 23), pixel(original, 144, 28, 23), 'the donor is untouched')
  assert.deepEqual(pixel(repaired, 144, 91, 23), pixel(original, 144, 91, 23), 'the brush stays local')
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), original)
  await button(page, 'Redo').click()
  assert.deepEqual(await previewPixels(page), repaired)

  await button(page, 'Red-Eye').click()
  await dragImage(page, [31, 67], [44, 80])
  const correctedFirst = await previewPixels(page)
  assert.ok(pixel(correctedFirst, 144, 37, 73)[0]! < 110, 'red dominance is reduced in the selected pupil')
  assert.deepEqual(pixel(correctedFirst, 144, 35, 70), [255, 255, 255, 255])
  assert.deepEqual(pixel(correctedFirst, 144, 101, 73), [204, 38, 42, 255])
  assert.deepEqual(pixel(correctedFirst, 144, 48, 73), [188, 140, 120, 255])
  assert.deepEqual(pixel(correctedFirst, 144, 69, 73), [212, 42, 42, 255])
  await button(page, 'New mask').click()
  await dragImage(page, [95, 67], [108, 80])
  const correctedBoth = await previewPixels(page)
  assert.deepEqual(pixel(correctedBoth, 144, 101, 73), pixel(correctedFirst, 144, 37, 73))
  await sliderByName(page, 'Strength').press('Home')
  assert.deepEqual(await previewPixels(page), correctedFirst)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), correctedBoth)
  await button(page, 'Delete mask').click()
  assert.deepEqual(await previewPixels(page), correctedFirst)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), correctedBoth)

  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await button(page, 'Move crop').press('Shift+ArrowRight')
  await page.keyboard.press('b')
  const cropped = cropColumns(correctedBoth, 144, 100, 32, 132)
  assert.deepEqual(await previewPixels(page), cropped)
  const file = await download(page)
  await input.setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.deepEqual(await previewPixels(page), cropped)
})

test('Narrowing Healing to a transparent donor preserves pixels and Redo and asks for a new source', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const source = await retouchGrid(page)
  await page.locator('input[type=file]').setInputFiles(source)
  await page.getByRole('img', { name: source.name }).waitFor()
  const original = await previewPixels(page)
  await page.keyboard.press('b')
  await button(page, 'Adjustment Brush').click()
  await sliderByName(page, 'Exposure').press('PageDown')
  await dragImage(page, [42, 27], [52, 27])
  assert.notDeepEqual(await previewPixels(page), original)
  await button(page, 'Undo').click()
  assert.ok(await button(page, 'Redo').isEnabled())

  await button(page, 'Healing').click()
  const setSource = button(page, 'Set Source')
  await setSource.click()
  const transparent = await canvasPoint(page, 101, 51)
  await page.mouse.click(transparent.x, transparent.y)
  assert.equal(await setSource.getAttribute('aria-pressed'), 'false', 'the original wide brush reaches its translucent neighbor')
  await sliderByName(page, 'Brush Size').press('Home')
  const blemish = await canvasPoint(page, 58, 27)
  await page.mouse.click(blemish.x, blemish.y)
  await page.getByText('That area is transparent. Choose another source.', { exact: true }).waitFor()
  assert.equal(await setSource.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await previewPixels(page), original)
  assert.ok(await button(page, 'Undo').isDisabled())
  assert.ok(await button(page, 'Redo').isEnabled())
  await page.keyboard.press('Escape')
  assert.equal(await setSource.getAttribute('aria-pressed'), 'false')
})

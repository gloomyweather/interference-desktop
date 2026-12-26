import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, download, pngPoints, sliderByName, workspace } from './browser.ts'

async function stepImage(page: Page, width: number, height: number, axis: 'x' | 'y' = 'y') {
  const png = await page.evaluate(({ width, height, axis }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    const pixels = context.createImageData(width, height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x)
        const gray = (axis === 'x' ? x : y) < 256 ? 80 : 160
        pixels.data.set([gray, gray, gray, x < width / 2 ? 255 : x === width - 1 ? 0 : 128], i)
      }
    }
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  }, { width, height, axis })
  return { name: 'step.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64') }
}

async function snapshot(page: Page) {
  await page.locator('main[aria-busy=false]').waitFor()
  return page.locator('canvas').evaluate(el => (el as HTMLCanvasElement).toDataURL())
}

async function openPng(page: Page, png: Awaited<ReturnType<typeof download>>) {
  await page.locator('input[type=file]').setInputFiles(png)
  await page.getByRole('img', { name: png.name }).waitFor()
}

test('Global Blur softens an alpha silhouette without introducing a dark fringe', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 96
    const context = canvas.getContext('2d')!
    context.fillStyle = '#ff8000'
    context.fillRect(24, 24, 48, 48)
    return canvas.toDataURL()
  })
  await page.locator('input[type=file]').setInputFiles({
    name: 'silhouette.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  await sliderByName(page, 'Blur').press('End')
  const displayed = await snapshot(page)
  const output = await download(page)
  const { pixels } = await pngPoints(page, output, [[23, 48], [24, 48], [48, 48], [0, 0]])
  assert.ok(pixels[0]![3]! > 0 && pixels[0]![3]! < pixels[1]![3]!)
  assert.ok(pixels[1]![3]! < 255)
  assert.equal(pixels[0]![0], 255)
  assert.equal(pixels[1]![0], 255)
  assert.deepEqual(pixels[2], [255, 128, 0, 255])
  assert.deepEqual(pixels[3], [0, 0, 0, 0])
  await openPng(page, output)
  assert.equal(await snapshot(page), displayed)
})

test('Reduced preview retains Bloom and Halation from subpixel highlights', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 5120
    canvas.height = 128
    const context = canvas.getContext('2d')!
    const pixels = context.createImageData(canvas.width, canvas.height)
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const i = (y * canvas.width + x) * 4
        const channel = x % 2 === 0 && y % 2 === 0 ? 255 : 0
        pixels.data.set([channel, channel, channel, 255], i)
      }
    }
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  })
  const fixture = { name: 'subpixel-lights.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64') }
  for (const effect of ['Bloom', 'Halation']) {
    await page.locator('input[type=file]').setInputFiles(fixture)
    await page.getByRole('img', { name: fixture.name }).waitFor()
    const original = await snapshot(page)
    const slider = sliderByName(page, effect)
    await slider.press('End')
    const strongest = await snapshot(page)
    await slider.press('PageDown')
    await snapshot(page)
    await slider.press('PageDown')
    const enhanced = await snapshot(page)
    assert.notEqual(enhanced, original)
    assert.notEqual(enhanced, strongest)
    assert.equal(await page.locator('canvas').getAttribute('width'), '2560')
    await openPng(page, await download(page))
    assert.equal(await snapshot(page), enhanced)
  }
})

test('Clarity expands local texture on a ramp without changing flat fields or alpha', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 96
    const context = canvas.getContext('2d')!
    const pixels = context.createImageData(canvas.width, canvas.height)
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const gray = y < 24 ? 100 : Math.min(196, 60 + x) + (x % 2 ? 8 : -8)
        const i = (y * canvas.width + x) * 4
        pixels.data.set([gray, gray, gray, y < 72 ? 255 : 128], i)
      }
    }
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  })
  await page.locator('input[type=file]').setInputFiles({
    name: 'texture.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  const points: [number, number][] = [[70, 10], [70, 40], [71, 40], [70, 90]]
  const before = await pngPoints(page, await download(page), points)
  await sliderByName(page, 'Clarity / Structure').press('End')
  const enhanced = await snapshot(page)
  const file = await download(page)
  const after = await pngPoints(page, file, points)
  assert.deepEqual(after.pixels[0], before.pixels[0])
  assert.ok(after.pixels[1]![0]! < before.pixels[1]![0]!)
  assert.ok(after.pixels[2]![0]! > before.pixels[2]![0]!)
  assert.equal(after.pixels[3]![3], 128)
  await openPng(page, file)
  assert.equal(await snapshot(page), enhanced)
})

test('Noise Reduction smooths noise, Blur softens edges and Grain repeats after Undo', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 512
    const context = canvas.getContext('2d')!
    const pixels = context.createImageData(canvas.width, canvas.height)
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const gray = y < 256 ? 88 : 168
        const level = gray + (x < 480 ? (x % 2 ? 8 : -8) : 0)
        const i = (y * canvas.width + x) * 4
        pixels.data.set([level, level, level, x < 640 ? 255 : 128], i)
      }
    }
    context.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  })
  await page.locator('input[type=file]').setInputFiles({
    name: 'noise.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  const points: [number, number][] = [[50, 20], [51, 20], [510, 255], [510, 256], [800, 360]]
  const read = async () => (await pngPoints(page, await download(page), points)).pixels
  await sliderByName(page, 'Noise Reduction').press('End')
  const filtered = await read()
  assert.ok(filtered[0]![0]! > 80 && filtered[1]![0]! < 96)
  assert.ok(filtered[2]![0]! <= 89 && filtered[3]![0]! >= 167)
  await sliderByName(page, 'Blur').press('End')
  const blurred = await read()
  assert.ok(blurred[2]![0]! > 100 && blurred[3]![0]! < 156)
  assert.equal(blurred[4]![3], 128)
  const smooth = await snapshot(page)
  await sliderByName(page, 'Grain').press('End')
  const grain = await snapshot(page)
  assert.notEqual(grain, smooth)
  await button(page, 'Undo').click()
  assert.equal(await snapshot(page), smooth)
  await button(page, 'Redo').click()
  assert.equal(await snapshot(page), grain)
  await openPng(page, await download(page))
  assert.equal(await snapshot(page), grain)
})

test('Optical effects tint highlights, shift channels and follow the cropped frame', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = 512
    const context = canvas.getContext('2d')!
    context.fillStyle = '#303030'
    context.fillRect(0, 0, 1024, 512)
    context.fillStyle = '#888888'
    context.fillRect(800, 0, 224, 512)
    context.fillStyle = 'white'
    context.fillRect(480, 236, 32, 40)
    context.clearRect(859, 0, 165, 512)
    context.fillStyle = '#88888880'
    context.fillRect(859, 0, 165, 512)
    return canvas.toDataURL()
  })
  await page.locator('input[type=file]').setInputFiles({
    name: 'lights.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1]!, 'base64'),
  })
  const points: [number, number][] = [[515, 256], [600, 256], [795, 100], [1000, 0], [0, 0]]
  const read = async () => (await pngPoints(page, await download(page), points)).pixels
  await sliderByName(page, 'Halation').press('End')
  const halation = await read()
  assert.ok(halation[0]![0]! > halation[0]![1]! && halation[0]![1]! >= halation[0]![2]!)
  assert.deepEqual(halation[1], [48, 48, 48, 255])
  await button(page, 'Reset Halation').press('Enter')
  await sliderByName(page, 'Bloom').press('End')
  const bloom = await read()
  assert.ok(bloom[0]![0]! > 48 && bloom[0]![0] === bloom[0]![2])
  assert.deepEqual(bloom[1], [48, 48, 48, 255])
  await sliderByName(page, 'Chromatic Aberration').press('End')
  const shifted = await read()
  assert.ok(shifted[2]![2]! > shifted[2]![0]! && shifted[2]![1] === 48)
  assert.equal(shifted[3]![3], 128)
  const vignette = sliderByName(page, 'Vignette')
  await vignette.press('Home')
  const dark = await read()
  assert.ok(dark[4]![0]! < 48)
  assert.deepEqual(dark[1], shifted[1])
  await vignette.press('End')
  const light = await read()
  assert.ok(light[4]![0]! > 48)
  await sliderByName(page, 'Halation').press('End')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  const move = button(page, 'Move crop')
  await move.press('ArrowRight')
  await button(page, 'Adjust').click()
  const cropped = await snapshot(page)
  const graph = page.locator('.histogram path')
  const histogram = await graph.getAttribute('d')
  await openPng(page, await download(page))
  assert.equal(await snapshot(page), cropped)
  assert.equal(await graph.getAttribute('d'), histogram)
})

for (const width of [64, 1024]) {
  test(`Sharpness preserves alpha and crosses strip boundaries in preview and PNG (${width} × 512)`, async t => {
    const page = await workspace(t, '/interference/', 1024, 640)
    // At 1024 × 512 this places the preview Worker split on the PNG strip split.
    await page.evaluate(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 3 }))
    const input = page.locator('input[type=file]')
    const fixture = await stepImage(page, width, 512)
    await input.setInputFiles(fixture)
    const sharpness = sliderByName(page, 'Sharpness')
    assert.equal(await sharpness.getAttribute('aria-valuenow'), '0')
    const original = await snapshot(page)
    assert.equal(original.split(',')[1], fixture.buffer.toString('base64'))
    await openPng(page, await download(page))
    assert.equal(await snapshot(page), original)

    await sharpness.scrollIntoViewIfNeeded()
    const track = await sharpness.boundingBox()
    assert.ok(track)
    const y = track.y + track.height / 2
    await page.mouse.move(track.x + track.width / 2, y)
    await page.mouse.down()
    const halfway = await snapshot(page)
    assert.notEqual(halfway, original)
    await page.mouse.move(track.x + track.width + 4, y)
    const enhanced = await snapshot(page)
    assert.notEqual(enhanced, halfway)
    assert.equal(await sharpness.getAttribute('aria-valuetext'), '100%')
    const histogram = await page.locator('.histogram path').getAttribute('d')
    assert.match(histogram!, / 60\.5,/)
    await page.mouse.up()
    assert.equal(await snapshot(page), enhanced)
    await button(page, 'Undo').click()
    assert.equal(await snapshot(page), original)
    assert.ok(await button(page, 'Undo').isDisabled())
    await button(page, 'Redo').click()
    assert.equal(await snapshot(page), enhanced)
    await sharpness.focus()
    await page.keyboard.down('Home')
    assert.equal(await snapshot(page), original)
    await page.keyboard.press('Escape')
    await page.keyboard.up('Home')
    assert.equal(await snapshot(page), enhanced)

    const png = await download(page)
    const edge: [number, number][] = [[4, 254], [4, 255], [4, 256], [4, 257],
      [width - 2, 255], [width - 2, 256], [width - 1, 255]]
    const result = await pngPoints(page, png, edge)
    assert.deepEqual(result, { width, height: 512, pixels: [
      [80, 80, 80, 255], [60, 60, 60, 255], [180, 180, 180, 255], [160, 160, 160, 255],
      [70, 70, 70, 128], [169, 169, 169, 128], [0, 0, 0, 0],
    ] })
    await button(page, 'Reset Sharpness').dblclick()
    assert.equal(await snapshot(page), original)
    await openPng(page, png)
    assert.equal(await snapshot(page), enhanced)
    assert.equal(await page.locator('.histogram path').getAttribute('d'), histogram)
  })
}

test('Sharpness follows colour correction and preserves edge detail through crop and projection', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await page.locator('input[type=file]').setInputFiles(await stepImage(page, 1024, 512, 'x'))
  await sliderByName(page, 'Exposure').press('PageDown')
  const exposed = await snapshot(page)
  const sharpness = sliderByName(page, 'Sharpness')
  await sharpness.press('End')
  await button(page, 'Reset Sharpness').dblclick()
  assert.equal(await snapshot(page), exposed)
  assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '-1')
  await sharpness.press('End')
  await button(page, 'Crop & Transform').click()
  await button(page, '1:1').click()
  await button(page, 'Adjust').click()
  // The left pixel uses its neighbour just outside the centred crop.
  const cropPng = await download(page)
  assert.deepEqual(await pngPoints(page, cropPng, [[0, 4], [1, 4]]), {
    width: 512, height: 512, pixels: [[131, 131, 131, 255], [116, 116, 116, 255]],
  })

  await button(page, 'Crop & Transform').click()
  await button(page, 'Rotate 90° clockwise').click()
  await sliderByName(page, 'Straighten').press('PageUp')
  await sliderByName(page, 'Vertical perspective').press('PageDown')
  await button(page, 'Adjust').click()
  const projected = await snapshot(page)
  const histogram = await page.locator('.histogram path').getAttribute('d')
  await openPng(page, await download(page))
  assert.equal(await snapshot(page), projected)
  assert.equal(await page.locator('.histogram path').getAttribute('d'), histogram)
})

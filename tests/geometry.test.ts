import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, download, frame, openImage, pauseNextWorker, pngPoints, previewPixels, sliderByName, workspace } from './browser.ts'
import { gridImage, testImage } from './images.ts'

async function corners(page: Page, width: number, height: number) {
  await page.getByRole('banner').getByText(`${width} × ${height}`).waitFor()
  await page.locator('main[aria-busy=false]').waitFor()
  await page.waitForFunction(([w, h]) => {
    const canvas = document.querySelector('canvas')!
    return canvas.width === w && canvas.height === h
  }, [width, height])
  return page.locator('canvas').evaluate(el => {
    const canvas = el as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const points = [[0, 0], [canvas.width - 1, 0], [0, canvas.height - 1], [canvas.width - 1, canvas.height - 1]] as const
    return points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data])
  })
}

test('Rotate 90° turns the grid clockwise in preview and PNG, Undo restores the original', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input')
  await input.setInputFiles(await gridImage(page))
  const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255], yellow = [255, 255, 0, 255]
  assert.deepEqual(await corners(page, 96, 64), [red, green, blue, yellow])
  const crop = button(page, 'Crop & Transform')
  assert.ok(await crop.isEnabled())
  await crop.click()
  await button(page, 'Rotate 90° clockwise').click()
  assert.deepEqual(await corners(page, 64, 96), [blue, red, yellow, green])
  const rotated = await download(page)
  await button(page, 'Undo').click()
  assert.deepEqual(await corners(page, 96, 64), [red, green, blue, yellow])
  assert.ok(await button(page, 'Undo').isDisabled())
  await input.setInputFiles(rotated)
  await page.getByRole('img', { name: rotated.name }).waitFor()
  assert.deepEqual(await corners(page, 64, 96), [blue, red, yellow, green])
})

test('Flips use screen axes after rotation and Before shows the oriented original', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await page.locator('input').setInputFiles(await gridImage(page))
  const [red, green, blue, yellow] = await corners(page, 96, 64)
  await page.keyboard.press('c')
  assert.ok(await page.getByRole('tablist').isHidden())
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, 'Flip horizontal').click()
  assert.deepEqual(await corners(page, 64, 96), [red, blue, green, yellow])
  await button(page, 'Flip vertical').click()
  assert.deepEqual(await corners(page, 64, 96), [green, yellow, red, blue])
  await button(page, 'Before / After').focus()
  await page.keyboard.down('Space')
  assert.deepEqual(await corners(page, 96, 64), [red, green, blue, yellow])
  await page.keyboard.up('Space')
  await page.keyboard.press('a')
  assert.ok(await page.getByRole('tablist').isVisible())
  assert.deepEqual(await corners(page, 64, 96), [green, yellow, red, blue])
})

// Sample the next rendering opportunity after each real mouse move. Waiting
// for the expected position would also pass when the overlay trails by a frame.
async function moveAndMeasure(page: Page, name: string, x: number, y: number) {
  const position = await button(page, name).evaluateHandle(element => {
    const result = new Promise<{ x: number, y: number }>(resolve => {
      window.addEventListener('pointermove', () => requestAnimationFrame(() => {
        const { x, y } = element.getBoundingClientRect()
        resolve({ x, y })
      }), { once: true, capture: true })
    })
    return () => result
  })
  await page.mouse.move(x, y)
  return position.evaluate(read => read())
}

test('A magnified crop follows single screen pixels during a drag and snaps once on release', async t => {
  const page = await openImage(t, 80, 40)
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  const selection = button(page, 'Move crop')
  const start = (await selection.boundingBox())!
  const x = start.x + start.width / 2, y = start.y + start.height / 2
  assert.equal(start.width, 320)
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let dx = 1; dx <= 10; dx++) {
    const box = await moveAndMeasure(page, 'Move crop', x + dx, y)
    assert.ok(Math.abs(box.x - start.x - dx) < 0.05, `step ${dx} moved ${box.x - start.x}px`)
  }
  await page.mouse.up()
  assert.equal((await selection.boundingBox())!.x, start.x + 8)
  const file = await download(page)
  await page.keyboard.press('Control+z')
  assert.equal((await selection.boundingBox())!.x, start.x)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 15, y)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal((await selection.boundingBox())!.x, start.x)
  await page.keyboard.press('Control+Shift+z')
  assert.equal((await selection.boundingBox())!.x, start.x + 8)
  await page.locator('input').setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  const pixels = await previewPixels(page)
  assert.equal(pixels.length, 40 * 40 * 4)
  assert.equal(pixels[18 * 4], 255)
  assert.equal(pixels[19 * 4], 80)
  assert.equal(pixels[39 * 4 + 3], 0)
})

test('A magnified corner follows the pointer in Free and along the locked diagonal', async t => {
  const page = await openImage(t, 80, 40)
  await page.keyboard.press('c')
  for (const aspect of ['1:1', 'Free']) {
    await button(page, aspect).click()
    const handle = button(page, 'Resize crop bottom right')
    const box = (await handle.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    const next = await moveAndMeasure(page, 'Resize crop bottom right', x - 3, y - 3)
    assert.ok(Math.abs(next.x - box.x + 3) < 0.05 && Math.abs(next.y - box.y + 3) < 0.05)
    await page.mouse.up()
    assert.deepEqual(await handle.boundingBox(), box)
  }
})

test('A fast out-and-back crop movement within one frame leaves no edit', async t => {
  const page = await openImage(t, 640, 320)
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  const selection = button(page, 'Move crop')
  const start = (await selection.boundingBox())!
  const x = start.x + start.width / 2, y = start.y + start.height / 2
  await page.mouse.move(x, y)
  const pointer = await selection.evaluateHandle(el => {
    let id: number
    el.addEventListener('pointerdown', e => { id = (e as PointerEvent).pointerId }, { once: true })
    return () => id
  })
  await page.mouse.down()
  await selection.evaluate((el, { x, y, pointerId }) => {
    for (const clientX of [x + 20, x]) {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId, clientX, clientY: y, buttons: 1 }))
    }
  }, { x, y, pointerId: await pointer.evaluate(read => read()) })
  await page.mouse.up()
  assert.deepEqual(await selection.boundingBox(), start)
  await page.keyboard.press('Control+z')
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('Moving the crop while projection is pending does not restart the calculation on each move', async t => {
  const page = await openImage(t, 1600, 800)
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await page.locator('main[aria-busy=false]').waitFor()
  const box = (await button(page, 'Move crop').boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  const worker = await pauseNextWorker(page)
  await page.getByRole('slider', { name: 'Straighten' }).press('PageUp')
  await worker.waitForPost()
  const pending = await worker.stats()
  await page.mouse.down()
  await page.mouse.move(x + 24, y, { steps: 6 })
  assert.deepEqual(await worker.stats(), pending)
  await worker.resume()
  await page.mouse.up()
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await page.locator('canvas').getAttribute('width'), '1600')
  assert.equal((await button(page, 'Move crop').boundingBox())!.x, box.x + 24)
})

test('Re-entering Crop waits for the full frame before a crop can move', async t => {
  const page = await openImage(t, 2000, 1000)
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  await page.keyboard.press('a')
  await sliderByName(page, 'Brightness').press('PageDown')
  const ready = () => page.locator('main[aria-busy=false]').waitFor()
  await ready()
  await frame(page, 247)

  const canvas = page.locator('main canvas')
  const worker = await pauseNextWorker(page)
  await page.keyboard.press('c')
  await worker.waitForPost()
  assert.equal(await canvas.getAttribute('width'), '1000')
  assert.equal(await page.getByRole('main').getAttribute('aria-busy'), 'true')
  assert.ok(await page.getByRole('group', { name: 'Crop frame' }).isHidden(),
    'the crop overlay is present over the previous square preview')

  await worker.resume()
  assert.equal(await worker.waitForOutcome(), 'message')
  await ready()
  assert.equal(await canvas.getAttribute('width'), '2000')
  const selection = button(page, 'Move crop')
  const start = (await selection.boundingBox())!
  const full = (await canvas.boundingBox())!
  assert.ok(Math.abs(start.x - full.x - full.width / 4) < 0.05)
  assert.ok(Math.abs(start.width - full.width / 2) < 0.05)

  const x = start.x + start.width / 2, y = start.y + start.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (const dx of [1, 60]) {
    const position = await moveAndMeasure(page, 'Move crop', x + dx, y)
    assert.ok(Math.abs(position.x - start.x - dx) < 0.05, `step ${dx} moved ${position.x - start.x}px`)
    assert.equal(position.y, start.y)
  }
  await page.mouse.up()
  await ready()
  // The committed offset rounds once in source pixels. The white half ends at x = 1000.
  const offset = Math.round(60 * 2000 / full.width)
  assert.ok(Math.abs((await selection.boundingBox())!.x - start.x - offset * full.width / 2000) < 0.05)
  const edge = 1000 - 500 - offset
  const file = await download(page)
  assert.deepEqual(await pngPoints(page, file, [[edge - 1, 500], [edge, 500]]), {
    width: 1000, height: 1000, pixels: [[247, 247, 247, 255], [76, 76, 76, 128]],
  })
})

function trackCanvasWork(page: Page) {
  return page.evaluateHandle(() => {
    const ctx = CanvasRenderingContext2D.prototype
    const work = { read: 0, written: 0 }
    ctx.getImageData = new Proxy(ctx.getImageData, {
      apply(target, receiver, args) {
        work.read += args[2] * args[3]
        return Reflect.apply(target, receiver, args)
      },
    })
    ctx.putImageData = new Proxy(ctx.putImageData, {
      apply(target, receiver, args) {
        work.written += args[0].width * args[0].height
        return Reflect.apply(target, receiver, args)
      },
    })
    return work
  })
}

test('The first Free resize uses the original preview and histogram from the first movement', async t => {
  const page = await openImage(t, 1280, 640)
  await page.keyboard.press('c')
  const graph = page.locator('.histogram path')
  const original = await graph.getAttribute('d')
  const handle = button(page, 'Resize crop top left')
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  const work = await trackCanvasWork(page)
  await page.mouse.move(x + 24, y + 30, { steps: 6 })
  await page.mouse.move(x + 16, y + 12, { steps: 4 })
  await page.mouse.up()
  await page.locator('main[aria-busy=false]').waitFor()
  const resized = await graph.getAttribute('d')
  assert.notEqual(resized, original)
  const cost = await work.jsonValue()
  assert.equal(cost.written, 0)
  assert.ok(cost.read < 1280 * 640 / 4, `read ${cost.read} pixels`)
  await page.keyboard.press('a')
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await graph.getAttribute('d'), resized)
  await page.keyboard.press('Control+z')
  assert.equal(await graph.getAttribute('d'), original)
})

for (const [parameter, key, white] of [['Exposure', 'PageDown', 188], ['Brightness', 'Home', 175]] as const) {
  test(`Crop with ${parameter} updates live luminance without rewriting the photo`, async t => {
    const page = await openImage(t, 1280, 640)
    await sliderByName(page, parameter).press(key)
    await frame(page, white)
    await page.keyboard.press('c')
    await button(page, '1:1').click()
    await page.locator('main[aria-busy=false]').waitFor()
    await frame(page, white)
    const graph = page.locator('.histogram path')
    const original = await graph.getAttribute('d')
    const selection = button(page, 'Move crop')
    const box = (await selection.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    const work = await trackCanvasWork(page)
    await page.mouse.move(x - 16, y, { steps: 8 })
    await page.locator('main[aria-busy=false]').waitFor()
    const moved = await graph.getAttribute('d')
    assert.notEqual(moved, original)
    await page.mouse.up()
    await page.locator('main[aria-busy=false]').waitFor()
    const cost = await work.jsonValue()
    assert.equal(cost.written, 0)
    assert.ok(cost.read < 640 * 640, `read ${cost.read} pixels`)
    await page.keyboard.press('a')
    await page.locator('main[aria-busy=false]').waitFor()
    assert.equal(await graph.getAttribute('d'), moved)
    await frame(page, white)
  })
}

test('Moving a crop changes the histogram. Panning inside it and holding Before leave the crop intact', async t => {
  const page = await openImage(t, 640, 320)
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  const selection = button(page, 'Move crop')
  const graph = page.locator('.histogram path')
  const box = (await selection.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 160, y, { steps: 3 })
  await page.mouse.up()
  await page.locator('main[aria-busy=false]').waitFor()
  const left = await graph.getAttribute('d')
  assert.match(left!, / 80.5,44 /)
  await button(page, 'Zoom in').click()
  const zoomed = (await selection.boundingBox())!
  await page.mouse.move(x - 160, y)
  await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(x - 120, y)
  await page.mouse.up()
  await page.keyboard.up('Alt')
  assert.equal((await selection.boundingBox())!.x, zoomed.x + 40)
  await button(page, 'Before / After').focus()
  await page.keyboard.down('Space')
  assert.ok(await selection.isHidden())
  assert.notEqual(await graph.getAttribute('d'), left)
  await page.keyboard.up('Space')
  assert.equal(await graph.getAttribute('d'), left)
  await page.keyboard.press('Control+z')
  assert.equal((await selection.boundingBox())!.x, zoomed.x + 240)
  await page.keyboard.press('Control+z')
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('A zoomed crop follows flips and rotation, exports only selected pixels and remains adjustable', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input')
  await input.setInputFiles(await gridImage(page, 640, 400))
  await button(page, 'Crop & Transform').click()
  await button(page, 'Zoom in').click()
  await page.getByRole('img', { name: 'grid.png' }).press('ArrowRight')
  await page.getByRole('img', { name: 'grid.png' }).press('ArrowRight')
  const handle = button(page, 'Resize crop bottom right')
  assert.ok(await handle.isVisible())
  await handle.hover()
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.down()
  await page.mouse.move(x - 200, y - 100, { steps: 4 })
  await page.mouse.up()
  await page.getByRole('banner').getByText('480 × 320').waitFor()
  await page.keyboard.press('Control+z')
  assert.ok(await button(page, 'Undo').isDisabled())
  await page.keyboard.press('Control+Shift+z')
  await button(page, 'Flip horizontal').click()
  await button(page, 'Rotate 90° clockwise').click()
  await page.getByRole('banner').getByText('320 × 480').waitFor()
  const file = await download(page)
  await page.keyboard.press('a')
  const grey = [136, 136, 136, 255], red = [255, 0, 0, 255]
  const expected = [grey, grey, grey, red]
  assert.deepEqual(await corners(page, 320, 480), expected)
  await page.keyboard.press('c')
  await button(page, 'Reset crop').click()
  await page.getByRole('banner').getByText('400 × 640').waitFor()
  await input.setInputFiles(file)
  await page.getByRole('img', { name: file.name }).waitFor()
  assert.deepEqual(await corners(page, 320, 480), expected)
})

test('Straighten and both perspective axes affect pixels. Cropped PNG matches Adjust without guides', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const input = page.locator('input')
  await input.setInputFiles(await gridImage(page))
  await sliderByName(page, 'Exposure').press('PageDown')
  await page.keyboard.press('c')
  const original = await previewPixels(page)
  let last = original
  for (const name of ['Straighten', 'Vertical perspective', 'Horizontal perspective']) {
    const slider = page.getByRole('slider', { name })
    assert.ok(await slider.isVisible(), name)
    await slider.press('PageUp')
    const changed = await previewPixels(page)
    assert.notDeepEqual(changed, last, name)
    assert.ok(changed.every((v, i) => i % 4 !== 3 || v === 255))
    await button(page, 'Reset ' + name).dblclick()
    assert.deepEqual(await previewPixels(page), last)
    await page.keyboard.press('Control+z')
    last = changed
  }
  await button(page, '4:5').click()
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, 'Flip vertical').click()
  await button(page, 'Move crop').press('Shift+ArrowUp')
  const copy = await download(page)
  await page.keyboard.press('a')
  const edited = await previewPixels(page)
  assert.equal(edited.length, 64 * 51 * 4)
  await input.setInputFiles(copy)
  await page.getByRole('img', { name: copy.name }).waitFor()
  assert.deepEqual(await previewPixels(page), edited)
})

test('EXIF orientation precedes a quarter turn, crop and Exposure', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input')
  await input.setInputFiles(await testImage(page, 'portrait.jpg'))
  await sliderByName(page, 'Exposure').press('PageDown')
  await page.keyboard.press('c')
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, '1:1').click()
  const copy = await download(page)
  await page.keyboard.press('a')
  const dark = [0, 0, 0, 255], light = [188, 188, 188, 255]
  assert.deepEqual(await corners(page, 32, 32), [dark, light, dark, light])
  await input.setInputFiles(copy)
  await page.getByRole('img', { name: copy.name }).waitFor()
  assert.deepEqual(await corners(page, 32, 32), [dark, light, dark, light])
})

test('A one-pixel crop on a reduced preview preserves a single-pixel marker in full-size PNG', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  await page.locator('input').setInputFiles(await testImage(page, 'detail.png', { width: 3200, height: 1600, marker: true }))
  await button(page, 'Crop & Transform').click()
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, 'Resize crop top').press('ArrowDown')
  await page.getByRole('banner').getByText('1600 × 3199').waitFor()
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await page.locator('canvas').getAttribute('height'), '2560')
  const file = await download(page)
  const result = await pngPoints(page, file, [[1599, 0], [1599, 1], [0, 1999], [0, 3198]])
  assert.deepEqual(result, {
    width: 1600, height: 3199, pixels: [[255, 0, 0, 255], [255, 255, 255, 255], [80, 80, 80, 128], [0, 0, 0, 0]],
  })
})

test('The detailed worker preview matches a striped PNG export across translucent edges', async t => {
  const page = await openImage(t, 2240, 960)
  await sliderByName(page, 'Exposure').press('PageDown')
  await sliderByName(page, 'Brilliance').press('PageUp')
  await sliderByName(page, 'Warmth').press('PageDown')
  await sliderByName(page, 'Vibrance').press('End')
  await page.keyboard.press('c')
  await page.getByRole('slider', { name: 'Horizontal perspective' }).press('PageUp')
  await page.getByRole('slider', { name: 'Straighten' }).press('PageDown')
  await button(page, '16:9').click()
  await page.locator('main[aria-busy=false]').waitFor()
  const graph = page.locator('.histogram path')
  const initial = await graph.getAttribute('d')
  const box = (await button(page, 'Move crop').boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 32, y, { steps: 8 })
  await page.mouse.move(x - 24, y, { steps: 14 })
  await page.mouse.up()
  await page.locator('main[aria-busy=false]').waitFor()
  const moved = await graph.getAttribute('d')
  assert.notEqual(moved, initial)
  const snapshot = async () => {
    await page.locator('main[aria-busy=false]').waitFor()
    return page.locator('canvas').evaluate(el => (el as HTMLCanvasElement).toDataURL())
  }
  await page.keyboard.press('a')
  const edited = await snapshot()
  assert.equal(await graph.getAttribute('d'), moved)
  assert.equal(await page.locator('canvas').getAttribute('width'), '1707')
  await sliderByName(page, 'Tint').press('PageUp')
  assert.ok(await snapshot() !== edited)
  await page.keyboard.press('Control+z')
  assert.ok(await snapshot() === edited)
  assert.equal(await graph.getAttribute('d'), moved)
  const copy = await download(page)
  await page.locator('input').setInputFiles(copy)
  await page.getByRole('img', { name: copy.name }).waitFor()
  assert.ok(await snapshot() === edited, 'decoded RGBA differs from the preview')
  assert.equal(await graph.getAttribute('d'), moved)
})

test('Aspect presets constrain crop edits. Escape keeps Redo and switching tools keeps the frame', async t => {
  const page = await openImage(t, 480, 320)
  await sliderByName(page, 'Exposure').press('PageDown')
  await button(page, 'Light & Tone').click()
  await page.keyboard.press('c')
  const dimensions = (text: string) => page.getByRole('banner').getByText(text).waitFor()
  for (const [label, size] of [
    ['4:5', '256 × 320'], ['3:2', '480 × 320'], ['16:9', '480 × 270'], ['Original', '480 × 320'], ['1:1', '320 × 320'],
  ] as const) {
    const chip = button(page, label)
    assert.ok(await chip.isVisible(), label)
    await chip.click()
    assert.equal(await chip.getAttribute('aria-pressed'), 'true')
    await dimensions(size)
  }
  const handle = button(page, 'Resize crop left')
  await handle.press('Shift+ArrowRight')
  await dimensions('310 × 310')
  await page.keyboard.press('Control+z')
  await dimensions('320 × 320')
  await page.keyboard.down('ArrowRight')
  await dimensions('319 × 319')
  assert.ok(await button(page, 'Export').isDisabled())
  await page.keyboard.press('Escape')
  await page.keyboard.up('ArrowRight')
  await page.keyboard.press('Control+Shift+z')
  await dimensions('310 × 310')
  await button(page, 'Free').click()
  await handle.press('ArrowRight')
  await dimensions('309 × 310')
  await page.keyboard.press('a')
  assert.ok(await sliderByName(page, 'Exposure').isHidden())
  await button(page, 'Light & Tone').click()
  assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '-1')
  await page.keyboard.press('c')
  await dimensions('309 × 310')
  await page.locator('main[aria-busy=false]').waitFor()
  assert.ok(await handle.isVisible())
  await button(page, 'Revert').click()
  await dimensions('480 × 320')
  await button(page, 'Undo').click()
  await dimensions('309 × 310')
})

test('Rotating a large projected frame reshapes every strip, including the last row of the PNG', async t => {
  const page = await openImage(t, 1252, 673)
  await page.keyboard.press('c')
  await sliderByName(page, 'Straighten').press('PageDown')
  await page.locator('main[aria-busy=false]').waitFor()
  await button(page, 'Rotate 90° clockwise').click()
  await page.locator('main[aria-busy=false]').waitFor()
  assert.ok(await page.getByRole('alert').isHidden())
  const canvas = page.locator('canvas')
  assert.equal(await canvas.getAttribute('width'), '673')
  const snapshot = () => canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  const edited = await snapshot()
  const copy = await download(page)
  await page.locator('input').setInputFiles(copy)
  await page.getByRole('img', { name: copy.name }).waitFor()
  assert.ok(edited === await snapshot())
})

test('Large projections stay sharp during the gesture and cannot overwrite Undo or a new photo', async t => {
  const page = await openImage(t, 3200, 1600)
  await page.keyboard.press('c')
  const slider = page.getByRole('slider', { name: 'Straighten' })
  await slider.focus()
  await page.keyboard.down('PageUp')
  await page.locator('main[aria-busy=false]').waitFor()
  const canvas = page.locator('canvas')
  assert.equal(await canvas.getAttribute('width'), '2560')
  const held = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  await page.keyboard.up('PageUp')
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await canvas.getAttribute('width'), '2560')
  const projected = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  assert.ok(held === projected)
  await slider.press('PageDown')
  await frame(page, 255)
  const original = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  assert.notEqual(projected, original)
  await slider.press('PageUp')
  await page.keyboard.press('Control+z')
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL()), original)
  await slider.press('End')
  await page.locator('input').setInputFiles(await testImage(page, 'replacement.png'))
  await page.getByRole('img', { name: 'replacement.png' }).waitFor()
  assert.equal(await canvas.getAttribute('width'), '64')
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('Pan takes focus from the slider and Tab brings every zoomed crop handle into view', async t => {
  const page = await openImage(t, 3200, 1600)
  await button(page, 'Reset zoom to 100%').click()
  await sliderByName(page, 'Exposure').focus()
  await page.mouse.move(350, 240)
  await page.mouse.down()
  await page.mouse.move(410, 260)
  await page.mouse.up()
  await page.keyboard.press('ArrowRight')
  assert.ok(await button(page, 'Undo').isDisabled())
  await page.keyboard.press('c')
  await button(page, 'Move crop').focus()
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    const handle = page.locator(':focus')
    assert.match((await handle.getAttribute('aria-label'))!, /^Resize crop/)
    const box = (await handle.boundingBox())!
    assert.ok(box.x >= 44 && box.y >= 44 && box.x + box.width <= 740 && box.y + box.height <= 586, JSON.stringify(box))
  }
})

test('A preview failure during a crop drag cancels the draft and allows retry', async t => {
  const page = await openImage(t)
  await page.keyboard.press('c')
  const handle = button(page, 'Resize crop left')
  await handle.hover()
  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function () {
      HTMLCanvasElement.prototype.getContext = getContext
      return null
    }
  })
  await page.mouse.down()
  await page.mouse.move(260, 310)
  await page.getByRole('alert').waitFor()
  await page.mouse.up()
  await button(page, 'Retry preview').click()
  await handle.waitFor()
  assert.ok(await button(page, 'Export').isEnabled())
  assert.ok(await button(page, 'Undo').isDisabled())
  await handle.press('ArrowRight')
  await page.getByRole('banner').getByText('63 × 32').waitFor()
})

test('Crop accordions keep their state and shortcuts respect editable text and modal focus', async t => {
  const page = await openImage(t)
  const field = await page.evaluateHandle(() => document.body.appendChild(document.createElement('textarea')))
  await field.focus()
  await page.keyboard.press('c')
  assert.ok(await page.getByRole('tablist').isVisible())
  await field.evaluate(el => el.remove())
  await page.keyboard.press('c')
  await button(page, '1:1').click()
  const slider = page.getByRole('slider', { name: 'Straighten' })
  await slider.press('PageUp')
  const crop = button(page, 'Crop')
  assert.ok(await crop.isVisible())
  await crop.click()
  await button(page, 'Transform').click()
  await page.keyboard.press('a')
  await page.keyboard.press('c')
  assert.ok(await button(page, '1:1').isHidden())
  assert.ok(await slider.isHidden())
  await button(page, 'Export').click()
  await page.keyboard.press('a')
  await page.getByRole('dialog').getByText('32 × 32 px').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await crop.isVisible())
  await button(page, 'Transform').click()
  assert.equal(await slider.getAttribute('aria-valuetext'), '+5.0°')
})

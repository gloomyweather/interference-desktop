import assert from 'node:assert/strict'
import { test } from 'node:test'
import { button, frame, openImage, pauseNextWorker, sliderByName } from './browser.ts'

test('Successive Straighten arrow taps reuse the pending projection and keep separate Undo steps', async t => {
  const page = await openImage(t, 2000, 1000)
  const ready = () => page.locator('main[aria-busy=false]').waitFor()
  await page.keyboard.press('c')
  const slider = sliderByName(page, 'Straighten')
  await slider.press('PageDown')
  await ready()
  const pending = await pauseNextWorker(page)
  await slider.press('ArrowUp')
  await pending.waitForPost()
  const { posts } = await pending.stats()
  await slider.press('ArrowUp')
  await slider.press('ArrowUp')
  assert.equal((await pending.stats()).stops, 0)
  assert.equal((await pending.stats()).posts, posts)
  await pending.resume()
  await ready()
  assert.equal((await pending.stats()).posts, 2 * posts)
  assert.equal(await slider.getAttribute('aria-valuenow'), '-4.7')
  const canvas = page.locator('canvas')
  const snapshot = () => canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  const final = await snapshot()
  await page.keyboard.press('Control+z')
  await ready()
  assert.equal(await slider.getAttribute('aria-valuenow'), '-4.8')
  assert.ok(await snapshot() !== final)
  await page.keyboard.press('Control+Shift+z')
  await ready()
  assert.ok(await snapshot() === final)
})

test('A new gesture can start immediately after a drag returns to its starting point', async t => {
  const page = await openImage(t, 2000, 1000)
  const pending = await pauseNextWorker(page)
  const box = (await sliderByName(page, 'Brightness').boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 40, y)
  await pending.waitForPost()
  await page.mouse.move(x, y)
  await page.mouse.up()
  await sliderByName(page, 'Exposure').press('PageDown')
  await frame(page, 188)
  assert.equal((await pending.stats()).outcome, 'stopped')
  await page.keyboard.press('Control+z')
  await frame(page, 255)
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('Dragging through zero keeps the original sharp and reuses the running preview workers', async t => {
  const page = await openImage(t, 3200, 1600)
  const track = sliderByName(page, 'Brightness')
  const box = (await track.boundingBox())!
  const center = box.x + box.width / 2, y = box.y + box.height / 2
  const ready = () => page.locator('main[aria-busy=false]').waitFor()
  const canvas = page.locator('canvas')
  // Keep the first frame in flight until the pointer has crossed the neutral position.
  const pending = await pauseNextWorker(page)
  await page.mouse.move(center, y)
  await page.mouse.down()
  await page.mouse.move(center + 36, y)
  await pending.waitForPost()
  await page.mouse.move(center, y)
  await ready()
  assert.equal(await track.getAttribute('aria-valuenow'), '0')
  await frame(page, 255)
  await page.mouse.move(box.x, y)
  await pending.resume()
  await ready()
  await frame(page, 175)
  assert.equal(await canvas.getAttribute('width'), '2560')
  assert.equal((await pending.stats()).stops, 0)
  const held = await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL())
  await page.mouse.up()
  await ready()
  assert.ok(await canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL()) === held)
  await page.keyboard.press('Control+z')
  await frame(page, 255)
  assert.ok(await button(page, 'Undo').isDisabled())
})

test('A discarded preview error after crossing zero does not interrupt the next slider position', async t => {
  const page = await openImage(t, 3200, 1600)
  const track = sliderByName(page, 'Brightness')
  const box = (await track.boundingBox())!
  const center = box.x + box.width / 2, y = box.y + box.height / 2
  const pending = await pauseNextWorker(page)

  await page.mouse.move(center, y)
  await page.mouse.down()
  await page.mouse.move(center + 36, y)
  await pending.waitForPost()
  await page.mouse.move(center, y)
  await frame(page, 255)
  await page.mouse.move(box.x, y)
  await pending.fail()
  assert.equal(await pending.waitForOutcome(), 'error')
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
  await frame(page, 175)
  await page.mouse.up()
  assert.equal(await button(page, 'Export').getAttribute('aria-disabled'), 'false')
})

test('Highlights shows a thumb ring for Tab and arrows, including after a Shift drag', async t => {
  const page = await openImage(t)
  const slider = sliderByName(page, 'Highlights')
  const focusStyles = () => slider.evaluate(track => ({
    focused: document.activeElement === track,
    outline: getComputedStyle(track).outlineStyle,
    ring: getComputedStyle(track.querySelector('.thumb')!).outlineStyle,
  }))

  await button(page, 'Reset Highlights').focus()
  await page.keyboard.press('Tab')
  assert.deepEqual(await focusStyles(), { focused: true, outline: 'none', ring: 'solid' })

  const box = (await slider.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  const pointerFocus = { focused: true, outline: 'none', ring: 'none' }
  assert.deepEqual(await focusStyles(), pointerFocus)
  await page.keyboard.up('Shift')
  await page.mouse.move(x + 24, y)
  await page.keyboard.down('Shift')
  assert.deepEqual(await focusStyles(), pointerFocus)
  await page.mouse.up()
  assert.deepEqual(await focusStyles(), pointerFocus)
  await page.keyboard.up('Shift')
  await page.keyboard.press('Shift')
  assert.deepEqual(await focusStyles(), pointerFocus)

  const value = Number(await slider.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowRight')
  assert.equal(Number(await slider.getAttribute('aria-valuenow')), value + 1)
  assert.deepEqual(await focusStyles(), { focused: true, outline: 'none', ring: 'solid' })
})

test('Shift after a pointer click leaves controls unoutlined, and Tab reveals keyboard focus', async t => {
  const page = await openImage(t)
  const outline = () => page.locator(':focus').evaluate(el => getComputedStyle(el).outlineStyle)
  const stageOutline = () => page.locator('.stage').evaluate(el => getComputedStyle(el, '::after').content)

  await button(page, 'Reset Highlights').click()
  await page.keyboard.press('Shift')
  assert.equal(await outline(), 'none')
  await page.keyboard.press('Control+a')
  assert.equal(await outline(), 'none')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await page.locator(':focus .thumb').evaluate(el => getComputedStyle(el).outlineStyle), 'solid')

  await button(page, 'Crop & Transform').click({ modifiers: ['Shift'] })
  await page.keyboard.press('Shift')
  assert.equal(await outline(), 'none')
  await button(page, 'Move crop').click({ modifiers: ['Shift'] })
  await page.keyboard.press('Shift')
  assert.equal(await outline(), 'none')
  assert.equal(await stageOutline(), 'none')
  await page.keyboard.press('Tab')
  assert.match((await page.locator(':focus').getAttribute('aria-label'))!, /^Resize crop/)
  assert.equal(await outline(), 'solid')
  assert.notEqual(await stageOutline(), 'none')
})

test('Static interface text cannot be selected, while editable fields retain native selection', async t => {
  const page = await openImage(t)
  const highlights = button(page, 'Reset Highlights')
  const label = (await highlights.boundingBox())!
  const y = label.y + label.height / 2
  await page.mouse.move(label.x + 2, y)
  await page.mouse.down()
  await page.mouse.move(label.x + label.width - 2, y, { steps: 3 })
  await page.mouse.up()
  const selectedText = () => page.evaluate(() => getSelection()?.toString())
  assert.equal(await selectedText(), '')

  await button(page, 'Reset Shadows').click({ modifiers: ['Shift'] })
  assert.equal(await selectedText(), '')
  await page.keyboard.press('ControlOrMeta+a')
  assert.equal(await selectedText(), '')

  await page.evaluate(() => {
    const workspace = document.querySelector('.workspace')!
    const input = document.createElement('input')
    input.value = 'Editable input'
    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    editable.textContent = 'Editable text'
    workspace.append(input, editable)
  })
  const input = page.locator('input:not([type=file])')
  await input.press('ControlOrMeta+a')
  assert.equal(await input.evaluate(field => {
    const input = field as HTMLInputElement
    return input.value.slice(input.selectionStart!, input.selectionEnd!)
  }), 'Editable input')
  await page.locator('[contenteditable]').press('ControlOrMeta+a')
  assert.equal(await selectedText(), 'Editable text')
})

test('A grabbed thumb and fill move immediately between model steps and return on Escape or Undo', async t => {
  const page = await openImage(t)
  const slider = sliderByName(page, 'Highlights')
  const box = (await slider.boundingBox())!
  const center = box.x + box.width / 2
  const x = Math.round(center + 3)
  const y = box.y + box.height / 2
  const thumbX = () => slider.locator('.thumb').evaluate(thumb => {
    const { left, width } = thumb.getBoundingClientRect()
    return left + width / 2
  })
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.035,
    `expected ${actual} to be near ${expected}`)

  const pointer = await slider.evaluateHandle(track => {
    let id: number
    track.addEventListener('pointerdown', event => { id = (event as PointerEvent).pointerId }, { once: true })
    return () => id
  })
  await page.mouse.move(x, y)
  await page.mouse.down()
  near(await thumbX(), center)
  assert.equal(await slider.getAttribute('aria-valuenow'), '0')

  const moves = await slider.evaluate((track, { x, y, pointerId }) => {
    if (!track.hasPointerCapture(pointerId)) throw new Error('The slider did not capture the mouse')
    const thumb = track.querySelector('.thumb')!
    const fill = track.querySelector('.fill')!
    return [0.35, -0.35, 24, 0].map(delta => {
      track.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerId, pointerType: 'mouse', isPrimary: true, buttons: 1, clientX: x + delta, clientY: y,
      }))
      const { left, width } = thumb.getBoundingClientRect()
      const fillRect = fill.getBoundingClientRect()
      return { delta, thumbX: left + width / 2, fillLeft: fillRect.left, fillRight: fillRect.right }
    })
  }, { x, y, pointerId: await pointer.evaluate(read => read()) })
  for (const move of moves) {
    near(move.thumbX, center + move.delta)
    near(move.fillLeft, center + Math.min(move.delta, 0))
    near(move.fillRight, center + Math.max(move.delta, 0))
  }
  assert.equal(await slider.getAttribute('aria-valuenow'), '0')
  await page.mouse.up()
  assert.ok(await button(page, 'Undo').isDisabled())

  await page.mouse.down()
  await page.mouse.move(x + box.width, y)
  assert.equal(await slider.getAttribute('aria-valuenow'), '100')
  near(await thumbX(), box.x + box.width)
  await page.keyboard.press('Escape')
  await page.mouse.move(x - 24, y)
  await page.mouse.up()
  assert.equal(await slider.getAttribute('aria-valuenow'), '0')
  near(await thumbX(), center)
  assert.ok(await button(page, 'Undo').isDisabled())

  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 24, y)
  await page.mouse.up()
  const value = Number(await slider.getAttribute('aria-valuenow'))
  assert.equal(value, Math.round(24 * 200 / box.width))
  near(await thumbX(), center + value * box.width / 200)
  await page.keyboard.press('Control+z')
  near(await thumbX(), center)
  assert.ok(await button(page, 'Undo').isDisabled())
})

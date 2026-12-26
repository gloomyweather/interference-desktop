import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, download, previewPixels, sliderByName, workspace } from './browser.ts'
import { gridImage, testImage } from './images.ts'

async function save(page: Page) {
  await button(page, 'Export').click()
  await button(page, 'Save').click()
  await page.getByRole('status').filter({ hasText: 'Edits saved' }).waitFor()
}

test('Save resumes edits only for the same original, even after a rename, with a fresh undo stack', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const input = page.locator('input[type=file]')
  const image = await gridImage(page)
  await input.setInputFiles(image)
  await page.locator('canvas').waitFor()
  const original = await previewPixels(page)
  const exposure = sliderByName(page, 'Exposure')
  await exposure.press('PageDown')
  await button(page, 'Crop & Transform').click()
  await button(page, 'Rotate 90° clockwise').click()
  await button(page, '1:1').click()
  await button(page, 'Retouch & Local').click()
  await exposure.press('PageUp')
  const box = (await page.locator('.retouch-layer').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await button(page, 'Adjust').click()
  await page.getByRole('tab', { name: 'Lab' }).click()
  await button(page, 'CRT').click()
  await page.locator('main[aria-busy=false]').waitFor()
  await sliderByName(page, 'Phosphor Persistence').press('PageUp')
  const edited = await previewPixels(page)
  await button(page, 'Revert').click()
  await button(page, 'Undo').click()
  await save(page)
  assert.ok(await button(page, 'Redo').isEnabled())
  const copy = await download(page)
  assert.ok(await button(page, 'Redo').isEnabled())
  await button(page, 'Redo').click()
  assert.deepEqual(await previewPixels(page), original)

  await page.reload()
  await input.setInputFiles(await testImage(page, image.name, { width: 96, height: 64 }))
  await page.locator('canvas').waitFor()
  assert.equal(await exposure.getAttribute('aria-valuenow'), '0')
  await input.setInputFiles({ ...image, name: 'renamed.png' })
  await page.getByRole('img', { name: 'renamed.png' }).waitFor()
  assert.deepEqual(await previewPixels(page), edited)
  assert.deepEqual((await download(page)).buffer, copy.buffer)
  assert.ok(await button(page, 'Undo').isDisabled())
  assert.ok(await button(page, 'Redo').isDisabled())
  assert.equal(await exposure.getAttribute('aria-valuenow'), '-1')
  await exposure.press('PageDown')
  assert.notDeepEqual(await previewPixels(page), edited)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), edited)
  await button(page, 'Before / After').focus()
  await page.keyboard.down('Space')
  assert.deepEqual(await previewPixels(page), original)
  await page.keyboard.up('Space')
  await button(page, 'Revert').click()
  assert.deepEqual(await previewPixels(page), original)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), edited)

  await button(page, 'Retouch & Local').click()
  await page.locator('.retouch-layer').click()
  assert.equal(await page.getByRole('combobox', { name: 'Active mask' }).locator('option:checked').innerText(), 'Mask 2')
  await page.locator('main[aria-busy=false]').waitFor()
  await save(page)
})

async function changeSnapshot(page: Page, problem: 'damaged edits' | 'unknown version' | 'undefined value') {
  return page.evaluate(problem => new Promise<{ fields: string[], edits: string[], keyBytes: number }>((resolve, reject) => {
    const request = indexedDB.open('interference')
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('documents', 'readwrite')
      const cursor = tx.objectStore('documents').openCursor()
      cursor.onsuccess = () => {
        const { value, key } = cursor.result!
        const fields = Object.keys(value).sort()
        const edits = Object.keys(value.edits).sort()
        const keyBytes = key instanceof ArrayBuffer ? key.byteLength : 0
        if (problem === 'damaged edits') value.edits.lab.display = 'constructor'
        else if (problem === 'unknown version') value.version = 2
        cursor.result!.update(problem === 'undefined value' ? undefined : value)
        tx.oncomplete = () => { db.close(); resolve({ fields, edits, keyBytes }) }
      }
      tx.onabort = () => reject(tx.error)
    }
    request.onerror = () => reject(request.error)
  }), problem)
}

for (const problem of ['damaged edits', 'unknown version', 'undefined value'] as const) {
  test(`Save protects a snapshot with ${problem} both during editing and on restore`, async t => {
    const page = await workspace(t, '/', 1024, 640)
    const input = page.locator('input[type=file]')
    const image = await gridImage(page)
    await input.setInputFiles(image)
    await page.locator('canvas').waitFor()
    const original = await previewPixels(page)
    await sliderByName(page, 'Exposure').press('PageDown')
    await save(page)
    assert.deepEqual(await changeSnapshot(page, problem), {
      fields: ['edits', 'height', 'revision', 'version', 'width'],
      edits: ['adjustments', 'geometry', 'lab', 'local'],
      keyBytes: 32,
    })
    await button(page, 'Export').click()
    await button(page, 'Save').click()
    await page.getByRole('alert').filter({ hasText: 'Saved edits changed' }).waitFor()
    await page.keyboard.press('Escape')
    assert.ok(await button(page, 'Undo').isEnabled())

    await page.reload()
    await input.setInputFiles(image)
    await page.getByRole('alert').filter({ hasText: 'Could not read saved edits' }).waitFor()
    assert.deepEqual(await previewPixels(page), original)
    await button(page, 'Export').click()
    assert.ok(await button(page, 'Save').isDisabled())
    await page.keyboard.press('Escape')
    assert.ok((await download(page)).buffer.length > 0)
  })
}

test('Concurrent tabs cannot silently overwrite a newer Save, and another Save in the winning tab works', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const other = await page.context().newPage()
  await other.goto(page.url())
  const image = await testImage(page, 'shared.png')
  for (const tab of [page, other]) {
    await tab.locator('input[type=file]').setInputFiles(image)
    await tab.locator('canvas').waitFor()
  }
  await sliderByName(page, 'Exposure').press('PageDown')
  await save(page)
  await sliderByName(other, 'Exposure').press('PageUp')
  await button(other, 'Export').click()
  await button(other, 'Save').click()
  await other.getByRole('alert').filter({ hasText: 'another tab' }).waitFor()
  await other.keyboard.press('Escape')
  assert.equal(await sliderByName(other, 'Exposure').getAttribute('aria-valuenow'), '1')
  assert.ok(await button(other, 'Undo').isEnabled())

  await sliderByName(page, 'Exposure').press('PageDown')
  await save(page)
  await other.reload()
  await other.locator('input[type=file]').setInputFiles(image)
  await other.locator('canvas').waitFor()
  assert.equal(await sliderByName(other, 'Exposure').getAttribute('aria-valuenow'), '-2')
})

test('A stale tab cannot overwrite a new snapshot after site storage is cleared and the revision repeats', async t => {
  const first = await workspace(t, '/', 1024, 640)
  const second = await first.context().newPage()
  await second.goto(first.url())
  const image = await gridImage(first)
  await first.locator('input[type=file]').setInputFiles(image)
  await sliderByName(first, 'Exposure').press('PageDown')
  await save(first)
  await first.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('interference')
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  }))
  await second.locator('input[type=file]').setInputFiles(image)
  await sliderByName(second, 'Exposure').press('PageUp')
  await save(second)

  await button(first, 'Export').click()
  await button(first, 'Save').click()
  await first.getByRole('alert').filter({ hasText: 'another tab' }).waitFor()
  await first.keyboard.press('Escape')
  assert.equal(await sliderByName(first, 'Exposure').getAttribute('aria-valuenow'), '-1')
  await second.reload()
  await second.locator('input[type=file]').setInputFiles(image)
  assert.equal(await sliderByName(second, 'Exposure').getAttribute('aria-valuenow'), '1')
})

function holdWriter(page: Page) {
  return page.evaluateHandle(() => new Promise<() => void>((resolve, reject) => {
    const open = indexedDB.open('interference')
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('documents', 'readwrite')
      const store = tx.objectStore('documents')
      let hold = true
      function read() {
        if (hold) store.count().onsuccess = read
      }
      read()
      resolve(() => { hold = false; db.close() })
    }
    open.onerror = () => reject(open.error)
  }))
}

test('A stalled storage read opens the original safely and a later import can still restore the saved edits', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]')
  const image = await gridImage(page)
  await input.setInputFiles(image)
  const exposure = sliderByName(page, 'Exposure')
  await exposure.press('PageDown')
  await save(page)
  const release = await holdWriter(page)
  try {
    await input.setInputFiles(image)
    await page.getByRole('alert').filter({ hasText: 'Could not read saved edits' }).waitFor({ timeout: 7000 })
    assert.equal(await exposure.getAttribute('aria-valuenow'), '0')
    await button(page, 'Export').click()
    assert.ok(await button(page, 'Save').isDisabled())
    await page.keyboard.press('Escape')
  } finally {
    await release.evaluate(done => done())
  }
  await input.setInputFiles(image)
  await page.getByRole('status').filter({ hasText: 'Saved edits restored' }).waitFor()
  assert.equal(await exposure.getAttribute('aria-valuenow'), '-1')
})

test('Escape aborts a pending Save, and a failed write preserves the saved and current edits', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]')
  const image = await gridImage(page)
  await input.setInputFiles(image)
  const exposure = sliderByName(page, 'Exposure')
  await exposure.press('PageDown')
  await save(page)
  await exposure.press('PageDown')
  await exposure.press('PageDown')
  await button(page, 'Undo').click()

  // Keep a real read-write transaction ahead of Save until the dialog is cancelled.
  const release = await holdWriter(page)
  await button(page, 'Export').click()
  await button(page, 'Save').click()
  await page.getByRole('status').filter({ hasText: 'Saving edits' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await release.evaluate(done => done())
  assert.ok(await button(page, 'Export').evaluate(el => el.matches(':focus')))
  assert.equal(await page.getByRole('status').count(), 0)
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError') }
  })
  await button(page, 'Export').click()
  await button(page, 'Save').click()
  await page.getByRole('alert').filter({ hasText: 'Could not save edits' }).waitFor()
  await button(page, 'Cancel').click()
  assert.ok(await button(page, 'Redo').isEnabled())
  assert.equal(await exposure.getAttribute('aria-valuenow'), '-2')
  await page.reload()
  await input.setInputFiles(image)
  await page.locator('canvas').waitFor()
  assert.equal(await exposure.getAttribute('aria-valuenow'), '-1')
})

test('Unavailable storage leaves import, editing, copy and Revert usable', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await page.evaluate(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Blocked', 'SecurityError') } })
  })
  await page.locator('input[type=file]').setInputFiles(await gridImage(page))
  await page.getByRole('alert').filter({ hasText: 'saved edits' }).waitFor()
  await button(page, 'Dismiss error').click()
  assert.ok(await button(page, 'Open').evaluate(el => el.matches(':focus')))
  await sliderByName(page, 'Exposure').press('PageDown')
  await button(page, 'Export').click()
  assert.ok(await button(page, 'Save').isDisabled())
  await button(page, 'Cancel').click()
  await download(page)
  await button(page, 'Revert').click()
  assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '0')
})

test('Save preserves a visible Selective ellipse whose centre moved outside the original', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]')
  const original = await gridImage(page, 160, 96)
  await input.setInputFiles(original)
  await button(page, 'Retouch & Local').click()
  await button(page, 'Selective').click()
  await sliderByName(page, 'Exposure').press('PageUp')
  const box = (await page.locator('.retouch-layer').boundingBox())!
  const move = (x: number, y: number) => page.mouse.move(box.x + x * box.width / 160, box.y + y * box.height / 96)
  await move(10, 30)
  await page.mouse.down()
  await move(90, 70)
  await page.mouse.up()
  for (const [label, x, y] of [['Move mask', 10, 50], ['Resize mask top right', 15, 30]] as const) {
    await button(page, label).hover()
    await page.mouse.down()
    await move(x, y)
    await page.mouse.up()
  }
  assert.ok(await button(page, 'Move mask').isHidden())
  const edited = await previewPixels(page)
  assert.ok(edited[4 * (50 * 160 + 3)]! > 136)
  await save(page)
  await page.reload()
  await input.setInputFiles(original)
  await page.locator('canvas').waitFor()
  assert.deepEqual(await previewPixels(page), edited)
})

test('Cancelling after the browser has committed keeps the real revision and allows another Save', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]')
  const image = await gridImage(page)
  await input.setInputFiles(image)
  const exposure = sliderByName(page, 'Exposure')
  await exposure.press('PageDown')
  // Hold delivery of the completion event, after the database can no longer abort.
  const gate = await page.evaluateHandle(() => {
    const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!
    let deliver: (() => void) | undefined
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      ...descriptor, set(this: IDBTransaction, callback: (event: Event) => void) {
        if (this.mode !== 'readwrite') return descriptor.set!.call(this, callback)
        Object.defineProperty(IDBTransaction.prototype, 'oncomplete', descriptor)
        descriptor.set!.call(this, (event: Event) => { deliver = () => callback.call(this, event) })
      },
    })
    return { committed: () => !!deliver, release: () => deliver!() }
  })
  await button(page, 'Export').click()
  await button(page, 'Save').click()
  await page.waitForFunction(hook => hook.committed(), gate)
  await button(page, 'Cancel').click()
  await gate.evaluate(hook => hook.release())
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.getByRole('status').filter({ hasText: 'already saved' }).waitFor()
  await exposure.press('PageDown')
  await save(page)
  await page.reload()
  await input.setInputFiles(image)
  await page.locator('canvas').waitFor()
  assert.equal(await exposure.getAttribute('aria-valuenow'), '-2')
})

test('Restored Palette Transfer can be reset and undone without its reference or loss of other edits', async t => {
  const page = await workspace(t, '/', 1024, 640)
  const input = page.locator('input[type=file]').first()
  const original = await gridImage(page)
  const presets = page.getByRole('tab', { name: 'Presets' })
  await input.setInputFiles(original)
  await sliderByName(page, 'Exposure').press('PageDown')
  const exposed = await previewPixels(page)
  await presets.click()
  await page.getByLabel('Reference image').setInputFiles(await testImage(page, 'reference.png'))
  await button(page, 'Palette Transfer').click()
  await button(page, 'Apply').click()
  const transferred = await previewPixels(page)
  assert.notDeepEqual(transferred, exposed)
  await save(page)
  await page.reload()
  await input.setInputFiles(original)
  await page.locator('canvas').waitFor()
  assert.deepEqual(await previewPixels(page), transferred)
  await presets.click()
  assert.ok(await button(page, 'Choose Reference').isVisible())
  await button(page, 'Reset Palette Transfer').click()
  assert.deepEqual(await previewPixels(page), exposed)
  await button(page, 'Undo').click()
  assert.deepEqual(await previewPixels(page), transferred)
})

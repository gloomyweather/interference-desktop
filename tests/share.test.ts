import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { button, download, openImage, decodedPoints, sliderByName } from './browser.ts'

async function shareApi(page: Page, response: 'unsupported' | 'rejected' | 'blocked' | 'failed' | 'cancel' | 'accept') {
  return page.evaluateHandle(response => {
    const attempts: ShareData[] = []
    let checked: File | undefined
    Object.defineProperties(navigator, {
      canShare: { configurable: true, value: response === 'unsupported' ? undefined : (data: ShareData) => {
        checked = data.files?.[0]
        return response !== 'rejected' && checked instanceof File && checked.size > 0
      } },
      share: { configurable: true, value: response === 'unsupported' ? undefined : async (data: ShareData) => {
        attempts.push(data)
        if (!navigator.userActivation.isActive || data.files?.[0] !== checked) throw new DOMException('Invalid', 'DataError')
        if (response === 'cancel') throw new DOMException('Cancelled', 'AbortError')
        if (response === 'blocked') throw new DOMException('Denied', 'NotAllowedError')
        if (response === 'failed') throw new DOMException('No data transferred', 'DataError')
      } },
    })
    return {
      calls: () => attempts.length,
      sent: async () => {
        const payload = attempts[0]!
        const file = payload.files![0]!
        return { keys: Object.keys(payload), count: payload.files!.length, name: file.name, type: file.type,
          bytes: [...new Uint8Array(await file.arrayBuffer())] }
      },
    }
  }, response)
}

test('Share prepares the same edited PNG as Copy and hands off only that file after explicit confirmation', async t => {
  const page = await openImage(t)
  const api = await shareApi(page, 'accept')
  await sliderByName(page, 'Exposure').press('PageDown')
  const copy = await download(page)
  const trigger = button(page, 'Share')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Share image' })
  await dialog.getByRole('button', { name: 'Prepare file' }).click()
  const confirm = dialog.getByRole('button', { name: 'Share', exact: true })
  await confirm.waitFor()
  assert.equal(await api.evaluate(hook => hook.calls()), 0)
  await confirm.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => el.matches(':focus')))
  assert.equal(await api.evaluate(hook => hook.calls()), 1)
  assert.deepEqual(await api.evaluate(hook => hook.sent()), {
    keys: ['files'], count: 1, name: copy.name, type: 'image/png', bytes: [...copy.buffer],
  })
  assert.equal(await page.getByRole('status').count(), 0)
  assert.ok(await button(page, 'Undo').isEnabled())
})

test('Unavailable sharing gives a usable JPEG download without attempting a handoff', async t => {
  const page = await openImage(t, 192, 96)
  const api = await shareApi(page, 'unsupported')
  await button(page, 'Share').click()
  await page.getByText(/sharing is unavailable/i).waitFor()
  await button(page, 'JPEG').click()
  await page.getByRole('spinbutton', { name: 'Width' }).fill('128')
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Save as Copy').click()])
  const buffer = await readFile(await copy.path())
  assert.equal(copy.suggestedFilename(), 'scale-edited.jpg')
  assert.equal(buffer.subarray(0, 3).toString('hex'), 'ffd8ff')
  assert.deepEqual(await decodedPoints(page, { buffer }, []), { width: 128, height: 64, pixels: [] })
  assert.equal(await api.evaluate(hook => hook.calls()), 0)
})

for (const response of ['rejected', 'blocked', 'failed', 'cancel'] as const) {
  test(`Share handles ${response} without claiming delivery or losing the document`, async t => {
    const page = await openImage(t, 192, 96)
    const api = await shareApi(page, response)
    await sliderByName(page, 'Exposure').press('PageDown')
    const trigger = button(page, 'Share')
    await trigger.click()
    const dialog = page.getByRole('dialog')
    await button(page, 'JPEG').click()
    await page.getByRole('spinbutton', { name: 'Width' }).fill('128')
    await sliderByName(page, 'Quality').press('PageDown')
    await button(page, 'Prepare file').click()
    await dialog.getByText('82%').waitFor()
    if (response !== 'rejected') await dialog.getByRole('button', { name: 'Share', exact: true }).click()
    if (response === 'cancel') {
      await dialog.waitFor({ state: 'hidden' })
      assert.ok(await trigger.evaluate(el => el.matches(':focus')))
      assert.equal(await page.getByRole('alert').count(), 0)
    } else {
      const message = { blocked: 'blocked', failed: 'Could not share', rejected: 'cannot be shared' }[response]
      await dialog.getByRole('alert').filter({ hasText: message }).waitFor()
      if (response === 'failed') {
        await page.evaluate(() => {
          const click = HTMLAnchorElement.prototype.click
          HTMLAnchorElement.prototype.click = () => {
            HTMLAnchorElement.prototype.click = click
            throw new DOMException('Download blocked', 'NotAllowedError')
          }
        })
        await button(page, 'Save as Copy').click()
        await dialog.getByRole('alert').filter({ hasText: 'Could not download' }).waitFor()
      }
      const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Save as Copy').click()])
      const buffer = await readFile(await copy.path())
      assert.equal(copy.suggestedFilename(), 'scale-edited.jpg')
      assert.equal(buffer.subarray(0, 3).toString('hex'), 'ffd8ff')
      assert.deepEqual(await decodedPoints(page, { buffer }, []), { width: 128, height: 64, pixels: [] })
      if (response !== 'rejected') assert.deepEqual((await api.evaluate(hook => hook.sent())).bytes, [...buffer])
    }
    assert.equal(await api.evaluate(hook => hook.calls()), response === 'rejected' ? 0 : 1)
    assert.equal(await page.getByRole('status').count(), 0)
    assert.equal(await sliderByName(page, 'Exposure').getAttribute('aria-valuenow'), '-1')
    assert.ok(await button(page, 'Undo').isEnabled())
  })
}

test('Share discards cancelled preparation, holds errors, allows changing settings and never shares stale bytes', async t => {
  const page = await openImage(t, 96, 64)
  const api = await shareApi(page, 'accept')
  const trigger = button(page, 'Share')
  const dialog = page.getByRole('dialog')
  const prepare = button(page, 'Prepare file')
  const release = await page.evaluateHandle(() => {
    let finish: (() => void) | undefined
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      HTMLCanvasElement.prototype.toBlob = encode
      encode.call(this, blob => { finish = () => callback(blob) }, type, quality)
    }
    return { ready: () => !!finish, release: () => finish!() }
  })
  await trigger.click()
  await prepare.click()
  await page.getByRole('status').filter({ hasText: 'Preparing file' }).waitFor()
  await page.waitForFunction(hook => hook.ready(), release)
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await release.evaluate(hook => hook.release())
  assert.equal(await api.evaluate(hook => hook.calls()), 0)
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = encode
      callback(null)
    }
  })
  await page.setViewportSize({ width: 640, height: 360 })
  await trigger.click()
  await button(page, 'JPEG').click()
  await page.getByText(/white background/).scrollIntoViewIfNeeded()
  await prepare.click()
  const alert = dialog.getByRole('alert').filter({ hasText: 'Could not prepare' })
  await alert.waitFor()
  assert.ok(await alert.evaluate(el => {
    const body = el.parentElement!.getBoundingClientRect()
    const message = el.getBoundingClientRect()
    return message.top >= body.top && message.bottom <= body.bottom
  }))
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
  await prepare.click()
  await button(page, 'Change settings').click()
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
  await button(page, 'JPEG').click()
  await page.getByRole('spinbutton', { name: 'Width' }).fill('48')
  await prepare.click()
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const { bytes, type } = await api.evaluate(hook => hook.sent())
  assert.equal(type, 'image/jpeg')
  assert.deepEqual(await decodedPoints(page, { buffer: Buffer.from(bytes) }, []), { width: 48, height: 32, pixels: [] })
  assert.equal(await api.evaluate(hook => hook.calls()), 1)
})

test('Holding Enter cannot save over a previous snapshot or confirm a handoff without a new press', async t => {
  const page = await openImage(t)
  const api = await shareApi(page, 'accept')
  const dialog = page.getByRole('dialog')
  await button(page, 'Export').focus()
  await page.keyboard.down('Enter')
  await dialog.waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.ok(await dialog.isVisible())
  assert.equal(await page.getByRole('status').count(), 0)
  await page.keyboard.press('Escape')

  await button(page, 'Share').click()
  await button(page, 'Prepare file').focus()
  await page.keyboard.down('Enter')
  await dialog.getByRole('button', { name: 'Share', exact: true }).waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.equal(await api.evaluate(hook => hook.calls()), 0)
  assert.ok(await dialog.isVisible())
  await button(page, 'Cancel').focus()
  await page.keyboard.down('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Share')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.ok(await dialog.isHidden())
  assert.ok(await button(page, 'Share').evaluate(el => el.matches(':focus')))
})

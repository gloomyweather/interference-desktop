import assert from 'node:assert/strict'
import { test } from 'node:test'
import { button, download, previewPixels, sliderByName, workspace } from './browser.ts'
import { gridImage, testImage } from './images.ts'

test('Editing, analysis, Lab and PNG work without OffscreenCanvas, context-loss reporting or Intl.Segmenter', async t => {
  const page = await workspace(t, '/', 1024, 640)
  await page.addInitScript(() => {
    Object.defineProperty(window, 'OffscreenCanvas', { value: undefined })
    Object.defineProperty(CanvasRenderingContext2D.prototype, 'isContextLost', { value: undefined })
    Object.defineProperty(Intl, 'Segmenter', { value: undefined })
  })
  await page.reload()
  const input = page.locator('input[type=file]').first()
  await input.setInputFiles(await testImage(page, 'transparent.png', { width: 1200, height: 600 }))
  await page.locator('canvas').waitFor()
  await sliderByName(page, 'Exposure').press('PageDown')
  await page.locator('main[aria-busy=false]').waitFor()
  await page.getByRole('switch', { name: 'Enable Dithering' }).click()
  await page.getByRole('group', { name: 'Preset', exact: true }).getByText('Floyd–Steinberg').click()
  await page.locator('main[aria-busy=false]').waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
  await input.setInputFiles(await gridImage(page))
  await page.getByRole('img', { name: 'grid.png' }).waitFor()
  const original = await previewPixels(page)
  await button(page, 'Auto Enhance').click()
  assert.notDeepEqual(await previewPixels(page), original)
  await page.getByRole('tab', { name: 'Presets' }).click()
  await page.getByLabel('Reference image').setInputFiles(await testImage(page, 'ref.png'))
  await button(page, 'Palette Transfer').click()
  await button(page, 'Apply').click()
  await page.getByRole('tab', { name: 'Lab' }).click()
  await button(page, 'CRT').click()
  const edited = await previewPixels(page)
  assert.notDeepEqual(edited, original)
  const copy = await download(page)
  assert.equal(copy.name, 'grid-edited.png')
  await input.setInputFiles(copy)
  await page.getByRole('img', { name: copy.name }).waitFor()
  assert.deepEqual(await previewPixels(page), edited)
  assert.equal(await page.getByRole('alert').count(), 0)
})

test('Reloading the production subdirectory, editing and reopening a full-size copy use only local static resources', async t => {
  const page = await workspace(t, '/interference/', 1024, 640)
  const base = page.url()
  const unexpected: string[] = []
  const resources: string[] = []
  await page.context().route('**/*', route => {
    const req = route.request()
    const url = req.url()
    if (url.startsWith('blob:') || url.startsWith('data:')) return route.continue()
    const relative = url.slice(base.length)
    if (req.method() !== 'GET' || !url.startsWith(base) || (relative && !/^assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(relative))) {
      unexpected.push(req.method() + ' ' + url)
      return route.abort()
    }
    resources.push(relative)
    return route.continue()
  })
  await page.reload()
  await page.getByRole('main').waitFor()
  await page.evaluate(async () => { await document.fonts.ready })
  const input = page.locator('input[type=file]').first()
  await input.setInputFiles(await testImage(page, 'original.png', { width: 3200, height: 900, marker: true }))
  await sliderByName(page, 'Exposure').press('PageDown')
  await page.locator('main[aria-busy=false]').waitFor()
  const after = await page.evaluateHandle(() => {
    function read() {
      const canvas = document.querySelector('canvas')!
      return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    }
    const expected = read()
    return () => {
      const actual = read()
      return actual.width === expected.width && actual.height === expected.height &&
        actual.data.every((byte, i) => byte === expected.data[i])
    }
  })
  const matchesPreview = () => after.evaluate(compare => compare())
  await button(page, 'Before / After').focus()
  await page.keyboard.down('Enter')
  assert.ok(!await matchesPreview())
  await page.keyboard.up('Enter')
  assert.ok(await matchesPreview())
  await button(page, 'Undo').click()
  await button(page, 'Redo').click()
  await page.locator('main[aria-busy=false]').waitFor()
  assert.ok(await matchesPreview())
  await button(page, 'Reset zoom to 100%').click()
  const copy = await download(page)
  await input.setInputFiles(copy)
  await page.getByRole('img', { name: copy.name }).waitFor()
  await page.getByRole('banner').getByText('3200 × 900').waitFor()
  assert.ok(await matchesPreview(), 'decoded PNG must reproduce the settled canvas')
  assert.ok(resources.some(url => url.endsWith('.js')))
  assert.ok(resources.some(url => url.endsWith('.css')))
  assert.ok(resources.some(url => url.endsWith('.woff2')))
  assert.deepEqual(unexpected, [])
})

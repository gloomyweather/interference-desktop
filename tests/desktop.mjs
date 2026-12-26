import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { gridImage } from './images.ts'
import { button, previewPixels, sliderByName } from './browser.ts'

const root = await mkdtemp(join(tmpdir(), 'interference-test-'))
const profile = join(root, 'profile')
const exe = process.argv[2] ? resolve(process.argv[2]) : (await import('electron')).default
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

async function run(scale, check) {
  const started = Date.now()
  const child = spawn(exe, [
    '--user-data-dir=' + profile, '--remote-debugging-port=0', '--force-device-scale-factor=' + scale,
    ...(!process.argv[2] ? ['.'] : []),
  ], { env })
  const exited = once(child, 'exit')
  try {
    const endpoint = await Promise.race([
      new Promise(resolve => child.stderr.on('data', data => {
        const url = data.toString().match(/ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+/)
        if (url) resolve(url[0])
        else console.error(data.toString())
      })),
      exited.then(() => { throw new Error('App exited before startup') }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Startup timeout')), 30000).unref()),
    ])
    const browser = await chromium.connectOverCDP(endpoint)
    const context = browser.contexts()[0]
    const page = context.pages()[0] ?? await context.waitForEvent('page')
    page.setDefaultTimeout(7000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') console.error(m.text()) })
    await page.getByRole('main').waitFor()
    console.log('Ready in', Date.now() - started, 'ms at', scale, 'DPR')
    assert.equal(await page.evaluate(() => devicePixelRatio), scale)
    assert.equal(await page.evaluate(() => isSecureContext && !('require' in window) && !('process' in window)), true)
    assert.equal(await page.evaluate(() => window.desktop.beginCopy('../x-edited.png', 100)), 'failed')
    assert.equal(await page.evaluate(() => window.desktop.beginCopy('x-edited.jpg', 1e9)), 'failed')
    assert.equal(await page.evaluate(() => window.desktop.writeCopy(new Uint8Array(8))), 'failed')
    assert.equal(await page.evaluate(() => window.open('about:blank') === null), true)
    const nativeDialog = path => promisify(execFile)('powershell.exe',
      ['-NoProfile', '-File', resolve('tests/dialog.ps1'), String(child.pid), path], { timeout: 15000 })
    await check(page, nativeDialog)
    assert.deepEqual(errors, [])
    await nativeDialog('close')
    const [code] = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve([]), 5000).unref())])
    assert.equal(code, 0)
  } finally {
    if (child.exitCode === null) child.kill()
    await exited
  }
}

async function decode(page, path) {
  const data = (await readFile(path)).toString('base64')
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)]))
    const { width, height } = bitmap
    const ctx = new OffscreenCanvas(width, height).getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = width < 100 ? [...ctx.getImageData(0, 0, width, height).data] : []
    return { width, height, pixels }
  }, data)
}

async function exportTo(page, nativeDialog, path, jpeg = false) {
  await button(page, 'Export').click()
  if (jpeg) await button(page, 'JPEG').click()
  await button(page, 'Save as Copy').click()
  await nativeDialog(path)
  await button(page, 'Cancel export').waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('alert').count(), 0)
}

try {
  let edited
  const source = join(root, 'grid.png')
  await run(1, async (page, nativeDialog) => {
    const image = await gridImage(page)
    await writeFile(source, image.buffer)
    await button(page, 'Open Image').click()
    await nativeDialog(source)
    await page.locator('canvas').waitFor()
    const original = await previewPixels(page)
    await page.keyboard.press('Control+o')
    await nativeDialog('cancel')
    await button(page, 'Auto Enhance').click()
    await button(page, 'Undo').click()
    assert.deepEqual(await previewPixels(page), original)
    await sliderByName(page, 'Exposure').press('PageDown')
    await page.keyboard.press('Control+z')
    assert.deepEqual(await previewPixels(page), original)
    await page.keyboard.press('Control+Shift+z')
    await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
    await previewPixels(page)
    await button(page, 'Undo').click()
    await page.getByRole('tab', { name: 'Presets' }).click()
    await button(page, 'Create Preset').click()
    await page.getByRole('textbox').fill('Desktop test')
    await button(page, 'Save Preset').click()
    await button(page, 'Choose Reference').click()
    await nativeDialog(source)
    await button(page, 'Palette Transfer').click()
    await button(page, 'Apply').click()
    await page.keyboard.press('c')
    await button(page, 'Rotate 90° clockwise').click()
    await button(page, '1:1').click()
    await page.keyboard.press('b')
    await sliderByName(page, 'Exposure').press('PageUp')
    await page.locator('.retouch-layer').click()
    await page.keyboard.press('a')
    await page.getByRole('tab', { name: 'Lab' }).click()
    await button(page, 'CRT').click()
    edited = await previewPixels(page)
    assert.equal(edited.length, 64 * 64 * 4)
    await page.keyboard.press('Control+e')
    await button(page, 'Save').click()
    await page.getByText('Edits saved on this device').waitFor()
    console.log('Native import, history, tools and Save passed')
    await exportTo(page, nativeDialog, 'cancel')
    const png = join(root, 'copy.png')
    await exportTo(page, nativeDialog, png)
    assert.deepEqual((await decode(page, png)).pixels, edited)
    const jpg = join(root, 'copy.jpg')
    await exportTo(page, nativeDialog, jpg, true)
    assert.equal((await decode(page, jpg)).width, 64)
    assert.equal((await readFile(jpg))[0], 255)
    await page.keyboard.press('Control+Shift+s')
    await page.getByRole('dialog').waitFor()
    await page.keyboard.press('Escape')
    console.log('Native PNG, JPEG, Share and cancel passed')
    await nativeDialog('resize')
    await page.waitForFunction(() => innerWidth <= 950)
    await nativeDialog('maximize')
    await page.waitForFunction(() => innerWidth > 950)
    assert.deepEqual(await previewPixels(page), edited)
  })
  await run(1.5, async (page, nativeDialog) => {
    assert.ok(JSON.parse(await readFile(join(profile, 'window.json'), 'utf8')).maximized)
    assert.ok(await page.evaluate(() => localStorage.getItem('interference.presets')?.includes('Desktop test')))
    await page.locator('input[type=file]').setInputFiles(source)
    await page.getByText('Saved edits restored').waitFor()
    assert.deepEqual(await previewPixels(page), edited)
    await page.locator('input[type=file]').setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('bad') })
    await page.getByRole('alert').waitFor()
    assert.deepEqual(await previewPixels(page), edited)
    await button(page, 'Dismiss error').click()
    await page.evaluate(async () => {
      const transfer = new DataTransfer()
      const canvas = new OffscreenCanvas(17, 7)
      canvas.getContext('2d').fillRect(0, 0, 17, 7)
      transfer.items.add(new File([await canvas.convertToBlob()], 'paste.png', { type: 'image/png' }))
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer }))
    })
    await page.getByRole('img', { name: 'paste.png' }).waitFor()
    await page.evaluate(async () => {
      const ctx = new OffscreenCanvas(2048, 1024).getContext('2d')
      const data = ctx.createImageData(2048, 1024)
      for (let i = 0; i < data.data.length; i += 65536) crypto.getRandomValues(data.data.subarray(i, i + 65536))
      ctx.putImageData(data, 0, 0)
      const transfer = new DataTransfer()
      transfer.items.add(new File([await ctx.canvas.convertToBlob()], 'noise.png', { type: 'image/png' }))
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer }))
    })
    await page.getByRole('img', { name: 'noise.png' }).waitFor()
    const large = join(root, 'large.png')
    await exportTo(page, nativeDialog, large)
    assert.equal((await decode(page, large)).width, 2048)
    const invalid = join(root, 'invalid.png')
    const [ready] = await Promise.all([
      page.evaluate(() => window.desktop.beginCopy('x-edited.png', 8)), nativeDialog(invalid),
    ])
    assert.equal(ready, 'ready')
    assert.equal(await page.evaluate(() => window.desktop.writeCopy(new Uint8Array(8))), 'failed')
    assert.ok(!(await readdir(root)).some(name => name.endsWith('.tmp') || name === 'invalid.png'))
    console.log('DPI, restart, restoration, invalid import, drop and large export passed')
  })
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}

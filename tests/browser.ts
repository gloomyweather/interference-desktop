import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { TestContext } from 'node:test'
import { chromium, firefox, webkit, type Page } from 'playwright'
import { preview } from 'vite'
import { testImage } from './images.ts'

export function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

export function sliderByName(page: Page, name: string) {
  return page.getByRole('slider', { name, exact: true })
}

export async function pauseNextWorker(page: Page, match: 'any' | 'native' = 'any') {
  const hook = await page.evaluateHandle(match => {
    const post = Worker.prototype.postMessage
    const terminate = Worker.prototype.terminate
    let posts = 0, stops = 0
    let paused: Worker | undefined
    let send: (() => void) | undefined
    let outcome: 'message' | 'error' | 'stopped' | undefined

    Worker.prototype.postMessage = function (data, options) {
      const request = () => post.call(this, data, options as StructuredSerializeOptions)
      if (match === 'native' && !data.edits) {
        request()
        return
      }
      if (++posts !== 1) {
        request()
        return
      }
      paused = this
      send = request
      this.addEventListener('message', () => { outcome ??= 'message' }, { once: true })
      this.addEventListener('error', () => { outcome ??= 'error' }, { once: true })
    }
    Worker.prototype.terminate = function () {
      stops++
      if (this === paused) outcome ??= 'stopped'
      terminate.call(this)
    }

    return {
      stats: () => ({ posts, stops, outcome }),
      resume: () => { if (!outcome) send!() },
      fail: () => { if (!outcome) paused!.dispatchEvent(new ErrorEvent('error')) },
    }
  }, match)
  return {
    stats: () => hook.evaluate(worker => worker.stats()),
    waitForPost: async () => { await page.waitForFunction(worker => worker.stats().posts > 0, hook) },
    waitForOutcome: async () => (await page.waitForFunction(worker => worker.stats().outcome, hook)).jsonValue(),
    resume: () => hook.evaluate(worker => worker.resume()),
    fail: () => hook.evaluate(worker => worker.fail()),
  }
}

export async function download(page: Page) {
  await button(page, 'Export').click()
  const dialog = page.getByRole('dialog')
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Save as Copy' }).click(),
  ])
  const buffer = await readFile(await file.path())
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  return { name: file.suggestedFilename(), mimeType: 'image/png', buffer }
}

export function pngPoints(page: Page, file: { buffer: Buffer }, points: [number, number][]) {
  assert.equal(file.buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  return decodedPoints(page, file, points)
}

export function decodedPoints(page: Page, file: { buffer: Buffer }, points: [number, number][]) {
  return page.evaluate(async ({ data, points, type }) => {
    const blob = await (await fetch('data:' + type + ';base64,' + data)).blob()
    const bitmap = await createImageBitmap(blob)
    const { width, height } = bitmap
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data])
    return { width, height, pixels }
  }, { data: file.buffer.toString('base64'), points, type: file.buffer[0] === 255 ? 'image/jpeg' : 'image/png' })
}

export async function previewPixels(page: Page) {
  await page.locator('main[aria-busy=false]').waitFor()
  return page.locator('canvas').evaluate(el => {
    const canvas = el as HTMLCanvasElement
    return [...canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data]
  })
}

export async function frame(page: Page, white: number) {
  await page.waitForFunction(value => {
    const canvas = document.querySelector('canvas')!
    return canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data[0] === value
  }, white)
  assert.ok((await page.locator('.histogram path').getAttribute('d'))!.includes(` ${white}.5,0.5 `))
}

export async function openImage(t: TestContext, width = 64, height = 32) {
  const page = await workspace(t, '/interference/', 1024, 640)
  await page.locator('input[type=file]').setInputFiles(await testImage(page, 'scale.png', { width, height }))
  await page.locator('canvas').waitFor()
  return page
}

export async function workspace(t: TestContext, base: string, width: number, height: number) {
  const server = await preview({ base, preview: { host: '127.0.0.1', port: 0 } })
  t.after(() => server.close())
  const url = server.resolvedUrls?.local[0]
  assert.ok(url)
  assert.equal(new URL(url).pathname, base)

  const engine = process.env.INTERFERENCE_BROWSER ?? 'chromium'
  assert.ok(engine === 'chromium' || engine === 'firefox' || engine === 'webkit')
  const browser = await { chromium, firefox, webkit }[engine].launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  page.setDefaultTimeout(engine === 'chromium' ? 5000 : 10_000)
  const errors: string[] = []
  // Keep chooser interception active between successive keyboard shortcuts.
  page.on('filechooser', () => {})
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', r => { if (!r.ok() && r.status() !== 304) errors.push(r.url()) })
  page.on('requestfailed', r => errors.push(`${r.url()} ${r.failure()?.errorText}`))

  await page.goto(url)
  await page.getByRole('main').waitFor()
  // Reload tests must not cancel the first page's pending font requests.
  await page.evaluate(async () => { await document.fonts.ready })
  t.after(() => assert.deepEqual(errors, []))
  return page
}

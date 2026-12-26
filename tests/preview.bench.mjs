// Run after npm run build. A fresh Playwright profile keeps personal images
// and saved edits out of this workload. No hardware-dependent pass threshold.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { preview } from 'vite'

const samples = Number(process.argv[2] ?? 20)
assert.ok(Number.isInteger(samples) && samples > 0)
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(server.resolvedUrls.local[0])
  await page.locator('main').waitFor()
  await page.evaluate(async () => {
    await document.fonts.ready
    const width = 3200, height = 1600
    const canvas = new OffscreenCanvas(width, height)
    const image = new ImageData(width, height)
    let seed = 2345
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const shade = (x * 0.8 / width + y * 0.2 / height) * 255
        const detail = (seed >>> 27) - 16
        image.data[i] = shade + (x >> 4 & 1 ? 22 : -16) + detail
        image.data[i + 1] = y / height * 235 + 15 + detail + (x >> 6 & 1) * 10
        image.data[i + 2] = 185 - shade * 0.67 + detail + (x % 71 === 0 ? 57 : 0)
        image.data[i + 3] = x < width * 0.02 ? Math.floor(x * 255 / (width * 0.02)) : 255
      }
    }
    canvas.getContext('2d').putImageData(image, 0, 0)
    const files = new DataTransfer()
    files.items.add(new File([await canvas.convertToBlob()], 'bench.png', { type: 'image/png' }))
    const input = document.querySelector('input[type=file]')
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.locator('canvas').waitFor()
  const slider = name => page.getByRole('slider', { name, exact: true })
  const settle = () => page.waitForFunction(() => document.querySelector('main').ariaBusy === 'false')
  const log = await page.evaluateHandle(() => {
    const events = { keys: [], draws: [], ready: [], stops: 0 }
    window.addEventListener('keydown', () => events.keys.push(performance.now()), true)
    const stop = Worker.prototype.terminate
    Worker.prototype.terminate = function () {
      events.stops++
      stop.call(this)
    }
    new MutationObserver(changes => {
      for (const { target } of changes) {
        if (target.matches('.histogram path')) events.draws.push(performance.now())
        if (target.matches('main[aria-busy=false]')) events.ready.push(performance.now())
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['d', 'aria-busy'] })
    return events
  })
  const reset = () => log.evaluate(events => Object.assign(events, { keys: [], draws: [], ready: [], stops: 0 }))
  async function measure(label, drag = false) {
    const control = slider(label)
    await control.focus()
    await control.scrollIntoViewIfNeeded()
    await reset()
    for (let i = 0; i < samples; i++) {
      await page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight')
      await settle()
    }
    const { keys, draws, ready } = await log.jsonValue()
    assert.equal(keys.length, samples)
    function percentiles(times) {
      const sorted = keys.map(t => times.find(time => time >= t) - t).sort((a, b) => a - b)
      assert.ok(sorted.every(Number.isFinite))
      return [50, 95, 99].map(p => sorted[Math.ceil(p / 100 * samples) - 1].toFixed(1)).join(' / ')
    }
    console.log(label, 'first', percentiles(draws), 'ready', percentiles(ready))
    if (!drag) return
    const box = await control.boundingBox()
    const x = box.x + box.width * 0.56, y = box.y + box.height / 2
    await reset()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + box.width * 0.32, y, { steps: 60 })
    await page.mouse.up()
    await settle()
    const events = await log.jsonValue()
    console.log('60 moves, histogram updates', events.draws.length, 'worker stops', events.stops)
  }
  console.log('Chromium', browser.version(), samples, 'taps, p50 / p95 / p99 in ms')
  await slider('Exposure').press('PageUp')
  await settle()
  await measure('Exposure', true)
  await slider('Bloom').press('PageUp')
  await settle()
  await measure('Bloom', true)
  await slider('Blur').press('PageUp')
  await settle()
  await page.getByRole('switch', { name: 'Enable Dithering' }).press('Space')
  await settle()
  await slider('Intensity').press('PageDown')
  await settle()
  await measure('Intensity')
  await page.getByRole('tab', { name: 'Lab' }).click()
  await page.getByRole('switch', { name: 'Datamosh Simulation' }).press('Space')
  await settle()
  await measure('Datamosh Strength', true)
} finally {
  await browser?.close()
  await server.close()
}

// Optional cross-check against the built web editor. The native package
// tests run independently of Node, Chromium and the web build.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { download, workspace } from '../../tests/browser.ts'

const root = process.argv[2]
assert.ok(root, 'Pass the directory created by linux.sh --capture')

for (const name of ['interference', 'app.AppImage']) {
  test(name, async t => {
    const dir = join(root, name)
    const page = await workspace(t, '/interference/', 1200, 780)
    async function capture(state) {
      await page.locator('main[aria-busy=false]').waitFor()
      await page.evaluate(() => document.fonts.ready)
      return page.screenshot({ path: join(dir, `web-${state}.png`), animations: 'disabled' })
    }

    // Compare decoded pixels, independent of PNG compression and metadata.
    async function compare(filename, web, rect) {
      const native = await readFile(join(dir, filename))
      const result = await page.evaluate(async ({ images, rect }) => {
        const [x, y, width, height] = rect
        const canvas = new OffscreenCanvas(width, height)
        const ctx = canvas.getContext('2d')
        const [a, b] = await Promise.all(images.map(async image => {
          const blob = await (await fetch('data:image/png;base64,' + image)).blob()
          const bitmap = await createImageBitmap(blob)
          if (bitmap.width !== (x ? 1200 : width) || bitmap.height !== (y ? 780 : height)) {
            throw new Error(`Unexpected raster ${bitmap.width} × ${bitmap.height}`)
          }
          ctx.globalCompositeOperation = 'copy'
          ctx.drawImage(bitmap, -x, -y)
          bitmap.close()
          return ctx.getImageData(0, 0, width, height).data
        }))
        return a.findIndex((value, i) => value !== b[i])
      }, { images: [native, web].map(buffer => buffer.toString('base64')), rect })
      assert.equal(result, -1, `${filename} first differing RGBA byte ${result}`)
    }

    await page.locator('input[type=file]').setInputFiles(join(dir, 'source.png'))
    await page.locator('canvas').waitFor()
    const area = [72, 122, 816, 544]
    await compare('native-original.png', await capture('original'), area)
    // Headless Chromium hides scrollbars. Match the numeric edit across layouts.
    await page.getByRole('slider', { name: 'Exposure', exact: true }).press('PageUp')
    await compare('native-edited.png', await capture('edited'), area)
    await compare('copy.png', (await download(page)).buffer, [0, 0, 816, 544])
    await page.keyboard.press('Escape')
    await page.keyboard.press('c')
    await page.getByRole('button', { name: '1:1', exact: true }).click()
    await page.mouse.click(752, 666)
    await page.keyboard.press('Shift+ArrowLeft')
    await capture('square')
    await compare('square.png', (await download(page)).buffer, [0, 0, 534, 534])
  })
}

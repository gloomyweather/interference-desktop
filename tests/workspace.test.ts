import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { workspace } from './browser.ts'

async function checkCommands(page: Page) {
  const tools = ['Adjust', 'Crop & Transform', 'Retouch & Local']
  const rail = page.getByRole('group', { name: 'Tools' })
  assert.equal(await rail.getByRole('button').count(), tools.length)
  const commands = [
    'Undo', 'Redo', 'Auto Enhance', 'Revert', 'Share', 'Export',
    ...tools,
    'Zoom out', 'Fit to viewport', 'Zoom in', 'Before / After',
    'Light & Tone', 'Color', 'Detail & Effects', 'Dithering',
  ]
  for (const name of commands) {
    const button = page.getByRole('button', { name, exact: true })
    assert.ok(await button.isVisible(), name)
    assert.ok(await button.isDisabled(), name)
  }
  for (const name of ['Tone / FX', 'Presets', 'Lab']) {
    assert.ok(await page.getByRole('tab', { name }).isDisabled(), name)
  }
  assert.ok(await page.getByText('No image').isVisible())
  const mark = await page.locator('.mark').elementHandle()
  for (const name of ['Open', 'Open Image']) {
    await page.keyboard.press('Tab')
    const button = page.getByRole('button', { name, exact: true })
    assert.ok(await button.isEnabled(), name)
    assert.ok(await button.evaluate(el =>
      el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2,
    ), name)
    const chooser = page.waitForEvent('filechooser')
    await page.keyboard.press(name === 'Open' ? 'Enter' : 'Space')
    const picker = await chooser
    assert.equal(picker.isMultiple(), false)
    await picker.element().dispatchEvent('cancel')
    assert.ok(await button.evaluate(el => el === document.activeElement))
    assert.ok(await mark?.evaluate(el => el.isConnected))
    assert.ok(await page.getByText('No image').isVisible())
    assert.equal(await page.getByRole('alert').count(), 0)
  }
}

async function checkLayout(page: Page, width: number, height: number) {
  const bodyHeight = height - 44
  assert.deepEqual(await page.getByRole('banner').boundingBox(),
    { x: 0, y: 0, width, height: 44 })
  assert.deepEqual(await page.getByRole('group', { name: 'Tools' }).boundingBox(),
    { x: 0, y: 44, width: 44, height: bodyHeight })
  assert.deepEqual(await page.getByRole('main').boundingBox(),
    { x: 44, y: 44, width: width - 328, height: bodyHeight })
  assert.deepEqual(await page.getByRole('complementary').boundingBox(),
    { x: width - 284, y: 44, width: 284, height: bodyHeight })

  const dimensions = await page.evaluate(() => [
    document.documentElement.scrollWidth, document.documentElement.scrollHeight,
  ])
  assert.deepEqual(dimensions, [width, height])
  const buttons = await page.locator('button').evaluateAll(elements => elements.map(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect()
    return { left, right, top, bottom, name: el.ariaLabel ?? el.textContent }
  }))
  for (const [index, a] of buttons.entries()) {
    assert.ok(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, a.name)
    for (const b of buttons.slice(index + 1)) {
      assert.ok(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom,
        `${a.name} overlaps ${b.name}`)
    }
  }
}

async function checkFonts(page: Page) {
  await page.getByRole('main').waitFor()
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].filter(font => font.status === 'loaded').map(font => font.family)
  })
  assert.ok(fonts.includes('Inter') && fonts.includes('JetBrains Mono'))
}

async function checkEmptyState(page: Page) {
  const centers = await page.locator('.empty > *').evaluateAll(elements => elements.map(el => {
    const rect = el.getBoundingClientRect()
    return rect.left + rect.width / 2
  }))
  const viewport = await page.getByRole('main').boundingBox()
  assert.ok(viewport)
  for (const center of centers) {
    assert.ok(Math.abs(center - (viewport.x + viewport.width / 2)) < 0.5)
  }

  const mark = page.locator('.mark')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const frames = await mark.evaluate(svg => {
    const animations = svg.getAnimations({ subtree: true })
    return [0, 1600, 3200, 4800, 6400].map(time => {
      for (const animation of animations) {
        animation.pause()
        animation.currentTime = time
      }
      const { y, height } = (svg as SVGSVGElement).getBBox()
      return { y, bottom: y + height, curves: [...svg.querySelectorAll('path')].map(p => getComputedStyle(p).d) }
    })
  })
  assert.notDeepEqual(frames[0], frames[1])
  assert.deepEqual(frames[0], frames.at(-1))
  assert.ok(frames.every(frame => frame.y > 0.5 && frame.bottom < 47.5))

  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await mark.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0)
}

for (const [base, width, height] of [['/', 1440, 900], ['/interference/', 1024, 640]] as const) {
  test(`Empty workspace at ${base} (${width} × ${height})`, async t => {
    const page = await workspace(t, base, width, height)
    await checkFonts(page)
    await page.reload()
    await checkFonts(page)
    await checkCommands(page)
    await checkLayout(page, width, height)
    await checkEmptyState(page)

    await page.setViewportSize({ width: 640, height: 300 })
    const tabs = page.getByRole('tablist')
    const header = await tabs.boundingBox()
    await page.getByRole('button', { name: 'Dithering' }).scrollIntoViewIfNeeded()
    assert.ok(await page.getByRole('tabpanel').evaluate(el => el.scrollTop > 0))
    assert.deepEqual(await tabs.boundingBox(), header)
    assert.equal(await page.evaluate(() => window.scrollY), 0)
  })
}

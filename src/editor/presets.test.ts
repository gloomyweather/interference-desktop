import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parsePresets } from '../platform/presets.ts'
import { compileAdjustments } from '../render/adjustments.ts'
import { analyze, enhance, fromPhoto, paletteTransfer } from './analysis.ts'
import { edit, initialHistory } from './history.ts'
import { neutralAdjustments, sameAdjustments } from './parameters.ts'
import { builtIns, interpolate, type Selection } from './presets.ts'

test('Analysis weights opacity, handles empty images and gives repeatable corrections for dark and bright scenes', () => {
  const hidden = analyze(new Uint8ClampedArray([255, 0, 0, 0]))
  assert.equal(hidden, undefined)
  assert.equal(enhance(neutralAdjustments, hidden), neutralAdjustments)
  const dark = analyze(new Uint8ClampedArray([0, 0, 0, 200, 90, 90, 90, 100, 255, 0, 0, 0]))!
  assert.equal(dark.red, 30)
  const bright = analyze(new Uint8ClampedArray([218, 210, 218, 255, 244, 241, 238, 255]))!
  const enhanced = enhance(neutralAdjustments, bright)
  assert.ok(enhanced.brightness < 0 && enhanced.contrast > 0)
  assert.deepEqual(enhance(enhanced, bright), enhanced)
  assert.ok(enhance(neutralAdjustments, dark).brightness > 0)
  assert.ok(fromPhoto(dark).blackAndWhite)
})

test('Palette mapping matches means and preserves the rendering order of older presets', () => {
  const source = new Uint8ClampedArray([50, 80, 110, 255, 90, 120, 150, 255])
  const target = new Uint8ClampedArray([120, 90, 60, 255, 160, 130, 100, 255])
  const transfer = paletteTransfer(analyze(source)!, analyze(target)!)
  const values = { ...neutralAdjustments, transfer }
  const output = new Uint8ClampedArray(source.length)
  compileAdjustments(values)!(source, output)
  assert.deepEqual(output, target)
  assert.ok(!sameAdjustments(values, neutralAdjustments))
  assert.ok(sameAdjustments(values, structuredClone(values)))
  const expected = new Uint8ClampedArray(source.length)
  compileAdjustments({ ...neutralAdjustments, brightness: 12 })!(target, expected)
  compileAdjustments({ ...values, brightness: 12 })!(source, source)
  assert.deepEqual(source, expected)

  const exposed = new Uint8ClampedArray(4)
  const gray = new Uint8ClampedArray([100, 100, 100, 255])
  const tone = { ...neutralAdjustments, exposure: 2 }
  compileAdjustments(tone)!(gray, exposed)
  const warm = new Uint8ClampedArray([130, 110, 90, 255])
  const afterTone = paletteTransfer(analyze(exposed)!, analyze(warm)!)
  compileAdjustments({ ...tone, paletteTransfer: afterTone })!(gray, gray)
  assert.deepEqual(gray, warm)
})

test('Preset preview always starts from the committed snapshot. Zero and cancel preserve the future', () => {
  const rotated = edit(initialHistory, { apply: { ...initialHistory.current.geometry, turns: 1 } })
  const before = edit(edit(rotated, { blackAndWhite: true }), 'undo')
  const preset: Selection = { kind: 'custom', name: 'Test', intensity: 30, values: {
    ...neutralAdjustments, exposure: 1, blackAndWhite: true,
    dithering: { ...neutralAdjustments.dithering, enabled: true, intensity: 80 },
  } }
  const preview = edit(before, { preset })
  assert.equal(preview.current, before.current)
  assert.equal(preview.draft!.edits.adjustments.saturation, -30)
  assert.equal(preview.draft!.edits.adjustments.dithering.intensity, 24)
  assert.deepEqual(edit(preview, 'cancel'), before)
  const zero = edit(preview, { preset: { ...preset, intensity: 0 } })
  assert.deepEqual(edit(zero, 'commit'), before)
  const half = edit(preview, { preset: { ...preset, intensity: 50 } })
  const applied = edit(half, 'commit')
  assert.equal(applied.current.adjustments.exposure, 0.5)
  assert.equal(applied.current.geometry, rotated.current.geometry)
  assert.equal(applied.current.local, rotated.current.local)
  assert.equal(applied.future.length, 0)
  assert.equal(edit(applied, 'undo').current, before.current)
  for (const { values } of builtIns) {
    const target = { ...neutralAdjustments, ...values }
    assert.equal(interpolate(neutralAdjustments, target, 100), target)
    assert.equal(interpolate(neutralAdjustments, target, 0), neutralAdjustments)
  }
})

test('Versioned presets identify bad records and reject unsupported versions', () => {
  const preset = { name: 'Test', values: neutralAdjustments }
  const parse = (values: unknown) => parsePresets(JSON.stringify({ version: 1, presets: [{ ...preset, values }] }))
  assert.deepEqual(parse(neutralAdjustments), { items: [preset], damaged: 0 })
  const transfer = { light: 1.2, color: 0.9, red: 5, green: -3, blue: 8 }
  const withTransfer = { ...neutralAdjustments, transfer, paletteTransfer: transfer }
  assert.deepEqual(parse(withTransfer), { items: [{ ...preset, values: withTransfer }], damaged: 0 })
  for (const values of [
    null, {}, { brightness: 101 }, { exposure: 0.123 }, { grainSeed: null },
    { dithering: { ...neutralAdjustments.dithering, method: 'constructor' } },
    { transfer: { light: 1, color: 2, red: 255, blue: '0', green: 0 } },
    { paletteTransfer: { ...transfer, light: -1 } },
  ]) assert.deepEqual(parse(values && Object.keys(values).length ? { ...neutralAdjustments, ...values } : values),
    { items: [], damaged: 1 })
  assert.throws(() => parsePresets(JSON.stringify({ version: 2, presets: [preset] })))
  assert.deepEqual(parsePresets(JSON.stringify({ version: 1, presets: [preset, preset, { ...preset, name: '  ' }, null] })),
    { items: [preset], damaged: 3 })
})

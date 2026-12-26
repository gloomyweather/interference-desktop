import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initialHistory } from './history.ts'
import { validEdits } from './validation.ts'

const original = initialHistory.current
const size = { width: 96, height: 64 }
const point = { x: 86, y: 33 }
const area = { center: point, radiusX: 24, radiusY: 16, feather: 60 }
const stroke = { diameter: 14, feather: 0, points: [point] }
const brush = { id: '1', tool: 'brush', exposure: -1.25, strokes: [stroke] }
const selective = { id: '2', tool: 'selective', exposure: 2, saturation: -55, blur: 20, area }
const redEye = { id: '3', tool: 'redEye', strength: 10, area }
const healing = { id: '4', tool: 'healing', stroke, donor: point }

test('Restoring a snapshot validates crop in rotated coordinates and all masks in source coordinates', () => {
  const crop = { x: 8, y: 42, width: 56, height: 54 }
  const geometry = { ...original.geometry, turns: 1, aspect: '5:4', crop }
  const local = [brush, selective, redEye, healing]
  const edits = { ...original, geometry, local }
  assert.ok(validEdits(structuredClone(edits), size))
  for (const bad of [{ turns: 0 }, { turns: 4 }, { aspect: '2:0' }, { mirrored: 1 }, { horizontal: NaN },
    { crop: null }, { crop: { ...crop, x: -1 } }, { crop: { ...crop, height: 0 } }, { crop: { ...crop, width: 57 } }]) {
    assert.equal(validEdits({ ...edits, geometry: { ...geometry, ...bad } }, size), false)
  }
  for (const bad of [null, {}, { ...brush, id: '0' }, { ...brush, tool: 'unknown' }, { ...brush, strokes: [] },
    { ...brush, strokes: [{ ...stroke, points: new Array(1) }] }, { ...healing, donor: { ...point, x: 97 } },
    { ...selective, blur: Infinity }, { ...redEye, strength: 105 }, { ...redEye, area: { ...area, radiusY: -1 } }]) {
    assert.equal(validEdits({ ...edits, local: [bad] }, size), false)
  }
  assert.equal(validEdits({ ...edits, local: [brush, brush] }, size), false)
})

test('Stored Lab and Tone / FX must be complete, in range and use known choices', () => {
  assert.ok(validEdits(original, size))
  for (const bad of [null, {}, { ...original, adjustments: null }, { ...original, lab: null }, { ...original, local: {} }]) {
    assert.equal(validEdits(bad, size), false)
  }
  for (const bad of [{ characterSize: 0 }, { customColors: [1, 1] }, { customColors: [0, 0x1000000] },
    { customColors: new Array(2) }, { sortAxis: 'constructor' }, { sorting: null }, { permutationSeed: 10000 },
    { character: 'other' }, { display: 'toString' }]) {
    assert.equal(validEdits({ ...original, lab: { ...original.lab, ...bad } }, size), false)
  }
  const bad = { ...original.adjustments, dithering: { ...original.adjustments.dithering, pixelSize: 0 } }
  assert.equal(validEdits({ ...original, adjustments: bad }, size), false)
})

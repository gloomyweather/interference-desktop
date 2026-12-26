import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exposureLevels, applyLevels } from './exposure.ts'

test('Exposure changes linear light on a grey scale and preserves alpha and source bytes', () => {
  const scale = [0, 10, 64, 128, 192, 255]
  const rgba = (values: number[]) => new Uint8ClampedArray(values.flatMap((v, i) => [v, v, v, i * 51]))
  const source = rgba(scale)
  const output = new Uint8ClampedArray(source.length)
  applyLevels(source, output, exposureLevels(1))
  assert.deepEqual(output, rgba([0, 18, 90, 176, 255, 255]))
  applyLevels(source, output, exposureLevels(-1))
  assert.deepEqual(output, rgba([0, 5, 44, 92, 140, 188]))
  applyLevels(source, output, exposureLevels(0))
  assert.deepEqual(output, rgba(scale))
  assert.deepEqual(source, rgba(scale))
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { neutralAdjustments, type Adjustments } from '../editor/parameters.ts'
import { compileAdjustments } from './adjustments.ts'

function corrected(input: number[], settings: Partial<Adjustments>) {
  const source = new Uint8ClampedArray(input)
  const output = new Uint8ClampedArray(source.length)
  const apply = compileAdjustments({ ...neutralAdjustments, ...settings })
  assert.ok(apply)
  apply(source, output)
  assert.deepEqual([...source], input)
  const strip = source.slice()
  apply(strip, strip)
  assert.deepEqual(strip, output)
  assert.deepEqual(output.filter((_, i) => i % 4 === 3), source.filter((_, i) => i % 4 === 3))
  return [...output]
}

function ramp(settings: Partial<Adjustments>) {
  const pixels = Array.from({ length: 256 }, (_, i) => [i, i, i, 255 - i]).flat()
  const output = corrected(pixels, settings)
  return output.filter((value, i) => {
    if (i % 4 !== 0) return false
    assert.equal(value, output[i + 1])
    assert.equal(value, output[i + 2])
    if (i) assert.ok(value >= output[i - 4]!, `Tone reversal at level ${i / 4}`)
    return true
  })
}

test('Tone controls keep grey ramps ordered, with separate midtone, shadow, highlight and endpoint ranges', () => {
  assert.equal(compileAdjustments(neutralAdjustments), undefined)
  for (const sign of [-1, 1]) {
    const amount = sign * 100
    const brightness = ramp({ brightness: amount })
    assert.ok(sign * (brightness[128]! - 128) > 0)
    const contrast = ramp({ contrast: amount })
    assert.ok(sign * (contrast[192]! - contrast[64]! - 128) > 0)
    assert.equal(contrast[128], 128)
    const brilliant = ramp({ brilliance: amount })
    assert.ok(sign * (brilliant[32]! - 32) > 0)
    assert.ok(sign * (brilliant[224]! - 224) < 0)
    assert.ok(sign * (brilliant[144]! - brilliant[112]! - 32) > 0)
    for (const [parameter, target, untouched] of [
      ['shadows', 64, [0, 192, 255]], ['highlights', 192, [0, 64, 255]],
      ['blacks', 16, [64, 128, 192]], ['whites', 239, [64, 128, 191]],
    ] as const) {
      const values = ramp({ [parameter]: amount })
      assert.ok(sign * (values[target]! - target) > 0, parameter)
      for (const i of untouched) assert.equal(values[i], i, parameter)
    }
  }
})

test('Whites still changes the top of the tonal range after earlier corrections lower it', () => {
  for (const settings of [{ exposure: -1 }, { brightness: -100 }, { contrast: -100 }, { exposure: -1, contrast: -100 }]) {
    const original = ramp(settings)
    const darker = ramp({ ...settings, whites: -100 })
    const brighter = ramp({ ...settings, whites: 100 })
    assert.ok(darker[255]! < original[255]!, JSON.stringify(settings))
    assert.ok(brighter[255]! > original[255]!, JSON.stringify(settings))
    assert.equal(darker[128], original[128])
    assert.equal(brighter[128], original[128])
  }
})

test('Blacks still changes the bottom of the tonal range after earlier corrections raise it', () => {
  for (const settings of [{ brightness: 100 }, { contrast: -100 }]) {
    const original = ramp(settings)
    const darker = ramp({ ...settings, blacks: -100 })
    const brighter = ramp({ ...settings, blacks: 100 })
    assert.ok(darker[0]! < original[0]!, JSON.stringify(settings))
    assert.ok(brighter[0]! > original[0]!, JSON.stringify(settings))
    assert.deepEqual(darker.slice(128), original.slice(128))
    assert.deepEqual(brighter.slice(128), original.slice(128))
  }
})

test('Highlights and Shadows still change their respective halves at −3 EV', () => {
  const original = ramp({ exposure: -3 })
  for (const [parameter, target, opposite] of [
    ['highlights', 192, 64], ['shadows', 64, 192],
  ] as const) {
    for (const sign of [-1, 1]) {
      const values = ramp({ exposure: -3, [parameter]: sign * 100 })
      assert.ok(sign * (values[target]! - original[target]!) > 0, parameter)
      for (const i of [0, opposite, 255]) assert.equal(values[i], original[i], parameter)
    }
  }
})

test('Monochrome stays monotone between adjacent fractional luminance levels on a colour gradient', () => {
  ramp({ tint: 100, contrast: -100, blackAndWhite: true })
  const gradient = Array.from({ length: 256 }, (_, r) => [r, 120, 128, 255]).flat()
  for (const settings of [
    { contrast: -100 }, { brightness: 100 }, { shadows: 100 }, { highlights: -100 },
    { exposure: -3, brilliance: 100, brightness: 100, contrast: -100, shadows: 100, highlights: -100, whites: -100, blacks: 100 },
    { exposure: 3, brilliance: -100, brightness: -100, contrast: 100, shadows: -100, highlights: 100, whites: 100, blacks: -100 },
  ]) {
    ramp(settings)
    const output = corrected(gradient, { ...settings, blackAndWhite: true })
    for (let i = 4; i < output.length; i += 4) {
      assert.ok(output[i]! >= output[i - 4]!, `Reversed at red level ${i / 4}`)
    }
  }
})

test('Saturation scales chroma, Vibrance favours muted colours and the two balance axes are independent', () => {
  const muted = [140, 120, 100, 128], vivid = [240, 40, 0, 255], grey = [128, 128, 128, 64]
  const chart = [...muted, ...vivid, ...grey]
  assert.deepEqual(corrected(chart, { saturation: -100 }),
    [123, 123, 123, 128, 80, 80, 80, 255, ...grey])
  const saturated = corrected(chart, { saturation: 100 })
  assert.ok(saturated[0]! > muted[0]! && saturated[2]! < muted[2]!)
  assert.deepEqual(saturated.slice(-4), grey)
  for (const sign of [-1, 1]) {
    const vibrant = corrected(chart, { vibrance: 100 * sign })
    assert.ok(sign * (vibrant[0]! - muted[0]!) > 0 && sign * (vibrant[2]! - muted[2]!) < 0)
    assert.deepEqual(vibrant.slice(4), [...vivid, ...grey])
    const warm = corrected(grey, { warmth: 100 * sign })
    assert.ok(sign * (warm[0]! - warm[1]!) > 0 && sign * (warm[1]! - warm[2]!) > 0)
    const tint = corrected(grey, { tint: 100 * sign })
    assert.ok(sign * (tint[0]! - tint[1]!) > 0)
    assert.equal(tint[0], tint[2])
  }
})

export function exposureLevels(ev: number) {
  // Convert each distinct sRGB level once. One stop doubles linear light.
  const gain = 2 ** ev
  const levels = new Uint8ClampedArray(256)
  for (let i = 0; i < levels.length; i++) {
    const s = i / 255
    const light = gain * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
    const encoded = light <= 0.0031308 ? 12.92 * light : 1.055 * light ** (1 / 2.4) - 0.055
    levels[i] = Math.round(encoded * 255)
  }

  return levels
}

export function applyLevels(source: Uint8ClampedArray, output: Uint8ClampedArray, levels: Uint8ClampedArray) {
  for (let i = 0; i < source.length; i += 4) {
    output[i] = levels[source[i]!]!
    output[i + 1] = levels[source[i + 1]!]!
    output[i + 2] = levels[source[i + 2]!]!
    output[i + 3] = source[i + 3]!
  }
}

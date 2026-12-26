// The target covers a region of the source. Include one source pixel
// around it wherever possible so only the image edges clamp the kernel.
export function sharpen(source: ImageData, target: ImageData, amount: number, x = 0, y = 0) {
  const input = source.data, output = target.data
  const stride = source.width * 4
  const gain = amount / (400 * 255)
  const luma = (i: number) => 0.2126 * input[i]! + 0.7152 * input[i + 1]! + 0.0722 * input[i + 2]!
  let out = 0
  for (let row = y; row < y + target.height; row++) {
    const above = row === 0 ? 0 : stride
    const below = row === source.height - 1 ? 0 : stride
    // Each horizontal neighbour becomes the next centre.
    let previous = luma(row * stride + Math.max(0, x - 1) * 4)
    let center = luma(row * stride + x * 4)
    for (let col = x; col < x + target.width; col++) {
      const i = row * stride + col * 4
      const left = col === 0 ? i : i - 4
      const right = col === source.width - 1 ? i : i + 4
      const top = i - above, bottom = i + below
      const next = luma(right)
      // Weight differences by the neighbour's alpha. Transparent colour
      // contributes nothing and a constant visible colour stays constant.
      const delta = gain * (
        (center - previous) * input[left + 3]! + (center - next) * input[right + 3]! +
        (center - luma(top)) * input[top + 3]! + (center - luma(bottom)) * input[bottom + 3]!
      )
      output[out++] = input[i]! + delta
      output[out++] = input[i + 1]! + delta
      output[out++] = input[i + 2]! + delta
      output[out++] = input[i + 3]!
      previous = center
      center = next
    }
  }
}

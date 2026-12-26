export function createSurface(width: number, height: number, willReadFrequently = false) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently })
  if (!context) throw new Error('Canvas unavailable')
  return context
}

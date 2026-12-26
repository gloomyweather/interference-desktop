export const methods = {
  bayer: 'Bayer',
  floydSteinberg: 'Floyd–Steinberg',
  atkinson: 'Atkinson',
  blueNoise: 'Blue Noise',
}

export const palettes = {
  grayscale4: '4 Grays',
  monochrome: 'Black & White',
  gameBoy: 'Game Boy',
  retro16: 'Retro 16-Color',
}

export interface Dithering {
  readonly enabled: boolean
  readonly method: keyof typeof methods
  readonly palette: keyof typeof palettes
  readonly pixelSize: number
  readonly intensity: number
}

export const ditheringPresets = [
  { label: 'Ordered (Bayer)', method: 'bayer', palette: 'grayscale4' },
  { label: 'Floyd–Steinberg', method: 'floydSteinberg', palette: 'grayscale4' },
  { label: 'Atkinson', method: 'atkinson', palette: 'grayscale4' },
  { label: 'Blue Noise', method: 'blueNoise', palette: 'grayscale4' },
  { label: 'Monochrome', method: 'bayer', palette: 'monochrome' },
  { label: 'Game Boy', method: 'bayer', palette: 'gameBoy' },
  { label: 'Retro 16-Color', method: 'floydSteinberg', palette: 'retro16' },
] as const satisfies readonly ({ label: string } & Pick<Dithering, 'method' | 'palette'>)[]

export const defaultDithering: Dithering = {
  enabled: false, method: 'bayer', palette: 'grayscale4', pixelSize: 1, intensity: 100,
}

export function hasDithering(settings: Dithering) {
  return settings.enabled && settings.intensity > 0
}

export function sameDithering(a: Dithering, b: Dithering) {
  return a === b || (a.enabled === b.enabled && a.method === b.method && a.palette === b.palette &&
    a.pixelSize === b.pixelSize && a.intensity === b.intensity)
}

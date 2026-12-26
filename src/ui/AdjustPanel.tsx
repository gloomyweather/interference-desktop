import { Aperture, Blend, Grid2X2, SunMedium } from 'lucide-react'
import type { Editor } from '../app/useEditor'
import { defaultDithering, ditheringPresets, methods, palettes, type Dithering } from '../editor/dithering'
import { colorParameters, detailParameters, neutralAdjustments, toneParameters } from '../editor/parameters'
import { PrecisionSlider } from './PrecisionSlider'
import { AdjustmentSections, ChoiceChips, ToggleSwitch } from './AdjustmentControls'

const sections = [
  { label: 'Light & Tone', Icon: SunMedium, sliders: toneParameters },
  { label: 'Color', Icon: Blend, sliders: colorParameters, toggle: 'Black & White' },
  { label: 'Detail & Effects', Icon: Aperture, sliders: detailParameters },
  { label: 'Dithering', Icon: Grid2X2, dither: true },
]

function DitheringControls({ editor }: { editor: Editor }) {
  const { dispatch, adjustments: { dithering } } = editor
  const { enabled, method, palette, pixelSize, intensity } = dithering
  const defaultLevels = pixelSize === defaultDithering.pixelSize && intensity === defaultDithering.intensity
  return (
    <>
      <ToggleSwitch label="Enable Dithering" checked={enabled}
        onChange={enabled => dispatch({ dithering: { enabled } })}
        onReset={() => dispatch({ dithering: { enabled: false } })} />
      {enabled && <>
        <fieldset className="control-choices">
          <legend>Preset</legend>
          <div className="selection-chips">
            {ditheringPresets.map(preset =>
              <button key={preset.label}
                aria-pressed={defaultLevels && preset.method === method && preset.palette === palette}
                onClick={() => dispatch({ ditherPreset: preset })}>{preset.label}</button>)}
          </div>
        </fieldset>
        <ChoiceChips<Dithering['method']> label="Method" options={methods} selected={method}
          onChange={method => dispatch({ dithering: { method } })} />
        <ChoiceChips<Dithering['palette']> label="Palette" options={palettes} selected={palette}
          onChange={palette => dispatch({ dithering: { palette } })} />
        <PrecisionSlider editor={editor} parameter="pixelSize" />
        <PrecisionSlider editor={editor} parameter="intensity" />
      </>}
    </>
  )
}

export function AdjustPanel({ editor }: { editor: Editor }) {
  return (
    <AdjustmentSections editor={editor} tab="Tone / FX" sections={sections}>
      {({ sliders, toggle, dither }) => <>
        {sliders?.map(parameter => <PrecisionSlider key={parameter} editor={editor} parameter={parameter} />)}
        {toggle && <ToggleSwitch label={toggle}
          checked={editor.adjustments.blackAndWhite}
          onChange={blackAndWhite => editor.dispatch({ blackAndWhite })}
          onReset={() => editor.dispatch({ blackAndWhite: neutralAdjustments.blackAndWhite })} />}
        {dither && <DitheringControls editor={editor} />}
      </>}
    </AdjustmentSections>
  )
}

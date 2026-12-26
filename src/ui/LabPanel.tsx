import { Monitor, Shuffle, TextCursor } from 'lucide-react'
import { useId, useState } from 'react'
import type { Editor } from '../app/useEditor'
import { characterModes, defaultLab, displays, permutationDirections, quantizationModes, sortingAxes, sortingKeys } from '../editor/lab'
import { AdjustmentSections, ChoiceChips, ToggleSwitch } from './AdjustmentControls'
import { ParameterLabel } from './ParameterLabel'
import { PrecisionSlider } from './PrecisionSlider'
import './lab.css'

function revealError(message: HTMLParagraphElement | null) {
  message?.scrollIntoView({ block: 'nearest' })
}

function CustomPalette({ editor }: { editor: Editor }) {
  const { dispatch, lab: { customColors } } = editor
  const errorId = useId()
  const [draft, setDraft] = useState<{ base: readonly number[], text: string, invalid?: boolean }>()
  const active = draft?.base === customColors ? draft : undefined
  const text = active?.text ?? customColors.map(color => '#' + color.toString(16).padStart(6, '0')).join(', ')
  return (
    <form className="lab-palette" onSubmit={event => {
      event.preventDefault()
      const entries = text.trim().split(/[\s,]+/)
      const colors = entries.map(color => Number.parseInt(color.slice(1), 16))
      if (colors.length < 2 || colors.length > 16 || new Set(colors).size !== colors.length ||
        entries.some(color => !/^#[0-9a-f]{6}$/i.test(color))) {
        setDraft({ base: customColors, text, invalid: true })
        return
      }
      dispatch({ lab: { customColors: colors } })
      setDraft(undefined)
    }}>
      <div className="parameter">
        <ParameterLabel label="Custom colors" onReset={() => {
          setDraft(undefined)
          dispatch({ lab: { customColors: defaultLab.customColors } })
        }} />
      </div>
      <input aria-label="Custom colors" value={text} onChange={event => setDraft({ base: customColors, text: event.target.value })}
        aria-invalid={active?.invalid} aria-describedby={active?.invalid ? errorId : undefined}
        autoComplete="off" spellCheck={false} />
      <button type="submit">Apply Palette</button>
      {active?.invalid && <p ref={revealError} id={errorId} role="alert">
        Enter 2–16 distinct colors in #RRGGBB format, separated by commas.
      </p>}
    </form>
  )
}

function AlgorithmicEffects({ editor }: { editor: Editor }) {
  const { dispatch, lab } = editor
  return (
    <>
      <ToggleSwitch label="Pixel Sorting" checked={lab.sorting}
        onChange={sorting => dispatch({ lab: { sorting } })}
        onReset={() => dispatch({ lab: { sorting: false } })} />
      {lab.sorting && <>
        <ChoiceChips label="Sort Direction" options={sortingAxes} selected={lab.sortAxis}
          onChange={sortAxis => dispatch({ lab: { sortAxis } })} />
        <ChoiceChips label="Sort By" options={sortingKeys} selected={lab.sortKey}
          onChange={sortKey => dispatch({ lab: { sortKey } })} />
        <PrecisionSlider editor={editor} parameter="sortThreshold" />
      </>}
      <ChoiceChips label="Palette Quantization" options={quantizationModes} selected={lab.quantization}
        onChange={quantization => dispatch({ lab: { quantization } })} />
      {lab.quantization === 'automatic' && <PrecisionSlider editor={editor} parameter="paletteSize" />}
      {lab.quantization === 'custom' && <CustomPalette editor={editor} />}
      <ToggleSwitch label="Datamosh Simulation" checked={lab.datamosh}
        onChange={datamosh => dispatch({ lab: { datamosh } })}
        onReset={() => dispatch({ lab: { datamosh: false } })} />
      {lab.datamosh && <>
        <PrecisionSlider editor={editor} parameter="moshAmount" />
        <PrecisionSlider editor={editor} parameter="moshBlock" />
      </>}
      <ToggleSwitch label="Pixel Permutation" checked={lab.permutation}
        onChange={permutation => dispatch({ lab: { permutation } })}
        onReset={() => dispatch({ lab: { permutation: false } })} />
      {lab.permutation && <>
        <ChoiceChips label="Permutation Direction" options={permutationDirections} selected={lab.permutationDirection}
          onChange={permutationDirection => dispatch({ lab: { permutationDirection } })} />
        <PrecisionSlider editor={editor} parameter="permutationAmount" />
        <PrecisionSlider editor={editor} parameter="permutationSeed" />
      </>}
    </>
  )
}

function CharacterArt({ editor }: { editor: Editor }) {
  const { dispatch, lab } = editor
  return (
    <>
      <ChoiceChips label="Character Style" options={characterModes} selected={lab.character}
        onChange={character => dispatch({ lab: { character } })} />
      {lab.character !== 'off' && <PrecisionSlider editor={editor} parameter="characterSize" />}
    </>
  )
}

function DisplayEmulation({ editor }: { editor: Editor }) {
  const { dispatch, lab } = editor
  return (
    <>
      <ChoiceChips label="Display Preset" options={displays} selected={lab.display}
        onChange={display => dispatch({ lab: { display } })} />
      {lab.display === 'crt' && <PrecisionSlider editor={editor} parameter="persistence" />}
    </>
  )
}

const sections = [
  { label: 'Algorithmic Effects', Icon: Shuffle, Controls: AlgorithmicEffects },
  { label: 'Character Art', Icon: TextCursor, Controls: CharacterArt },
  { label: 'Display Emulation', Icon: Monitor, Controls: DisplayEmulation },
]

export function LabPanel({ editor }: { editor: Editor }) {
  return (
    <AdjustmentSections editor={editor} tab="Lab" sections={sections}>
      {({ Controls }) => <Controls editor={editor} />}
    </AdjustmentSections>
  )
}

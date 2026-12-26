import { ChevronRight, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Editor } from '../app/useEditor'
import { ParameterLabel } from './ParameterLabel'

export function AdjustmentSections<Section extends { label: string, Icon: LucideIcon }>({
  editor, tab, sections, children,
}: {
  editor: Editor
  tab: 'Tone / FX' | 'Lab'
  sections: readonly Section[]
  children: (section: Section) => ReactNode
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  if (editor.tool !== 'adjust' || editor.tab !== tab) return null
  const enabled = !!editor.bounds
  return (
    <div className="inspector-body" role="tabpanel" aria-label={tab}>
      {sections.map(section => {
        const { label, Icon } = section
        const expanded = enabled && !collapsed[label]
        return (
          <section key={label}>
            <h2><button disabled={!enabled} aria-expanded={expanded}
              onClick={() => setCollapsed({ ...collapsed, [label]: expanded })}>
              <Icon />{label}<ChevronRight />
            </button></h2>
            {expanded && children(section)}
          </section>
        )
      })}
    </div>
  )
}

export function ToggleSwitch({ label, checked, onChange, onReset }: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  onReset: () => void
}) {
  return (
    <div className="parameter toggle">
      <ParameterLabel label={label} onReset={onReset} />
      <button type="button" role="switch" aria-label={label} aria-checked={checked} onClick={() => onChange(!checked)} />
    </div>
  )
}

export function ChoiceChips<Key extends string>({ label, options, selected, onChange }: {
  label: string
  options: Record<Key, string>
  selected: Key
  onChange: (choice: Key) => void
}) {
  const choices = Object.keys(options) as Key[]
  return (
    <fieldset className="control-choices">
      <legend>{label}</legend>
      <div className="selection-chips" data-short={choices.length === 3}>
        {choices.map(choice =>
          <button type="button" key={choice} aria-pressed={selected === choice} onClick={() => onChange(choice)}>
            {options[choice]}
          </button>)}
      </div>
    </fieldset>
  )
}

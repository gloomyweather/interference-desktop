import { enhance, type Profile } from './analysis.ts'
import { identity, sameGeometry, type Geometry } from './geometry.ts'
import { defaultDithering, type Dithering } from './dithering.ts'
import { defaultLab, isLabParameter, sameLab, type Lab, type LabParameter } from './lab.ts'
import { sameLocalEdit, type LocalEdit } from './local.ts'
import { interpolate, type Selection } from './presets.ts'
import {
  clamp, isAdjustment, isDitherParameter, neutralAdjustments, parameters, sameAdjustments, type Adjustments, type Parameter,
} from './parameters.ts'

export interface Edits {
  readonly geometry: Geometry
  readonly adjustments: Adjustments
  readonly local: readonly LocalEdit[]
  readonly lab: Lab
}

export interface Gesture {
  readonly start: Edits
  readonly arrow?: Parameter
}

interface History {
  past: Edits[]
  current: Edits
  draft?: { gesture: Gesture, edits: Edits, preset?: Selection }
  future: Edits[]
}

const original: Edits = { adjustments: neutralAdjustments, geometry: identity, local: [], lab: defaultLab }

export function sameEdits(a: Edits, b: Edits) {
  return sameAdjustments(a.adjustments, b.adjustments) && sameGeometry(a.geometry, b.geometry) && sameLab(a.lab, b.lab) &&
    (a.local === b.local || a.local.length === b.local.length && a.local.every((edit, i) => sameLocalEdit(edit, b.local[i]!)))
}

export const initialHistory: History = { past: [], current: original, future: [] }

export type Command =
  | 'start' | 'commit' | 'cancel' | 'revert' | 'undo' | 'redo'
  | { startArrow: Parameter }
  | { adjustments: Adjustments }
  | { enhance: Profile, expected: History }
  | { preset: Selection }
  | { apply: Geometry } | { preview: Geometry }
  | { blackAndWhite: boolean }
  | { dithering: Partial<Pick<Dithering, 'enabled' | 'method' | 'palette'>> }
  | { ditherPreset: Pick<Dithering, 'method' | 'palette'> }
  | { lab: Partial<Omit<Lab, LabParameter>> }
  | { local: LocalEdit } | { removeLocal: string }
  | { parameter: Parameter, value: number, autoSize?: number } | { reset: Parameter }

function setParameter(edits: Edits, parameter: Parameter, value: number, autoSize?: number): Edits {
  const adjusted = Number(clamp(parameter, value).toFixed(parameters[parameter].precision))
  if (isLabParameter(parameter)) {
    // A gesture returning to its automatic starting size must preserve Redo.
    const next = parameter === 'characterSize' && adjusted === autoSize ? undefined : adjusted
    return { ...edits, lab: { ...edits.lab, [parameter]: next } }
  }
  if (isDitherParameter(parameter)) {
    const dithering = { ...edits.adjustments.dithering, [parameter]: adjusted }
    return { ...edits, adjustments: { ...edits.adjustments, dithering } }
  }
  return isAdjustment(parameter)
    ? { ...edits, adjustments: { ...edits.adjustments, [parameter]: adjusted } }
    : { ...edits, geometry: { ...edits.geometry, [parameter]: adjusted } }
}

export function edit(state: History, command: Command): History {
  const { past, current, draft, future } = state
  const committed = { past, current, future }
  function start(arrow?: Parameter) {
    return { ...committed, draft: { gesture: { start: current, arrow }, edits: current } }
  }
  function record(next: Edits) {
    if (sameEdits(next, current)) return committed
    return { past: [...past, current], current: next, future: [] }
  }

  switch (command) {
    case 'start': return start()
    // Navigation also sends cancel. Without a draft the pending Auto Enhance
    // analysis still belongs to this exact history.
    case 'cancel': return draft ? committed : state
    case 'commit': return draft ? record(draft.edits) : committed
    case 'revert': return record(original)
    case 'undo':
      if (draft && !draft.preset) return committed
      if (!past.length) return state
      return { past: past.slice(0, -1), current: past.at(-1)!, future: [...future, current] }
    case 'redo':
      if (draft && !draft.preset) return committed
      if (!future.length) return state
      return { past: [...past, current], current: future.at(-1)!, future: future.slice(0, -1) }
    default: {
      if ('startArrow' in command) return start(command.startArrow)
      if ('adjustments' in command) return record({ ...current, adjustments: command.adjustments })
      if ('lab' in command) return record({ ...current, lab: { ...current.lab, ...command.lab } })
      if ('enhance' in command) {
        if (state !== command.expected) return state
        return record({ ...current, adjustments: enhance(current.adjustments, command.enhance) })
      }
      if ('preset' in command) {
        const { preset } = command
        const adjustments = interpolate(current.adjustments, preset.values, preset.intensity)
        const gesture = draft?.preset ? draft.gesture : { start: current }
        return { ...state, draft: { gesture, edits: { ...current, adjustments }, preset } }
      }
      if ('reset' in command) {
        const key = command.reset
        if (isLabParameter(key)) return record({ ...current, lab: { ...current.lab, [key]: defaultLab[key] } })
        return record(setParameter(current, key, parameters[key].default))
      }
      if ('apply' in command) return record({ ...current, geometry: command.apply })
      if ('removeLocal' in command) {
        const local = current.local.filter(item => item.id !== command.removeLocal)
        if (local.length === current.local.length) return committed
        return record({ ...current, local: local.length ? local : original.local })
      }
      if ('local' in command) {
        const previous = draft?.edits ?? current
        const index = previous.local.findIndex(item => item.id === command.local.id)
        const item = previous.local[index]
        if (item && sameLocalEdit(item, command.local)) return state
        const start = current.local[index]
        const next = start && sameLocalEdit(start, command.local) ? start : command.local
        const local = index < 0 ? [...previous.local, next] : previous.local.with(index, next)
        const edits = { ...previous, local: local.length === current.local.length &&
          local.every((value, i) => value === current.local[i]) ? current.local : local }
        return draft ? { ...state, draft: { ...draft, edits } } : record(edits)
      }
      if ('blackAndWhite' in command) {
        return record({ ...current, adjustments: { ...current.adjustments, blackAndWhite: command.blackAndWhite } })
      }
      if ('dithering' in command || 'ditherPreset' in command) {
        const dithering = 'ditherPreset' in command
          ? { ...defaultDithering, method: command.ditherPreset.method, palette: command.ditherPreset.palette, enabled: true }
          : { ...current.adjustments.dithering, ...command.dithering }
        return record({ ...current, adjustments: { ...current.adjustments, dithering } })
      }
      if (!draft) return state
      if ('value' in command && !Number.isFinite(command.value)) return state
      const edits = 'preview' in command
        ? { ...draft.edits, geometry: command.preview }
        : setParameter(draft.edits, command.parameter, command.value,
          current.lab.characterSize === undefined ? command.autoSize : undefined)
      return { ...state, draft: { ...draft, edits } }
    }
  }
}

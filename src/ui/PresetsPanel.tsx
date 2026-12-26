import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Images, Layers, SlidersHorizontal } from 'lucide-react'
import type { Editor } from '../app/useEditor'
import { fromPhoto, paletteTransfer, type Profile } from '../editor/analysis'
import { hasLab } from '../editor/lab'
import { parameters, sameAdjustments, type Adjustments } from '../editor/parameters'
import { builtIns, type Preset, type Selection } from '../editor/presets'
import { loadPresets, recoverPresets, savePresets, watchPresets } from '../platform/presets'
import { readReference } from '../platform/reference'
import { ImageTooLarge } from '../platform/format'
import { requestProfile } from '../render/preview'
import { PrecisionControl } from './PrecisionSlider'
import './presets.css'

const manageActions = ['Rename', 'Duplicate', 'Update from Current', 'Delete'] as const
type Action = { label: 'Create Preset' } | { label: typeof manageActions[number], target: Preset }

function PresetDialog({ action, items, writable, editor, save, close }: {
  action: Action
  items: Preset[]
  writable: boolean
  editor: Editor
  save: (items: Preset[], signal: AbortSignal, selectedName?: string) => Promise<void>
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef<AbortController>(null)
  const { label } = action
  const [name, setName] = useState(() => label === 'Create Preset' ? '' :
    label === 'Duplicate' ? action.target.name.slice(0, 43) + ' copy' : action.target.name)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const naming = label !== 'Delete' && label !== 'Update from Current'
  useLayoutEffect(() => {
    if (editor.previewFailed) dismiss()
    else dialog.current!.showModal()
  }, [editor.previewFailed])
  useLayoutEffect(() => () => saving.current?.abort(), [])

  function dismiss() {
    saving.current?.abort()
    finish()
  }

  function finish() {
    if (!dialog.current) return
    dialog.current.close()
    close()
  }

  async function submit() {
    if (!writable || saving.current) return
    const target = action.label === 'Create Preset' ? undefined : action.target
    const selected = items.find(item => item.name === target?.name)
    if (target && (!selected || !sameAdjustments(selected.values, target.values))) {
      return setError('This preset changed in another tab. Close this dialog and select the preset again.')
    }
    const title = naming ? name.trim() : name
    if (!title) return setError('Enter a preset name.')
    if (naming && items.some(item => item.name === title && (label !== 'Rename' || item !== selected))) {
      return setError('Choose a different name.')
    }

    const controller = new AbortController()
    const { signal } = controller
    saving.current = controller
    setBusy(true)
    setError('')
    try {
      if (label === 'Delete') await save(items.filter(item => item !== selected), signal)
      else {
        const values = label === 'Duplicate' || label === 'Rename' ? action.target.values : editor.adjustments
        const next = { name: title, values }
        const updated = label === 'Create Preset' || label === 'Duplicate' ? [...items, next] :
          items.map(item => item === selected ? next : item)
        await save(updated, signal, title)
      }
      finish()
    } catch {
      if (!signal.aborted) setError('Could not save. Check browser storage or review the updated library and try again.')
    } finally {
      saving.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} className="export-dialog preset-dialog" aria-labelledby="preset-title" aria-busy={busy}
      onCancel={event => { event.preventDefault(); dismiss() }}
      onKeyDown={event => {
        if (event.key !== 'Tab') return
        const controls = event.currentTarget.querySelectorAll<HTMLElement>('input,button:enabled')
        const first = controls[0]!, last = controls[controls.length - 1]!
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next.focus()
        }
      }}>
      <h2 id="preset-title">{label}</h2>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        {(label === 'Create Preset' || label === 'Update from Current') && hasLab(editor.lab) &&
          <div>Presets save Tone / FX settings only. Lab effects stay with this image.</div>}
        {naming ? <input aria-label="Preset name" placeholder="Preset name" maxLength={48} autoFocus
          value={name} readOnly={busy} onChange={event => { setName(event.target.value); setError('') }} /> :
          <div>{label === 'Delete' ? 'Delete' : 'Replace settings with current Tone / FX for'} <bdi>{name}</bdi>?</div>}
        {(!writable || error) && <div role="alert">{writable ? error : 'The preset library is unavailable for editing.'}</div>}
        <footer>
          <button type="button" onClick={dismiss}>Cancel</button>
          <button type="submit" disabled={!writable || busy}>{label === 'Create Preset' ? 'Save Preset' : label}</button>
        </footer>
      </form>
    </dialog>
  )
}

// Slider gestures change the candidate only. Apply owns the history step.
function Intensity({ editor, preset }: { editor: Editor, preset: Selection }) {
  const [start, setStart] = useState<number>()
  const change = (intensity: number) => editor.dispatch({ preset: { ...preset, intensity: Math.round(intensity) } })
  return <PrecisionControl editor={{
    editing: start !== undefined,
    dispatch(command) {
      if (command === 'cancel' && start !== undefined) change(start)
      setStart(command === 'start' ? preset.intensity : undefined)
    },
  }} config={{ ...parameters.intensity, label: preset.kind === 'transfer' ? 'Transfer Strength' : 'Filter Intensity' }}
    current={preset.intensity} onChange={change} onReset={() => change(100)} />
}

function useReference() {
  const request = useRef(0)
  const [image, setImage] = useState<{ profile: Profile, name: string }>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState('')

  useLayoutEffect(() => () => { request.current++ }, [])

  async function load(file: File) {
    const id = ++request.current
    setLoading(true)
    setFailed('')
    try {
      const profile = await readReference(file)
      if (request.current === id) setImage({ profile, name: file.name })
    } catch (error) {
      if (request.current === id) setFailed(error instanceof ImageTooLarge ? error.message :
        'Could not use that reference. Choose a readable JPEG or PNG with visible pixels.')
    } finally {
      if (request.current === id) setLoading(false)
    }
  }

  return { image, loading, failed, load }
}

function usePaletteProfile(editor: Editor, enabled: boolean) {
  const { current, sourceFile } = editor
  const [result, setResult] = useState<{ edits: Editor['current'], profile?: Profile, failed?: boolean }>()
  const cached = result?.edits === current ? result : undefined
  useEffect(() => {
    if (!sourceFile || !enabled || cached) return
    const controller = new AbortController()
    const { signal } = controller
    void requestProfile({ analyze: 'palette', file: sourceFile, edits: current }, signal).then(profile => {
      if (!signal.aborted) setResult({ edits: current, profile })
    }, () => {
      if (!signal.aborted) setResult({ edits: current, failed: true })
    })
    return () => controller.abort()
  }, [sourceFile, enabled, current, cached])
  return cached
}

function referenceLook(kind: 'photo' | 'transfer', current: Adjustments, reference: Profile, source?: Profile): Selection | undefined {
  if (kind === 'photo') return { kind, name: 'Preset from Photo', intensity: 100, values: fromPhoto(reference) }
  if (source) return { kind, name: 'Palette Transfer', intensity: 100,
    values: { ...current, paletteTransfer: paletteTransfer(source, reference) } }
}

function Reference({ editor, reference, source, choose }: {
  editor: Editor
  reference: ReturnType<typeof useReference>
  source: ReturnType<typeof usePaletteProfile>
  choose: (selection: Selection) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const chooseReference = useRef<HTMLButtonElement>(null)
  const { adjustments } = editor.current
  const { image, loading, failed, load } = reference

  function preview(kind: 'photo' | 'transfer') {
    if (!image) return
    const look = referenceLook(kind, editor.current.adjustments, image.profile, source?.profile)
    if (look) choose(look)
  }

  return <section>
    <h2><Images />Palette Transfer</h2>
    <input hidden ref={picker} type="file" aria-label="Reference image" accept="image/jpeg,image/png,.jpg,.jpeg,.png"
      onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void load(file)
      }} />
    <button className="preset-wide" ref={chooseReference} onClick={() => picker.current?.click()}>
      {image ? 'Change Reference' : 'Choose Reference'}
    </button>
    {(adjustments.paletteTransfer || adjustments.transfer) &&
      <button className="preset-wide" disabled={editor.editing || editor.previewFailed} onClick={() => {
        editor.dispatch({ adjustments: { ...adjustments, paletteTransfer: undefined, transfer: undefined } })
        chooseReference.current?.focus()
      }}>Reset Palette Transfer</button>}
    {image && <p>Using <bdi>{image.name}</bdi></p>}
    {loading && <p role="status">Analyzing reference…</p>}
    {failed && <p role="alert">{failed}</p>}
    {image && !source && <p role="status">Preparing palette transfer…</p>}
    {source && !source.profile && <p role={source.failed ? 'alert' : 'status'}>
      {source.failed ? 'Could not analyze the open image for transfer.' : 'The open image has no visible pixels.'}
    </p>}
    {image && <div className="selection-chips">
      <button disabled={loading || editor.previewFailed || !source?.profile} aria-pressed={editor.preset?.kind === 'transfer'}
        onClick={() => preview('transfer')}>Palette Transfer</button>
      <button disabled={loading || editor.previewFailed} aria-pressed={editor.preset?.kind === 'photo'}
        onClick={() => preview('photo')}>
        Create Preset from Photo
      </button>
    </div>}
  </section>
}

export function PresetsPanel({ editor }: { editor: Editor }) {
  const [library, setLibrary] = useState(loadPresets)
  const [recoveryError, setRecoveryError] = useState(false)
  const [recovering, setRecovering] = useState(false)
  const [action, setAction] = useState<Action>()
  const [manage, setManage] = useState(false)
  const [selectedName, setSelectedName] = useState('')
  const items = library?.items ?? []
  const selected = items.find(item => item.name === selectedName) ?? items[0]
  const writable = library?.damaged === 0
  const { preset, dispatch } = editor
  const reference = useReference()
  const source = usePaletteProfile(editor, !!reference.image)
  const usingReference = preset?.kind === 'photo' || preset?.kind === 'transfer'
  const replacingReference = reference.loading && usingReference
  const preview = useRef<HTMLElement>(null)
  const opener = useRef<HTMLElement>(null)
  const create = useRef<HTMLButtonElement>(null)
  const dialogTrigger = useRef<HTMLButtonElement>(null)

  function openDialog(button: HTMLButtonElement, next: Action) {
    dialogTrigger.current = button
    setAction(next)
  }

  useLayoutEffect(() => {
    // Deleting the last preset removes its button in the same commit.
    const trigger = dialogTrigger.current
    if (action || !trigger) return
    dialogTrigger.current = null
    const target = trigger.isConnected ? trigger : create.current
    target?.focus()
  }, [action])

  useEffect(() => watchPresets(next => {
    setLibrary(next)
    setRecoveryError(false)
  }), [])

  useLayoutEffect(() => {
    if (!reference.image || (preset?.kind !== 'photo' && preset?.kind !== 'transfer')) return
    const look = referenceLook(preset.kind, editor.current.adjustments, reference.image.profile, source?.profile)
    if (look) dispatch({ preset: { ...look, intensity: preset.intensity } })
  }, [reference.image])

  async function recover() {
    if (!library?.raw || !library.damaged || recovering) return
    setRecovering(true)
    setRecoveryError(false)
    try {
      setLibrary(await recoverPresets(library.raw, library.items))
    } catch {
      setLibrary(loadPresets())
      setRecoveryError(true)
    } finally {
      setRecovering(false)
    }
  }

  function choose(candidate: Selection) {
    opener.current = document.activeElement as HTMLElement
    dispatch({ preset: candidate })
  }

  useLayoutEffect(() => {
    if (preset) preview.current?.scrollIntoView({ block: 'nearest' })
    else if (opener.current && document.activeElement === document.body) opener.current.focus()
  }, [preset?.kind, preset?.name])

  function choices(kind: 'built-in' | 'custom', options: Preset[]) {
    return <div className="selection-chips">
      {options.map(({ name, values }) => <button key={name} disabled={editor.previewFailed}
        aria-pressed={preset?.kind === kind && preset.name === name}
        onClick={() => {
          if (kind === 'custom') setSelectedName(name)
          choose({ kind, name, intensity: 100, values })
        }}><bdi>{name}</bdi></button>)}
    </div>
  }

  return <div className="inspector-body presets" role="tabpanel" aria-label="Presets"
    onKeyDown={event => {
      // Enter can move focus from an opener to a prefilled form and back.
      if (event.key === 'Enter' && event.repeat) event.preventDefault()
    }}>
    <section>
      <h2><SlidersHorizontal />Photographic</h2>
      {choices('built-in', builtIns.map(({ name, values }) =>
        ({ name, values: { ...editor.current.adjustments, ...values } })))}
    </section>
    {preset && <section ref={preview} className="preset-preview">
      <h2>Preview · <bdi>{preset.name}</bdi></h2>
      <Intensity key={preset.kind + preset.name} editor={editor} preset={preset} />
      <p>Leaving Presets discards this preview.</p>
      <div className="selection-chips">
        <button onClick={() => dispatch('cancel')}>Cancel</button>
        <button className="apply" disabled={replacingReference} onClick={() => dispatch('commit')}>Apply</button>
      </div>
      {writable && <button className="preset-wide" disabled={replacingReference}
        onClick={event => openDialog(event.currentTarget, { label: 'Create Preset' })}>Save as Preset</button>}
    </section>}
    <section>
      <h2><Layers />My Presets</h2>
      {!library && <p role="alert">Cannot read presets. Check browser storage or try a newer version.</p>}
      {!!library?.damaged && <>
        <p role="status">Some saved presets are unreadable. Back up the library to keep editing the readable presets.</p>
        <button className="preset-wide" disabled={recovering} onClick={recover}>Back Up and Recover Presets</button>
      </>}
      {recoveryError && <p role="alert">Could not back up and recover. Check browser storage and try again.</p>}
      {!!items.length && choices('custom', items)}
      {writable && !preset && <>
        <div className="selection-chips">
          <button ref={create} disabled={editor.previewFailed}
            onClick={event => openDialog(event.currentTarget, { label: 'Create Preset' })}>Create Preset</button>
          <button disabled={!selected || editor.previewFailed} aria-expanded={manage && !!selected}
            onClick={() => setManage(!manage)}>Manage Presets</button>
        </div>
        {manage && selected && !editor.previewFailed && <>
          <select aria-label="Manage preset" value={selected.name} onChange={event => setSelectedName(event.target.value)}>
            {items.map(({ name }) => <option key={name} value={name}>
              {name.replace(/ {2,}/g, spaces => '\u00a0'.repeat(spaces.length))}
            </option>)}
          </select>
          <div className="selection-chips">
            {manageActions.map(label =>
              <button key={label} onClick={event => openDialog(event.currentTarget, { label, target: selected })}>{label}</button>)}
          </div>
        </>}
      </>}
    </section>
    <Reference editor={editor} reference={reference} source={source} choose={choose} />
    {action && <PresetDialog action={action} items={items} editor={editor} writable={writable}
      close={() => setAction(undefined)} save={async (next, signal, selectedName) => {
        if (!library || !writable) throw new Error('Library unavailable')
        try {
          setLibrary(await savePresets(library.raw, next, signal))
        } catch (error) {
          if (!signal.aborted) setLibrary(loadPresets())
          throw error
        }
        setSelectedName(selectedName ?? '')
        if (!next.length) setManage(false)
      }} />}
  </div>
}

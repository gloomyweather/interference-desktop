import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '../app/useEditor'
import { retouchParameters, type LocalEdit, type Point } from '../editor/local'

export const retouchTools = {
  brush: 'Adjustment Brush',
  selective: 'Selective',
  healing: 'Healing',
  redEye: 'Red-Eye',
}

export type RetouchTool = keyof typeof retouchTools

type Setting = keyof typeof retouchParameters
type Settings = Record<Setting, number>
type PendingSetting = { tool: RetouchTool, key: Setting, value: number }
const defaults: Settings = {
  diameter: retouchParameters.diameter.default,
  feather: retouchParameters.feather.default,
  exposure: retouchParameters.exposure.default,
  saturation: retouchParameters.saturation.default,
  blur: retouchParameters.blur.default,
  strength: retouchParameters.strength.default,
}

export function useRetouch(editor: Editor) {
  const [tool, setTool] = useState<RetouchTool>('brush')
  const [selection, setSelection] = useState<Partial<Record<RetouchTool, string>>>({})
  const [settings, setSettings] = useState<Record<RetouchTool, Settings>>({
    brush: defaults, selective: defaults, healing: defaults, redEye: { ...defaults, feather: 30 },
  })
  const [draftSetting, setDraftSetting] = useState<PendingSetting>()
  const pendingSetting = useRef<PendingSetting>(null)
  const [showMask, setShowMask] = useState(false)
  const [pickingDonor, setPickingDonor] = useState(false)
  const [donorRejected, setDonorRejected] = useState(false)
  const [donor, setDonor] = useState<Point>()
  const nextId = useRef<number | null>(null)
  if (nextId.current === null) {
    nextId.current = editor.local.reduce((last, mask) => Math.max(last, Number(mask.id)), 0)
  }
  const masks = editor.local.filter(edit => edit.tool === tool)
  const active = masks.find(edit => edit.id === selection[tool])
  const config = draftSetting?.tool === tool
    ? { ...settings[tool], [draftSetting.key]: draftSetting.value }
    : settings[tool]

  useLayoutEffect(() => {
    // The editor can cancel the gesture before the slider receives a release.
    if (!editor.editing && pendingSetting.current) {
      pendingSetting.current = null
      setDraftSetting(undefined)
    }
  }, [editor.editing])

  useEffect(() => {
    if (editor.tool !== 'retouch') {
      setPickingDonor(false)
      setDonorRejected(false)
    }
    if (editor.tool !== 'retouch' || !pickingDonor) return
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setPickingDonor(false)
      setDonorRejected(false)
    }
    document.addEventListener('keydown', dismiss, true)
    return () => document.removeEventListener('keydown', dismiss, true)
  }, [editor.tool, pickingDonor])

  function select(id?: string) {
    setSelection(previous => ({ ...previous, [tool]: id }))
  }

  function chooseTool(next: RetouchTool) {
    if (next === tool) return
    editor.dispatch('cancel')
    setPickingDonor(false)
    setDonorRejected(false)
    setTool(next)
  }

  function updateActive(key: Setting, value: number): LocalEdit | undefined {
    if (!active) return
    if (active.tool === 'brush' && key === 'exposure') return { ...active, exposure: value }
    if (active.tool === 'redEye' && key === 'strength') return { ...active, strength: value }
    if (active.tool !== 'selective') return
    if (key === 'feather') return { ...active, area: { ...active.area, feather: value } }
    if (key === 'exposure' || key === 'saturation' || key === 'blur') return { ...active, [key]: value }
  }

  function setting(key: Setting) {
    if (active?.tool === 'brush' && key === 'exposure') return active.exposure
    if (active?.tool === 'redEye' && key === 'strength') return active.strength
    if (active?.tool === 'selective') {
      if (key === 'feather') return active.area.feather
      if (key === 'exposure' || key === 'saturation' || key === 'blur') return active[key]
    }
    return config[key]
  }

  function saveSetting({ tool, key, value }: PendingSetting) {
    setSettings(previous => ({ ...previous, [tool]: { ...previous[tool], [key]: value } }))
  }

  function changeSetting(key: Setting, value: number, commit = false) {
    const rounded = Number(value.toFixed(retouchParameters[key].precision))
    const update = updateActive(key, rounded)
    if (update) {
      editor.dispatch({ local: update })
    } else {
      const next = { tool, key, value: rounded }
      if (commit) saveSetting(next)
      else {
        pendingSetting.current = next
        setDraftSetting(next)
      }
    }
  }

  function finishSetting(commit: boolean) {
    const pending = pendingSetting.current
    if (!pending) return
    if (commit) saveSetting(pending)
    pendingSetting.current = null
    setDraftSetting(undefined)
  }

  return {
    tool, masks, active, config, setting, changeSetting, finishSetting, chooseTool,
    select, allocateId: () => String(++nextId.current!),
    choosingDonor: tool === 'healing' && pickingDonor,
    donor, donorRejected,
    startDonor() { setPickingDonor(!pickingDonor); setDonorRejected(false) },
    applyDonor(point: Point) { setDonor(point); setPickingDonor(false); setDonorRejected(false) },
    rejectDonor() { setPickingDonor(true); setDonorRejected(true) },
    showMask, setShowMask,
  }
}

export type Retouch = ReturnType<typeof useRetouch>

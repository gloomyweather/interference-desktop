import { Brush, Crosshair, Plus, Trash2 } from 'lucide-react'
import type { Editor } from '../app/useEditor'
import { PrecisionControl } from './PrecisionSlider'
import { retouchParameters } from '../editor/local'
import { retouchTools, type Retouch, type RetouchTool } from './useRetouch'
import './retouch.css'

const controls = {
  brush: ['diameter', 'feather', 'exposure'],
  selective: ['feather', 'exposure', 'saturation', 'blur'],
  healing: ['diameter', 'feather'],
  redEye: ['strength'],
} as const

export function RetouchPanel({ editor, retouch }: { editor: Editor, retouch: Retouch }) {
  const { tool, active, masks } = retouch
  const healing = tool === 'healing'
  const maskName = healing ? 'Active stroke' : 'Active mask'
  const newLabel = healing ? 'New stroke' : 'New mask'
  const itemName = healing ? 'Stroke' : 'Mask'

  return (
    <div className="inspector-body retouch-panel" aria-label="Retouch controls" role="region">
      <section>
        <div className="retouch-heading"><Brush />Retouch &amp; Local</div>
        {editor.labHidden && <p className="retouch-hint" role="status">
          Lab is hidden so you can retouch pixels before they move. Adjust and Export show all effects.
        </p>}
        <div className="selection-chips" role="group" aria-label="Retouch tool">
          {(Object.keys(retouchTools) as RetouchTool[]).map(choice =>
            <button type="button" key={choice} aria-pressed={tool === choice}
              onClick={() => retouch.chooseTool(choice)}>{retouchTools[choice]}</button>)}
        </div>
      </section>
      <section>
        {!!masks.length && <div className="retouch-masks">
          <select aria-label={maskName} value={active?.id ?? ''}
            onChange={event => {
              editor.dispatch('cancel')
              retouch.select(event.currentTarget.value || undefined)
            }}>
            <option value="">{newLabel}</option>
            {masks.map((mask, index) =>
              <option key={mask.id} value={mask.id}>{itemName} {index + 1}</option>)}
          </select>
          <button type="button" aria-label={newLabel} title={newLabel}
            onClick={() => { editor.dispatch('cancel'); retouch.select() }}>
            <Plus />
          </button>
          <button type="button" aria-label={healing ? 'Delete stroke' : 'Delete mask'}
            title={healing ? 'Delete stroke' : 'Delete mask'} disabled={!active || editor.editing}
            onClick={() => { if (active) editor.dispatch({ removeLocal: active.id }) }}>
            <Trash2 />
          </button>
        </div>}
        {healing && <>
          <button className="retouch-source" type="button" aria-pressed={retouch.choosingDonor}
            onClick={() => { editor.dispatch('cancel'); retouch.startDonor() }}>
            <Crosshair />Set Source
          </button>
          {(retouch.choosingDonor || !retouch.donor) && <p className="retouch-hint" role="status">
            {retouch.donorRejected ? 'That area is transparent. Choose another source.'
              : retouch.choosingDonor ? 'Click a clean area in the photo.' : 'Set a source before painting.'}
          </p>}
        </>}
        {controls[tool].map(key => (
          <PrecisionControl key={`${tool}:${key}`} editor={editor} config={retouchParameters[key]}
            current={retouch.setting(key)} onChange={value => retouch.changeSetting(key, value)}
            onEnd={retouch.finishSetting} onReset={() => retouch.changeSetting(key, retouchParameters[key].default, true)} />
        ))}
        <div className="parameter toggle">
          <span>Show Mask</span>
          <button type="button" role="switch" aria-label="Show Mask" aria-checked={retouch.showMask}
            onClick={() => retouch.setShowMask(!retouch.showMask)} />
        </div>
      </section>
    </div>
  )
}

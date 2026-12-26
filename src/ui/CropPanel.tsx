import { ChevronRight, Crop, FlipHorizontal2, FlipVertical2, RotateCw, RotateCcw, Scaling } from 'lucide-react'
import { useState } from 'react'
import type { Editor } from '../app/useEditor'
import { selectAspect } from '../editor/crop'
import { aspects, transform, type Transform } from '../editor/geometry'
import { PrecisionSlider } from './PrecisionSlider'

export function CropPanel({ editor }: { editor: Editor }) {
  const [cropOpen, setCropOpen] = useState(true)
  const [transformOpen, setTransformOpen] = useState(true)
  const { dispatch, geometry, bounds } = editor
  if (!editor.cropping || !bounds) return null
  const apply = (action: Transform) => dispatch({ apply: transform(geometry, bounds, action) })
  const rotatedRatio = !aspects.some(option => option === geometry.aspect)

  return (
    <div className="inspector-body" aria-label="Crop & Transform" role="region">
      <section>
        <div className="crop-heading">
          <h2><button aria-expanded={cropOpen} onClick={() => setCropOpen(!cropOpen)}>
            <Crop />Crop<ChevronRight />
          </button></h2>
          {rotatedRatio && <span className="rotated-ratio">{geometry.aspect}</span>}
          <button aria-label="Reset crop" disabled={!geometry.crop && geometry.aspect === 'Free'}
            onClick={() => dispatch({ apply: { ...geometry, crop: undefined, aspect: 'Free' } })}>
            <RotateCcw />Reset
          </button>
        </div>
        {cropOpen && <div className="selection-chips" role="group" aria-label="Aspect ratio">
          {aspects.map(aspect => (
            <button key={aspect} aria-pressed={aspect === geometry.aspect}
              onClick={() => dispatch({ apply: selectAspect(geometry, bounds, aspect) })}>
              {aspect}
            </button>
          ))}
        </div>}
      </section>
      <section>
        <h2><button aria-expanded={transformOpen} onClick={() => setTransformOpen(!transformOpen)}>
          <Scaling />Transform<ChevronRight />
        </button></h2>
        {transformOpen && <>
          <div className="transforms">
            <button aria-label="Rotate 90° clockwise" onClick={() => apply('rotate')}><RotateCw />Rotate 90°</button>
            <button aria-label="Flip horizontal" title="Flip horizontal" onClick={() => apply('flipHorizontal')}><FlipVertical2 /></button>
            <button aria-label="Flip vertical" title="Flip vertical" onClick={() => apply('flipVertical')}><FlipHorizontal2 /></button>
          </div>
          <PrecisionSlider editor={editor} parameter="straighten" />
          <PrecisionSlider editor={editor} parameter="vertical" />
          <PrecisionSlider editor={editor} parameter="horizontal" />
        </>}
      </section>
    </div>
  )
}

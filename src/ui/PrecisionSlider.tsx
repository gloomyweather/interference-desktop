import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { isAdjustment, isDitherParameter, parameters, type Parameter } from '../editor/parameters'
import { defaultCharacterSize, isLabParameter } from '../editor/lab'
import { useEditGesture } from './useEditGesture'
import { ParameterLabel } from './ParameterLabel'
import type { Editor } from '../app/useEditor'

export function PrecisionSlider({ editor, parameter }: { editor: Editor, parameter: Parameter }) {
  const { dispatch } = editor
  const current = isDitherParameter(parameter) ? editor.adjustments.dithering[parameter]
    : isLabParameter(parameter) ? editor.lab[parameter]
      : isAdjustment(parameter) ? editor.adjustments[parameter] : editor.geometry[parameter]
  const autoSize = parameter === 'characterSize' && editor.dimensions ? defaultCharacterSize(editor.dimensions) : undefined
  const config = parameters[parameter]
  return <PrecisionControl editor={editor} parameter={parameter} config={config} current={current ?? autoSize ?? config.min}
    automatic={current === undefined}
    onChange={value => dispatch({ parameter, value, autoSize })} onReset={() => dispatch({ reset: parameter })} />
}

export function PrecisionControl({ editor, parameter, config, current, automatic, onChange, onReset, onEnd }: {
  editor: Pick<Editor, 'dispatch' | 'editing'>
  parameter?: Parameter
  config: typeof parameters[Parameter]
  current: number
  automatic?: boolean
  onChange: (value: number) => void
  onReset: () => void
  onEnd?: (commit: boolean) => void
}) {
  const { dispatch, editing } = editor
  const { label, min, max, step, unit, page, pixelsPerUnit } = config
  const percent = (value: number) => 100 * (value - min) / (max - min)
  const limit = (value: number) => Math.min(max, Math.max(min, value))
  const slider = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const { drag, beginKey, handlers } = useEditGesture<{
    id: number, x: number, value: number, scrub: boolean, grabOffset: number,
  }>(editor, onEnd)
  const bipolar = min < 0 && max > 0
  const prefix = automatic ? 'Auto ' : bipolar && current > 0 ? '+' : ''
  const text = `${prefix}${current.toFixed(config.precision)}${unit}`

  useLayoutEffect(() => {
    // Once the gesture ends, display the model's snapped position.
    if (!drag.current) slider.current?.style.removeProperty('--slider-drag-position')
  })

  function move(event: PointerEvent) {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return
    const track = slider.current!
    if (active.scrub) {
      const delta = (event.clientX - active.x) * (event.shiftKey ? 0.2 : 1)
      active.value = limit(active.value + delta / pixelsPerUnit)
      active.x = event.clientX
    } else {
      const { left, width } = track.getBoundingClientRect()
      const offset = event.clientX - left - active.grabOffset
      active.value = limit(min + (max - min) * offset / width)
    }
    track.style.setProperty('--slider-drag-position', `${percent(active.value)}%`)
    onChange(active.value)
  }

  function start(event: PointerEvent, scrub: boolean) {
    if (event.button !== 0 || !event.isPrimary || editing) return
    const track = slider.current!
    event.preventDefault()
    track.focus({ preventScroll: true })

    const grabbedThumb = event.target === thumb.current
    let grabOffset = 0
    if (grabbedThumb) {
      const { left, width } = track.getBoundingClientRect()
      grabOffset = event.clientX - (left + width * percent(current) / 100)
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, value: current, scrub, grabOffset }
    dispatch('start')
    if (!scrub && !grabbedThumb) move(event)
  }

  function adjust(event: KeyboardEvent<HTMLDivElement>) {
    const values: Record<string, number> = {
      ArrowLeft: current - step, ArrowDown: current - step, ArrowRight: current + step, ArrowUp: current + step,
      PageDown: current - page, PageUp: current + page, Home: min, End: max,
    }
    const value = values[event.key]
    if (value !== undefined && beginKey(event, parameter)) {
      onChange(limit(value))
    }
  }

  return (
    <div className="precision" onPointerMove={move} {...handlers}>
      <div className="parameter">
        <ParameterLabel label={label} onReset={onReset} />
        <span className="value" data-modified={!automatic && current !== config.default}
          onPointerDown={event => start(event, true)}>{text}</span>
      </div>
      <div ref={slider} className="track" role="slider" aria-label={label} tabIndex={0}
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={current} aria-valuetext={text}
        style={{ '--slider-value': `${percent(current)}%`, '--slider-origin': `${percent(bipolar ? 0 : min)}%` } as CSSProperties}
        onPointerDown={event => start(event, false)} onKeyDown={adjust}>
        <span className="fill" />
        <span ref={thumb} className="thumb" />
      </div>
    </div>
  )
}

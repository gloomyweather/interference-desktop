import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import type { Editor } from '../app/useEditor'
import type { Parameter } from '../editor/parameters'

// One pointer capture or a whole sequence of key repeats owns one draft.
// Escape, history, window blur and render failures can also end it externally.
export function useEditGesture<T extends { id: number }>({ dispatch, editing }: Pick<Editor, 'dispatch' | 'editing'>,
  onEnd?: (commit: boolean) => void) {
  const drag = useRef<T>(null)
  const key = useRef<string>(null)

  useLayoutEffect(() => {
    if (!editing) {
      key.current = null
      drag.current = null
    }
  }, [editing])

  function end(commit: boolean) {
    onEnd?.(commit)
    dispatch(commit ? 'commit' : 'cancel')
  }

  function finish(event: PointerEvent, commit: boolean) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    end(commit)
  }

  function beginKey(event: KeyboardEvent, parameter?: Parameter) {
    event.preventDefault()
    if (drag.current || (key.current && key.current !== event.key)) return false
    if (!key.current) {
      if (event.repeat || editing) return false
      key.current = event.key
      dispatch(parameter && event.key.startsWith('Arrow') ? { startArrow: parameter } : 'start')
    }
    return true
  }

  const handlers = {
    onPointerUp: (event: PointerEvent) => finish(event, true),
    onPointerCancel: (event: PointerEvent) => finish(event, false),
    onLostPointerCapture: (event: PointerEvent) => finish(event, false),
    onKeyUp(event: KeyboardEvent) {
      if (key.current !== event.key) return
      key.current = null
      end(true)
    },
    onBlur() {
      if (drag.current || key.current) end(false)
    },
  }

  return { drag, beginKey, handlers }
}

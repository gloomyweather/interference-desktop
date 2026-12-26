import assert from 'node:assert/strict'
import { test } from 'node:test'
import { edit, initialHistory, sameEdits, type Command } from './history.ts'
import { colorParameters, toneParameters } from './parameters.ts'
import type { LocalEdit } from './local.ts'

const run = (...commands: Command[]) => commands.reduce(edit, initialHistory)

test('One drag commits one edit. Cancel, no-op and undo during a drag preserve redo', () => {
  const ev = (value: number): Command => ({ parameter: 'exposure', value })
  const drag = ['start', ev(1), ev(2), ev(3), 'commit'] as const
  assert.equal(run(...drag).current.adjustments.exposure, 3)
  const undone = run(...drag, 'undo')
  assert.equal(undone.current.adjustments.exposure, 0)
  assert.equal(undone.past.length, 0)
  for (const end of ['cancel', 'undo', 'redo'] as const) {
    assert.deepEqual(run(...drag, 'undo', 'start', ev(4), end), undone)
  }
  assert.deepEqual(run(...drag, 'undo', 'start', ev(1), ev(0), 'commit'), undone)
  assert.equal(run(...drag, 'undo', 'redo').current.adjustments.exposure, 3)
  assert.equal(run(...drag, 'undo', 'start', ev(-8), 'commit', 'redo').current.adjustments.exposure, -5)
  assert.equal(run(...drag, 'revert').current.adjustments.exposure, 0)
  assert.equal(run(...drag, 'revert', 'undo').current.adjustments.exposure, 3)
})

test('Character size distinguishes automatic and fixed values without invisible history entries', () => {
  const size = (value: number): Command => ({ parameter: 'characterSize', value, autoSize: 16 })
  const ascii = { lab: { character: 'ascii' } } as const
  const edited = run(ascii, 'start', size(24), 'commit')
  const automatic = edit(edited, 'undo')
  assert.equal(automatic.current.lab.characterSize, undefined)
  const returned = run(ascii, 'start', size(24), 'commit', 'undo', 'start', size(30), size(16.3), 'commit')
  assert.deepEqual(returned, automatic)
  assert.deepEqual(edit(returned, 'redo'), edited)
  const manual = run(ascii, 'start', size(24), 'commit', 'start', size(16), 'commit')
  assert.equal(manual.current.lab.characterSize, 16)
  const reset = edit(manual, { reset: 'characterSize' })
  assert.equal(reset.current.lab.characterSize, undefined)
  assert.equal(edit(reset, 'undo').current, manual.current)
  assert.deepEqual(edit(reset, 'revert').current, initialHistory.current)
})

test('A reset or cancelled gesture affects only the selected correction, even after crop and monochrome', () => {
  const base = [
    'start', { parameter: 'straighten', value: 12.3 }, 'commit',
    'start', { parameter: 'exposure', value: -1 }, 'commit', { blackAndWhite: true },
  ] as const
  const original = run(...base)
  for (const parameter of [...toneParameters, ...colorParameters]) {
    if (parameter === 'exposure') continue
    const gesture = ['start', { parameter, value: -200 }, { parameter, value: 200 }, 'commit'] as const
    const changed = run(...base, ...gesture)
    assert.deepEqual(changed.current.adjustments, { ...original.current.adjustments, [parameter]: 100 })
    assert.equal(changed.past.length, original.past.length + 1)
    assert.deepEqual(edit(changed, { reset: parameter }).current, original.current)
    const undone = edit(changed, 'undo')
    assert.deepEqual(undone.current, original.current)
    assert.deepEqual(edit(undone, { reset: parameter }), undone)
    const cancelled = run(...base, ...gesture, 'undo', 'start', { parameter, value: 50 }, 'cancel')
    assert.deepEqual(edit(cancelled, 'redo'), changed)
    assert.deepEqual(edit(undone, { blackAndWhite: false }).future, [])
  }
})

test('A brush draft preserves snapshots, local no-ops preserve Redo, and Revert is undoable', () => {
  const first: LocalEdit = {
    id: 'brush', tool: 'brush', exposure: 1,
    strokes: [{ points: [{ x: 8, y: 12 }], diameter: 16, feather: 50 }],
  }
  const stroke = first.strokes[0]!
  const longer = { ...first, strokes: [{ ...stroke, points: [...stroke.points, { x: 12, y: 12 }] }] }
  const committed = run('start', { local: first }, { local: longer }, 'commit')
  assert.equal(committed.past.length, 1)
  assert.deepEqual(committed.current.local, [longer])
  assert.ok(sameEdits(committed.current, structuredClone(committed.current)))
  assert.ok(!sameEdits(committed.current, { ...committed.current, local: [first] }))
  assert.equal(committed.current.adjustments.exposure, 0)
  assert.deepEqual(first.strokes, [stroke])
  assert.deepEqual(stroke.points, [{ x: 8, y: 12 }])

  const adjusted = edit(committed, { local: { ...longer, exposure: 2 } })
  const undone = edit(adjusted, 'undo')
  const draft = edit(edit(undone, 'start'), { local: { ...longer, exposure: 3 } })
  assert.deepEqual(edit(draft, 'cancel'), undone)
  const restored = edit(draft, { local: { ...longer, strokes: [...longer.strokes] } })
  assert.equal(restored.draft?.edits.local, undone.current.local)
  assert.deepEqual(edit(edit(restored, 'commit'), 'redo'), adjusted)

  const removed = edit(adjusted, { removeLocal: 'brush' })
  assert.deepEqual(removed.current.local, [])
  assert.ok(sameEdits(removed.current, initialHistory.current))
  assert.equal(edit(removed, 'undo').current, adjusted.current)
  const reverted = edit(adjusted, 'revert')
  assert.equal(reverted.current, initialHistory.current)
  assert.equal(edit(reverted, 'undo').current, adjusted.current)
})

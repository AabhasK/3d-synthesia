import test from 'node:test'
import assert from 'node:assert/strict'
import { locate, position } from '../src/sheet/layout.ts'

test('performance time handles pickups, exact boundaries, repeats, seeks and the release tail', () => {
  const bars = [0, 1, 0, 2].map((measure, i) => ({ measure, start: i * 2 + 3, end: i * 2 + 5 }))
  assert.equal(locate([], 0), undefined)
  assert.deepEqual(locate(bars, 0), { measure: 0, part: 0 })
  assert.deepEqual(locate(bars, 6), { measure: 1, part: 0.5 })
  assert.deepEqual(locate(bars, 7), { measure: 0, part: 0 })
  assert.deepEqual(locate(bars, 40), { measure: 2, part: 1 })
  assert.deepEqual(locate(bars, 5), { measure: 1, part: 0 })
})

test('cursor stays within a measure, with motion only at a system end', () => {
  const bar = { row: 1, left: 0.25, right: 0.75, last: true }
  assert.deepEqual(position(bar, 0.5, 4, 1, false), { top: 1, x: 0.5, preview: 0 })
  assert.ok(position(bar, 0.95, 4, 1, false).preview > 0)
  assert.equal(position(bar, 1, 4, 1, true).preview, 0)
  assert.equal(position({ ...bar, last: false }, 1, 4, 1, false).preview, 0)
  assert.deepEqual(position(bar, 2, 2, 2, false), { top: 0, x: 0.75, preview: 0 })
  assert.deepEqual(position(bar, -1, 2, 1, false), { top: 1, x: 0.25, preview: 0 })
})

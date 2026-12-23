import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseMidi } from '@openpiano/score'
import { planPerformance } from '../src/fingering/index.ts'
import { printedFingers } from '../src/fingering/printed.ts'
import { prepare, surface } from '../src/stage/motion/action.ts'
import { Performer } from '../src/stage/motion/performer.ts'

// Distances are millimetres. Allow 5 mm of pad-centre error (less than half
// a black key), and flag motion over 65 mm in 1/60 s (3.9 m/s); the fastest leap in
// these pieces needs 60 mm. A resting thumb may hang up to 16 mm in front of the keys and
// stays -10 to 75 degrees from the axis of the hand, except in 1% of frames. Recorded pianists
// keep 98% of their thumbs between -8 and 72 degrees.
const radius = [9.22, 7.28, 7.63, 7.42, 6.35]
for (const id of ['141', '029', '041']) {
  test('Hand motion across piece ' + id, async (t) => {
    const bytes = await readFile(
      new URL('../engine/public/music/classics/' + id + '.mid', import.meta.url),
    )
    const score = parseMidi(Uint8Array.from(bytes).buffer, id)
    const { events } = prepare(planPerformance(score.notes, score.pedals, printedFingers(id)).notes)
    assert.ok(events.length)
    const player = new Performer(events)
    let misses = 0,
      worst = 0,
      jumps = 0,
      step = 0,
      resting = 0,
      outside = 0,
      angles = 0,
      low = Infinity,
      high = -Infinity
    const previous = new Map()
    function inspect(time, frame) {
      player.at(time)
      for (const hand of [player.left, player.right]) {
        for (const value of [
          hand.origin,
          hand.elbow,
          hand.rot,
          hand.armRotation,
          ...hand.pads,
          ...hand.handJoints.flat(),
          ...hand.bones,
        ]) {
          if (!value.toArray().every(Number.isFinite)) assert.fail('Non-finite pose at ' + time)
        }
        if (!frame) continue
        for (const pad of hand.pads) {
          const last = previous.get(pad)
          if (last) {
            const change = pad.distanceTo(last)
            step = Math.max(step, change)
            if (change > 65) jumps++
            last.copy(pad)
          } else previous.set(pad, pad.clone())
        }
        // Unpinned thumb, while another finger is playing. Exclude hand lifts.
        if (hand.tips[0].pin !== 0 || !hand.tips.slice(1).some((tip) => tip.touch)) continue
        resting++
        const pad = hand.pads[0]
        if (pad.z > 16 || pad.z < -151 || Math.abs(pad.x) > 616) outside++
        // Project the thumb base-to-pad vector into the palm's local XZ plane.
        const axis = pad
          .clone()
          .sub(hand.handJoints[0][0])
          .applyQuaternion(hand.rot.clone().invert())
        const angle = (Math.atan2(-axis.x, -axis.z) * 180) / Math.PI
        low = Math.min(low, angle)
        high = Math.max(high, angle)
        if (angle < -10 || angle > 75) angles++
      }
    }
    let next = 0
    for (let frame = 0; frame <= Math.ceil(score.duration * 60); frame++) {
      while (next < events.length && events[next].time <= frame / 60) {
        const note = events[next++]
        inspect(note.time, false)
        const pad = player[note.hand].pads[note.finger - 1]
        const x = note.hand === 'left' ? -pad.x : pad.x
        const y = surface(note.dark, note.touchZ, 1) + radius[note.finger - 1]
        const error = Math.hypot(x - note.x, pad.y - y, pad.z - note.touchZ)
        worst = Math.max(worst, error)
        if (error > 5) misses++
      }
      inspect(frame / 60, true)
    }
    t.diagnostic(
      JSON.stringify({
        id,
        attacks: next,
        misses,
        worst,
        step,
        jumps,
        resting,
        outside,
        angles,
        low,
        high,
      }),
    )
    assert.equal(next, events.length)
    assert.ok(resting > 0)
    assert.ok(outside <= resting * 0.01, outside + ' thumbs away from the keys')
    assert.ok(angles <= resting * 0.01, angles + ' thumbs at an odd angle')
    assert.deepEqual(
      { misses, jumps },
      { misses: 0, jumps: 0 },
    )
  })
}

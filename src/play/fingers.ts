import type { Finger, Hand } from '@openpiano/score'
import keys from '../../engine/packages/motion/src/data/keys.json'
import { x as white } from '../../engine/packages/fingering/src/reach'
import { stretch } from '../fingering/open'
import { home } from '../stage/motion/action'

/** Choose fingers one press at a time. Live playing gives no look at the notes to come. */

export interface Held {
  pitch: number
  finger: Finger
  /** Pressed just now, as part of the same chord. Its finger can still change. */
  fresh?: boolean
}
export interface Place {
  /** The middle of the hand, in millimetres to the right of middle E for the right hand. */
  centre: number
  pitch: number
  finger: Finger
}

/** The hand cannot open two long fingers further than this past their comfort, in white keys. */
const TOO_WIDE = 0.5
/** From this distance on, in white keys, the thumb helps better than two long fingers. */
const THUMB = 4.2
/** They cannot open further than this past `THUMB`. */
const NO_THUMB = 1.5

/** How far the hand opens past its resting shape, in millimetres. Thumb to little finger is a ninth. */
const REACH = 106
/** The widest step for a pass over or under the thumb, in millimetres. */
const PASS = 36

const SETS = Array.from({ length: 32 }, (_, bits) =>
  ([1, 2, 3, 4, 5] as Finger[]).filter((f) => bits & (1 << (f - 1))),
)

/**
 * The fingers for `pitches`, and for the keys that the hand already holds, or undefined when the
 * hand cannot take them all. Fingers never cross. A held key can change its finger.
 */
export function chooseFingers(
  hand: Hand,
  pitches: readonly number[],
  held: readonly Held[],
  last?: Place,
): { fingers: Finger[]; held: Finger[]; place: Place } | undefined {
  const side = hand === 'right' ? 1 : -1
  const where = (pitch: number) => keys[pitch - 21].x * side
  // In the frame of the hand, the thumb is always at the low end.
  const count = pitches.length
  const keysDown = [...pitches, ...held.map((h) => h.pitch)]
    .map((pitch, i) => ({ pitch, i, x: where(pitch) }))
    .sort((a, b) => a.x - b.x)
  let best: { cost: number; set: Finger[]; centre: number } | undefined
  for (const set of SETS) {
    if (set.length !== keysDown.length) continue
    const all = keysDown.map((key, k) => ({ ...key, finger: set[k] }))
    const centres = all.map((n) => n.x - home[n.finger - 1])
    const low = Math.min(...centres)
    const high = Math.max(...centres)
    if (high - low > REACH) continue
    let open = 0
    let wide = 0
    for (const [i, a] of all.entries())
      for (const b of all.slice(i + 1)) {
        const distance = Math.abs(white[b.pitch] - white[a.pitch])
        open = Math.max(open, stretch(a.finger, b.finger, distance))
        if (a.finger !== 1 && b.finger !== 1) wide = Math.max(wide, distance - THUMB)
      }
    if (open > TOO_WIDE || wide > NO_THUMB) continue
    const centre = (low + high) / 2
    let cost = 0.6 * (high - low) + 60 * open + 40 * wide
    const { black } = keys[all[0].pitch - 21]
    // The thumb goes deep into the keys for a black one. That leaves no room for long fingers on
    // white keys close to it.
    if (set[0] === 1 && black && all.length > 1) {
      const next = all[1]
      if (!keys[next.pitch - 21].black && next.x - all[0].x < 40) cost += 30
    }
    for (const { pitch, finger, i } of all) {
      if (keys[pitch - 21].black) cost += finger === 1 ? 14 : finger === 5 ? 6 : 0
      const old = held[i - count]
      if (old && old.finger !== finger) cost += old.fresh ? 3 : 35
    }
    if (last) {
      cost += 0.35 * Math.abs(centre - last.centre)
      if (all.length === 1) {
        const up = all[0].x - where(last.pitch)
        const f = set[0]
        if (up === 0) cost += f === last.finger ? 0 : 12
        else if (f === last.finger) cost += 45
        else if (up > 0 !== f > last.finger) {
          // Only a thumb passes under the hand, and only a long finger passes over the thumb.
          const passes = up > 0 ? f === 1 : last.finger === 1 && (f === 3 || f === 4)
          cost += passes && Math.abs(up) < PASS ? 4 : 90
        }
      }
    } else if (all.length === 1) cost += 4 * Math.abs(set[0] - 3)
    if (!best || cost < best.cost) best = { cost, set, centre }
  }
  if (!best) return
  const fingers: Finger[] = []
  for (const [k, key] of keysDown.entries()) fingers[key.i] = best.set[k]
  const top = keysDown.findLastIndex((key) => key.i < count)
  return {
    fingers: fingers.slice(0, count),
    held: fingers.slice(count),
    place: { centre: best.centre, pitch: keysDown[top].pitch, finger: best.set[top] },
  }
}

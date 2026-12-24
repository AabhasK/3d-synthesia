import type { Finger, Hand } from '@openpiano/score'
import keys from '../../engine/packages/motion/src/data/keys.json'
import { home } from '../stage/motion/action'

/** Choose fingers one press at a time. Live playing gives no look at the notes to come. */

export interface Held {
  pitch: number
  finger: Finger
}
export interface Place {
  /** The middle of the hand, in millimetres to the right of middle E for the right hand. */
  centre: number
  pitch: number
  finger: Finger
}

const SETS = Array.from({ length: 32 }, (_, bits) =>
  ([1, 2, 3, 4, 5] as Finger[]).filter((f) => bits & (1 << (f - 1))),
)

/** The fingers for `pitches`, low to high, or undefined when the hand cannot take them. */
export function chooseFingers(
  hand: Hand,
  pitches: readonly number[],
  held: readonly Held[],
  last?: Place,
): { fingers: Finger[]; place: Place } | undefined {
  const side = hand === 'right' ? 1 : -1
  const where = (pitch: number) => keys[pitch - 21].x * side
  // In the frame of the hand, the thumb is always at the low end.
  const wanted = pitches.map((pitch, i) => ({ pitch, i, x: where(pitch) })).sort((a, b) => a.x - b.x)
  let best: { cost: number; set: Finger[]; centre: number } | undefined
  for (const set of SETS) {
    if (set.length !== wanted.length || held.some((h) => set.includes(h.finger))) continue
    const all = [
      ...wanted.map((w, k) => ({ x: w.x, finger: set[k], pitch: w.pitch })),
      ...held.map((h) => ({ x: where(h.pitch), finger: h.finger, pitch: h.pitch })),
    ].sort((a, b) => a.x - b.x)
    const centres = all.map((n) => n.x - home[n.finger - 1])
    const low = Math.min(...centres)
    const high = Math.max(...centres)
    if (high - low > 130) continue
    const centre = (low + high) / 2
    let cost = 0.6 * (high - low)
    for (let i = 1; i < all.length; i++) if (all[i].finger < all[i - 1].finger) cost += 90
    for (const [k, w] of wanted.entries()) {
      if (keys[w.pitch - 21].black) cost += set[k] === 1 ? 14 : set[k] === 5 ? 6 : 0
    }
    if (last) {
      cost += 0.35 * Math.abs(centre - last.centre)
      if (wanted.length === 1) {
        const up = wanted[0].x - where(last.pitch)
        const f = set[0]
        if (up === 0) cost += f === last.finger ? 0 : 12
        else if (f === last.finger) cost += 45
        else if (up > 0 !== f > last.finger) {
          // Only a thumb passes under the hand, and only a long finger passes over the thumb.
          const passes = up > 0 ? f === 1 : last.finger === 1 && (f === 3 || f === 4)
          cost += passes && Math.abs(up) < 60 ? 4 : 30
        }
      }
    } else if (wanted.length === 1) cost += 4 * Math.abs(set[0] - 3)
    if (!best || cost < best.cost) best = { cost, set, centre }
  }
  if (!best) return
  const fingers: Finger[] = []
  for (const [k, w] of wanted.entries()) fingers[w.i] = best.set[k]
  const top = wanted.length - 1
  return {
    fingers,
    place: { centre: best.centre, pitch: wanted[top].pitch, finger: best.set[top] },
  }
}

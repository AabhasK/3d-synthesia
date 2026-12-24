import type { Finger, Hand, Note, Pedal, PlayedNote } from '@openpiano/score'
import { byTime, groupAttacks } from '../../engine/packages/fingering/src/attacks'
import { distribute, type Part } from '../../engine/packages/fingering/src/hands'
import { motion } from '../../engine/packages/fingering/src/motion'
import {
  compatible,
  insideLimits,
  poses,
  spanEffort,
  type Pose,
  type Touch,
} from '../../engine/packages/fingering/src/pose'
import { prepareReleases } from '../../engine/packages/fingering/src/release'
import { x as white } from '../../engine/packages/fingering/src/reach'
import { rollChords } from '../../engine/packages/fingering/src/roll'
import { runFingers } from '../../engine/packages/fingering/src/runs'

// The search follows the OpenPiano engine, with two additions. Fingers printed in a score of the
// same piece lead the search, and a phrase that comes back gets the same fingers each time.

/** Finger numbers from a printed score, by note id. */
export type Printed = ReadonlyMap<Note['id'], number>

/** Cost of a finger other than the printed one. */
const PRINTED = 14
/** Cost of a finger other than the usual one in a phrase that repeats, for each kind of match. */
const REPEATED = 2
/** Cost of leaving a regular scale or arpeggio pattern. */
const RUN = 2.6
/** Cost of leaving the change of fingers on a key that repeats fast. */
const CHANGE = 9
/** The longest time between fast repeated notes, in seconds. */
const FAST = 0.26
/** The longest time between two notes of a rolled chord, in seconds. */
const ROLL = 0.06
/** Cost of moving one finger to another key with no time to do so. */
const HOP = 8

/** Cost of each white key that two long fingers must open past `OPEN`. More than `PRINTED`. */
const STRETCH = 20
/** Comfortable distance in white keys between two fingers, without the thumb: `OPEN[low][high]`. */
const OPEN: Partial<Record<number, Partial<Record<number, number>>>> = {
  2: { 3: 2.2, 4: 4.1, 5: 6.1 },
  3: { 4: 2.1, 5: 4.1 },
  4: { 5: 2.6 },
}

/** White keys past the comfortable distance of two fingers. The long fingers do not open far. */
function stretch(a: Finger, b: Finger, distance: number) {
  const open = OPEN[Math.min(a, b)]?.[Math.max(a, b)]
  return open === undefined ? 0 : Math.max(0, Math.abs(distance) - open)
}

interface Path {
  pose: Pose
  cost: number
  held: Touch[]
  previous?: Path
}

function extend(path: Path, pose: Pose): Path {
  let cost = path.cost + pose.score + motion(path.previous?.pose, path.pose, pose)
  const held = pose.keys.slice()
  // One finger cannot play two different keys in quick succession.
  const gap = pose.time - path.pose.time
  if (gap < 0.22) {
    const hurry = Math.min(1, (0.22 - gap) / 0.08)
    for (const key of pose.keys)
      if (path.pose.keys.some((old) => old.finger === key.finger && old.note.pitch !== key.note.pitch))
        cost += HOP * hurry
  }
  for (const old of path.held) {
    const overlap = old.end - pose.time
    if (overlap <= 0) continue
    let strain = 0
    let hold = true
    for (const key of pose.keys) {
      if (!compatible(old, key)) {
        hold = false
        break
      }
      strain = Math.max(strain, spanEffort(old, key) + 3 * stretch(old.finger, key.finger, key.at - old.at))
    }
    if (hold) {
      held.push(old)
      cost += strain * Math.min(0.36, overlap * 1.6)
    } else if (!pose.keys.some((key) => old.at === key.at)) {
      const cut = Math.max(0, overlap - 0.021)
      cost += Math.min(5.2, cut * 19) + Math.min(1, cut / old.note.duration)
    }
  }
  return { pose, cost, held, previous: path }
}

function sameContext(a: Path, b: Path): boolean {
  if (a.previous?.pose !== b.previous?.pose || a.held.length !== b.held.length) return false
  for (let i = a.pose.keys.length; i < a.held.length; i++) {
    if (a.held[i] !== b.held[i]) return false
  }
  return true
}

function advance(paths: Path[], pose: Pose): Path[] {
  if (!paths.length) return [{ pose, cost: pose.score, held: pose.keys }]
  const options = paths.map((path) => extend(path, pose)).sort((a, b) => a.cost - b.cost)
  const best: Path[] = []
  for (const option of options) {
    if (best.some((prior) => sameContext(prior, option))) continue
    best.push(option)
    if (best.length === 8) break
  }
  return best
}

/** Notes before and after an attack that must match, for two phrases to count as the same. */
const MATCHES = [
  [3, 3],
  [0, 5],
  [5, 0],
] as const

/** For each kind of match, a name for the phrase around each attack. */
function phrases(parts: Part[]): string[][] {
  const chords = parts.map((part) => part.notes.map((note) => note.pitch).join('.'))
  return MATCHES.map(([before, after]) =>
    chords.map((_, i) =>
      i < before || i + after >= chords.length
        ? ''
        : chords.slice(i - before, i + after + 1).join(' '),
    ),
  )
}

/** The most used fingers in each phrase, thumb side order as in `Pose.keys`. */
function usual(names: string[][], chosen: Pose[]): Map<string, string>[] {
  return names.map((list) => {
    const votes = new Map<string, Map<string, number>>()
    list.forEach((name, i) => {
      if (!name) return
      const grip = chosen[i].keys.map((key) => key.finger).join('')
      const count = votes.get(name) ?? new Map<string, number>()
      count.set(grip, (count.get(grip) ?? 0) + 1)
      votes.set(name, count)
    })
    const best = new Map<string, string>()
    for (const [name, count] of votes) {
      const ranked = [...count].sort((a, b) => b[1] - a[1])
      if (ranked.reduce((sum, [, n]) => sum + n, 0) > 1) best.set(name, ranked[0][0])
    }
    return best
  })
}

/**
 * One finger cannot repeat a key fast for long. A pianist changes fingers towards the thumb:
 * 3-2-1, 3-2-1, or 4-3-2-1 for groups of four. Returns 0 for all other notes.
 */
function changeFingers(parts: Part[]): number[] {
  const fingers = parts.map(() => 0)
  for (let start = 0; start < parts.length; ) {
    let end = start + 1
    const single = parts[start].notes.length === 1
    while (
      single &&
      end < parts.length &&
      parts[end].notes.length === 1 &&
      parts[end].notes[0].pitch === parts[start].notes[0].pitch &&
      parts[end].notes[0].time - parts[end - 1].notes[0].time <= FAST
    )
      end++
    // A chord with the same key can take the first beat. It keeps its own fingers, but it counts.
    const { pitch, time } = parts[start].notes[0]
    const chord = parts[start - 1]?.notes
    const first =
      single &&
      chord?.length > 1 &&
      time - chord[0].time <= FAST &&
      chord.some((note) => note.pitch === pitch)
        ? start - 1
        : start
    const count = end - first
    if (end - start >= 3) {
      const group = count % 3 && count % 4 === 0 ? 4 : 3
      for (let i = start; i < end; i++) fingers[i] = group - ((i - first) % group)
      // The last note of a rolled chord belongs to the hand position of the chord.
      if (first === start && chord && time - chord[0].time < ROLL) fingers[start] = 0
    }
    start = end
  }
  return fingers
}

function search(options: Pose[][]): Pose[] {
  let paths: Path[] = []
  for (const next of options) paths = next.flatMap((pose) => advance(paths, pose))
  const chosen: Pose[] = []
  let path: Path | undefined = paths.sort((a, b) => a.cost - b.cost)[0]
  for (; path; path = path.previous) chosen.push(path.pose)
  return chosen.reverse()
}

export function assign(hand: Hand, parts: Part[], other: Part[], printed?: Printed): PlayedNote[] {
  const limits = insideLimits(parts, other, hand)
  const preferred = runFingers(hand, parts)
  const changes = changeFingers(parts)
  const names = phrases(parts)

  // An editor prints the numbers once. Use them again where the phrase comes back.
  const marks = parts.map((part) => part.notes.map((note) => printed?.get(note.id) ?? 0))
  if (printed?.size) {
    for (const list of names) {
      const first = new Map<string, number[]>()
      list.forEach((name, i) => {
        if (name && !first.has(name) && marks[i].some(Boolean)) first.set(name, marks[i])
      })
      list.forEach((name, i) => {
        const source = marks[i].some(Boolean) || changes[i] ? undefined : first.get(name)
        if (source) marks[i] = source
      })
    }
  }

  const options = parts.map((part, i) => {
    const next = poses(part, hand, limits[i])
    const marked = new Map(part.notes.map((note, k) => [note.id, marks[i][k]]))
    const free = !marks[i].some(Boolean)
    for (const pose of next) {
      const { keys } = pose
      for (let k = 1; k < keys.length; k++)
        pose.score += STRETCH * stretch(keys[k - 1].finger, keys[k].finger, keys[k].at - keys[k - 1].at)
      for (const key of keys) {
        const finger = marked.get(key.note.id)
        if (finger && finger !== key.finger) pose.score += PRINTED
      }
      if (free && changes[i]) {
        if (pose.keys[0].finger !== changes[i]) pose.score += CHANGE
      } else if (free && preferred[i] && pose.keys[0].finger !== preferred[i]) pose.score += RUN
    }
    return next
  })

  let chosen = search(options)
  if (chosen.length === parts.length) {
    const best = usual(names, chosen)
    options.forEach((next, i) => {
      // Inside a repeated note all phrases look the same, but the fingers must not be.
      if (changes[i]) return
      for (const pose of next) {
        const grip = pose.keys.map((key) => key.finger).join('')
        names.forEach((list, kind) => {
          const wanted = best[kind].get(list[i])
          if (wanted && wanted !== grip) pose.score += REPEATED
        })
      }
    })
    chosen = search(options)
  }
  return chosen.flatMap((pose) =>
    pose.keys.map((key) => ({
      ...key.note,
      finger: key.finger,
      hand,
      release: key.end,
      ...(pose.forced ? { forced: true } : {}),
    })),
  )
}

/**
 * A finger does not stay on its key while its neighbour plays far away. It lets go in time for the
 * hand to follow. The sound keeps its written length.
 */
function follow(notes: PlayedNote[]) {
  const held: PlayedNote[] = []
  for (const note of notes) {
    for (let i = held.length - 1; i >= 0; i--) {
      const old = held[i]
      if (old.release <= note.time) held.splice(i, 1)
      else if (
        old.hand === note.hand &&
        note.time - old.time > 0.03 &&
        stretch(old.finger, note.finger, white[note.pitch] - white[old.pitch]) > 0
      )
        old.release = Math.max(old.time + (note.time - old.time) * 0.5, note.time - 0.12)
    }
    held.push(note)
  }
}

/**
 * Before a leap the engine lifts a finger after as little as 36 ms, and leaves the sound to the
 * pedal. A pianist rests on the key first. Hold it for up to 40% of the time to the next attack
 * of the hand, or less when the hand has far to go.
 */
function rest(notes: PlayedNote[]) {
  const fingers = new Map<string, number>()
  const struck = new Map<number, number>()
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i]
    // The nearest attack that is not part of the same chord.
    let after: PlayedNote | undefined
    for (let k = i + 1; k < notes.length; k++) {
      if (notes[k].hand !== note.hand || notes[k].time <= note.time + 0.02) continue
      after = notes[k]
      break
    }
    const finger = note.hand + note.finger
    const far = after ? Math.abs(after.pitch - note.pitch) : 0
    const share = far > 24 ? 0.15 : far > 12 ? 0.3 : 0.4
    const hold = Math.min(
      note.duration,
      0.12,
      ((after?.time ?? Infinity) - note.time) * share,
      ((fingers.get(finger) ?? Infinity) - note.time) * 0.3,
      (struck.get(note.pitch) ?? Infinity) - note.time - 0.05,
    )
    note.release = Math.max(note.release, note.time + hold)
    fingers.set(finger, note.time)
    struck.set(note.pitch, note.time)
  }
}

/** Give each note a hand and a finger. */
export function planPerformance(
  notes: readonly Note[],
  pedals?: readonly Pedal[],
  printed?: Printed,
): { notes: PlayedNote[]; unplayed: Note[] } {
  const parts = distribute(groupAttacks(notes))
  rollChords(parts, notes)
  const { left, right } = parts
  const played = assign('left', left, right, printed)
    .concat(assign('right', right, left, printed))
    .sort(byTime)
  prepareReleases(played, pedals)
  rest(played)
  follow(played)
  const ids = new Set(played.map((note) => note.id))
  return { notes: played, unplayed: notes.filter((note) => !ids.has(note.id)) }
}

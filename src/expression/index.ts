import type { Note, Pedal, PlayedNote } from '@openpiano/score'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

// A stable, signed variation for a particular attack. No playback state or global seed.
function touch(n: Note) {
  let x = Math.imul(n.id + 1, 1664525) ^ Math.imul(n.pitch, 1013904223)
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b)
  return (x ^ (x >>> 16)) / 2147483648
}

interface Attack {
  start: number
  stop: number
  time: number
  low: PlayedNote
  high: PlayedNote
  boundary: boolean
}

function attacks(notes: readonly PlayedNote[], pedals: readonly Pedal[]) {
  const groups: Attack[] = []
  let pedal = 0
  for (let start = 0; start < notes.length;) {
    const time = notes[start].time
    let low = notes[start], high = low
    let stop = start + 1
    // Leave written arpeggios, grace notes and already humanized attacks alone.
    while (stop < notes.length && notes[stop].time === time) {
      const n = notes[stop++]
      if (n.pitch < low.pitch) low = n
      if (n.pitch > high.pitch) high = n
    }
    while (pedal < pedals.length && pedals[pedal].time < time - 0.055) pedal++
    const boundary = pedal < pedals.length && Math.abs(pedals[pedal].time - time) < 0.055
    groups.push({ start, stop, time, low, high, boundary })
    start = stop
  }
  return groups
}

// Split at breaths, or near a pedal change for uninterrupted passages.
function phraseEnd(groups: Attack[], start: number) {
  let i = start + 1
  for (; i < groups.length; i++) {
    const elapsed = groups[i].time - groups[start].time
    const gap = groups[i].time - groups[i - 1].time
    if (gap > 0.8 || elapsed >= 6 || (elapsed > 2.7 && (gap > 0.42 || groups[i].boundary))) break
  }
  return i
}

// Pianists press a loud, fast chord almost at once, and let a slow, soft one unfold.
function spread(gap: number, loudness: number) {
  const slow = clamp((gap - 0.12) / 0.4, 0, 1)
  const soft = clamp((0.65 - loudness) / 0.35, 0, 1)
  return 0.012 + 0.03 * slow * (0.35 + 0.65 * soft)
}

/** Input is the planner's time-ordered performance, in playback seconds including lead-in. */
export function express(notes: readonly PlayedNote[], pedals: readonly Pedal[]) {
  const groups = attacks(notes, pedals)
  const result: (PlayedNote & { toneVelocity: number })[] = []
  for (let start = 0, end = 0; start < groups.length; start = end) {
    end = phraseEnd(groups, start)
    const first = groups[start], last = groups[end - 1]
    let sum = 0, squares = 0
    const count = last.stop - first.start
    for (let j = first.start; j < last.stop; j++) {
      sum += notes[j].velocity
      squares += notes[j].velocity ** 2
    }
    const mean = sum / count
    const deviation = Math.sqrt(Math.max(0, squares / count - mean ** 2))
    // Flat exports need the full arc. Played dynamics keep their shape and gain some detail.
    const strength = clamp(1 - deviation * 5, 0.45, 1)
    // The files that have played dynamics already bring out the melody.
    const voicing = 1.2 * (strength - 0.45) + 0.04
    for (let i = start; i < end; i++) {
      const g = groups[i]
      const next = groups[i + 1]
      const previous = groups[i - 1]
      const gap = next ? next.time - g.time : Infinity
      const progress = (g.time - first.time) / Math.max(0.001, last.time - first.time)
      const arc = first === last ? 0 : 0.094 * Math.sin(Math.PI * progress) - 0.058 * progress
      const contour = clamp((g.high.pitch - first.high.pitch) / 12, -1, 1) * 0.029
      const pulse = (g.boundary ? 0.025 : 0) + touch(g.high) * 0.05
      const chord = g.stop - g.start > 1 && g.high.pitch !== g.low.pitch
      const span = chord ? Math.min(spread(gap, mean) * 2 ** (0.7 * touch(g.low)), 0.05, gap * 0.12) : 0
      for (let j = g.start; j < g.stop; j++) {
        const n = notes[j]
        const melody = n.pitch === g.high.pitch
        const bass = n.pitch === g.low.pitch && (n.hand === 'left' || n.pitch < 55)
        const outer = n.finger >= 4
        const voice = !chord ? 0 : melody ? (n.hand === 'right' ? 0.084 : 0.048)
          : bass ? (outer ? 0.012 : 0.005) : n.hand === 'left' ? -0.075 : -0.054
        const repeated = previous?.high.pitch === n.pitch && g.time - previous.time < 0.5
        const accent = repeated ? ((i - start) % 2 ? -0.024 : 0.018) : 0
        const shape = arc + contour + pulse + voicing * voice + accent + touch(n) * 0.03
        const velocity = clamp(n.velocity + 0.08 * (n.velocity - mean) + strength * shape, 0.05, 1)
        // Delay only simultaneous companions. Keep both the written lift and the
        // planner's finger release fixed, even for staccato and repeated keys.
        const weight = melody ? 0.3 * (1 + touch(n)) : bass ? 0.54 : outer ? 0.78 : 0.91
        const offset = !chord || n.delay ? 0 : Math.max(0, Math.min(
          span * (weight + 0.12 * touch(n)), n.duration * 0.2, (n.release - n.time) * 0.25,
        ))
        // The opening must use the exact layers already requested by prepareWindow.
        // Later, dither a layer boundary by at most two MIDI units, one sample per key.
        const toneVelocity = n.time <= 5 ? n.velocity : clamp(velocity + 2 * touch(n) / 127, 0, 1)
        result.push({ ...n, time: n.time + offset, duration: n.duration - offset, velocity, toneVelocity })
      }
    }
  }
  return result.sort((a, b) => a.time - b.time)
}

/** Retain all original audio-only events when a fingering is physically impossible. */
export function soundingNotes(original: readonly Note[], played: readonly PlayedNote[]) {
  const byId = new Map(played.map(n => [n.id, n]))
  return original.map(n => byId.get(n.id) ?? n).sort((a, b) => a.time - b.time)
}

// The connector on the server reads this file too, so its imports name the files in full.
import { parseAbc } from '../../engine/packages/score/src/abc/compile.js'
import type { Tone } from '../../engine/packages/score/src/midi/write.js'

/** The longest text that counts as a piece, in characters. */
export const LONGEST = 60000

export interface Composition {
  title: string
  composer: string
  tones: Tone[]
  pedals: { time: number; duration: number }[]
  warnings: string[]
}

const isAbc = (text: string) => /^\s*K:/m.test(text) && text.includes('|')

/** The ABC tune in a text, for example in the answer of a chat assistant. */
export function findAbc(text: string): string | undefined {
  const blocks = [...text.matchAll(/```[^\n]*\n([\s\S]*?)(?:```|$)/g)].map((block) => block[1])
  const source = blocks.find(isAbc) ?? text
  if (!isAbc(source)) return
  const lines = source.split(/\r?\n/)
  const named = lines.findIndex((line) => /^\s*X:/.test(line))
  const first = named < 0 ? lines.findIndex((line) => /^\s*[A-Z]:/.test(line)) : named
  // A friendly sentence after the music would play as notes.
  const last = lines.findLastIndex((line) => /^\s*(?:[A-Za-z]:|%)/.test(line) || line.includes('|'))
  return lines.slice(first, last + 1).join('\n')
}

/** Notes that start within this time are one chord, in seconds. */
const TOGETHER = 0.03

/** The notes in groups that start together. */
function chords(tones: readonly Tone[]): Tone[][] {
  const result: Tone[][] = []
  for (const tone of tones) {
    const chord = result.at(-1)
    if (chord && tone.time - chord[0].time < TOGETHER) chord.push(tone)
    else result.push([tone])
  }
  return result
}

/** Notes below middle C sound long enough to blur the harmony. */
const LOW = 60
/** Below this, even two notes a whole tone apart blur. */
const DEEP = 48
/** The foot is down this long after the new bass note, so the old harmony ends first. */
const LATE = 0.05

/** ABC has no pedal marks. The foot changes with the bass, as a pianist does. */
function pedalling(tones: readonly Tone[]): { time: number; duration: number }[] {
  const pedals: { time: number; duration: number }[] = []
  let since = -1
  let held: number[] = []
  let before = 0
  const lift = (time: number) => {
    const down = since + LATE
    if (since >= 0 && time - down > 0.1) pedals.push({ time: down, duration: time - down })
  }
  for (const chord of chords(tones)) {
    const { time } = chord[0]
    const low = chord.map((tone) => tone.pitch).filter((pitch) => pitch < LOW)
    const left = chord.filter((tone) => tone.staff === 1).map((tone) => tone.pitch)
    const last = before
    if (left.length) before = Math.min(...left)
    if (since >= 0 && !low.length) continue
    const lowest = Math.min(...low)
    const bass = Math.min(...held)
    const fresh = !held.some((pitch) => (pitch - lowest) % 12 === 0)
    const steps = lowest <= bass + 2 && (lowest - bass) % 12 !== 0
    // The hand comes back down for the next bass note, as in a waltz. In one harmony it may stay.
    const returns = last - lowest >= 5 && lowest <= bass + 12 && (fresh || time - since > 1.5)
    const blurs = low.some((pitch) =>
      held.some((old) => {
        const apart = Math.abs(pitch - old)
        return apart === 1 || (apart === 2 && Math.max(pitch, old) < DEEP)
      }),
    )
    if (since < 0 || (held.length > 0 && (steps || returns || blurs))) {
      lift(time)
      since = time
      held = []
    }
    held.push(...low)
  }
  lift(tones.reduce((end, tone) => Math.max(end, tone.time + tone.duration), 0))
  return pedals
}

/** The notes and the pedal of an ABC tune. The line `%%pedal none` keeps the foot away. */
export function performAbc(text: string): Composition {
  const { title, composer, tones, warnings } = parseAbc(text)
  const dry = /^\s*%%pedal\s+none\b/im.test(text)
  return { title, composer, tones, warnings, pedals: dry ? [] : pedalling(tones) }
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const name = (pitch: number) => NAMES[pitch % 12] + (Math.floor(pitch / 12) - 1)
/** A tenth, in semitones. */
const REACH = 16

/** What the writer of a tune can make better, in words that an assistant can act on. */
export function reviewAbc(text: string) {
  const { title, composer, tones, warnings } = performAbc(text)
  const faults: string[] = []
  for (const [staff, hand] of ['Right', 'Left'].entries()) {
    let before: { time: number; middle: number } | undefined
    for (const chord of chords(tones.filter((tone) => tone.staff === staff))) {
      const pitches = chord.map((tone) => tone.pitch)
      const low = Math.min(...pitches)
      const high = Math.max(...pitches)
      const { time } = chord[0]
      const where = `${hand} hand at ${time.toFixed(1)} s:`
      if (pitches.length > 5)
        faults.push(`${where} ${pitches.length} notes at once. A hand has five fingers.`)
      if (high - low > REACH)
        faults.push(`${where} ${name(low)} to ${name(high)} is wider than a tenth.`)
      const middle = (low + high) / 2
      if (before && time - before.time < 0.3 && Math.abs(middle - before.middle) > 24)
        faults.push(
          `${where} a jump of more than two octaves in ${(time - before.time).toFixed(2)} s.`,
        )
      before = { time, middle }
    }
  }
  const problems = [...warnings, ...faults.slice(0, 6)]
  if (faults.length > 6) problems.push(`${faults.length - 6} more places are hard for a hand.`)
  if (tones.every((tone) => tone.staff === undefined))
    problems.push(
      'Only one voice has notes. Write V:1 for the right hand and V:2 clef=bass for the left hand.',
    )
  return {
    title,
    composer,
    seconds: tones.reduce((end, tone) => Math.max(end, tone.time + tone.duration), 0),
    problems,
  }
}

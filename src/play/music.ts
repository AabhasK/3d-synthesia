/** The music behind the "Play yourself" page: scales, chords and what the left hand does. */

export const tonics = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const
export const modes = [
  { name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11], major: 0 },
  { name: 'Minor', steps: [0, 2, 3, 5, 7, 8, 10], major: 3 },
  { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10], major: 10 },
  { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10], major: 5 },
] as const
export const colours = ['Plain', 'Sevenths', 'Ninths', 'Suspended'] as const
export const shapes = ['One note', 'Octaves', 'Thirds', 'Sixths'] as const

const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B']
/** The major keys that are written with sharps. */
const SHARP_KEYS = new Set([7, 2, 9, 4, 11, 6])

export interface Tonality {
  tonic: number
  mode: number
}

const mod = (n: number, by: number) => ((n % by) + by) % by

export function noteName(pitch: number, { tonic, mode }: Tonality) {
  const sharp = SHARP_KEYS.has(mod(tonic + modes[mode].major, 12))
  return (sharp ? SHARPS : FLATS)[mod(pitch, 12)]
}

/** The pitch of a step of the scale. Step 0 is the tonic from middle C up. */
export function step({ tonic, mode }: Tonality, index: number) {
  const { steps } = modes[mode]
  return 60 + tonic + 12 * Math.floor(index / 7) + steps[mod(index, 7)]
}

/** Ten notes of the scale. */
export const scaleRow = () => Array.from({ length: 10 }, (_, i) => i)

/** Ten steps without the two that rub against the chords. */
export function gentleRow({ mode }: Tonality) {
  const five = modes[mode].steps[2] === 4 ? [0, 1, 2, 4, 5] : [0, 2, 3, 4, 6]
  return Array.from({ length: 10 }, (_, i) => five[i % 5] + 7 * Math.floor(i / 5))
}

/** The pitches of one press of the right hand on a step of the scale. */
export function rightHand(key: Tonality, index: number, shape: number) {
  const pitch = step(key, index)
  if (shape === 1) return [pitch, pitch + 12]
  if (shape === 2) return [pitch, step(key, index + 2)]
  if (shape === 3) return [pitch, step(key, index + 5)]
  return [pitch]
}

export interface Chord {
  name: string
  /** Pitch class of the root. */
  root: number
  /** Semitones above the root. `third` is a fourth or a second in a suspended chord. */
  third: number
  fifth: number
  /** The seventh or ninth, or the third again in a plain chord. */
  colour: number
}

function build(root: number, third: number, fifth: number, seventh: number, ninth: number,
  colour: number, name: string): Chord {
  const dim = fifth === 6
  const minor = third === 3
  const base = dim ? 'm' : minor ? 'm' : ''
  const flat = dim ? '♭5' : ''
  const chord = { root, third, fifth, colour: third }
  // A flat ninth is harsh, and a diminished chord sounds best with its seventh.
  if (colour === 1 || (colour === 2 && (ninth !== 2 || dim)))
    return { ...chord, colour: seventh, name: name + base + (seventh === 11 ? 'maj7' : '7') + flat }
  if (colour === 2) return { ...chord, colour: 14, name: name + base + 'add9' }
  if (colour === 3 && !dim) return { ...chord, third: 5, colour: 5, name: name + 'sus4' }
  return { ...chord, name: name + (dim ? 'dim' : base) }
}

/** Seven chords of the key, then three that come from outside it. */
export function chords(key: Tonality, colour: number): Chord[] {
  const own = Array.from({ length: 7 }, (_, i) => {
    const at = (k: number) => step(key, i + k) - step(key, i)
    const root = step(key, i)
    // Not every scale has a clean fourth on each step.
    const kind = colour === 3 && at(3) !== 5 ? 0 : colour
    return build(root % 12, at(2), at(4), at(6), at(8) - 12, kind, noteName(root, key))
  })
  const guests: [number, number, number][] =
    modes[key.mode].steps[2] === 4
      ? [[5, 3, 10], [4, 4, 10], [key.mode === 0 ? 10 : 8, 4, 11]]
      : [[7, 4, 10], [key.mode === 1 ? 5 : 8, 4, 10], [1, 4, 11]]
  const others = guests.map(([up, third, seventh]) => {
    const root = mod(key.tonic + up, 12)
    return build(root, third, 7, seventh, 2, colour, noteName(root, key))
  })
  return [...own, ...others]
}

/*
 * What the left hand can use: R root, t third, F fifth, O octave, C colour, T tenth, G twelfth.
 * A step is the beat, the voices that sound together, and how long the fingers hold them.
 */
type Step = readonly [beat: number, voices: string, beats: number]
export interface Pattern {
  name: string
  beats: number
  steps: readonly Step[]
}

const run = (voices: string, each: number): Step[] =>
  [...voices].map((v, i) => [i * each, v, each * 0.96] as const)

export const patterns: readonly Pattern[] = [
  { name: 'Held', beats: 4, steps: [[0, 'RFC', 3.9]] },
  { name: 'Broken', beats: 4, steps: run('RFOTCTOF', 0.5) },
  { name: 'Flowing', beats: 4, steps: run('RFOTGTOFRFOTGTOF', 0.25) },
  {
    name: 'Rocking',
    beats: 4,
    steps: [0, 1, 2, 3].flatMap((b): Step[] => [[b, 'R', 0.45], [b + 0.5, 'FO', 0.45]]),
  },
  { name: 'Waltz', beats: 3, steps: [[0, 'R', 0.9], [1, 'OTG', 0.6], [2, 'OTG', 0.6]] },
  { name: 'Rolling', beats: 4, steps: run('RFOTOFRFOTOF', 1 / 3) },
  {
    name: 'Pulse',
    beats: 4,
    steps: [[0, 'RFO', 0.8], [1, 'FOT', 0.7], [2, 'FOT', 0.7], [3, 'FOT', 0.7]],
  },
  {
    name: 'Lilt',
    beats: 4,
    steps: [[0, 'R', 0.7], [0.75, 'F', 0.22], [1, 'O', 0.9], [2, 'T', 0.7], [2.75, 'O', 0.22],
      [3, 'F', 0.9]],
  },
  {
    name: 'Stride',
    beats: 4,
    steps: [[0, 'R', 0.7], [1, 'OTG', 0.5], [2, 'F', 0.7], [3, 'OTG', 0.5]],
  },
  { name: 'Walking', beats: 4, steps: run('RtFO', 1) },
]

/** The pitches of some voices, low to high. The root lies in the octave from A1. */
export function voice(chord: Chord, voices: string) {
  const low = 33 + mod(chord.root - 9, 12)
  const at: Record<string, number> = {
    R: low,
    t: low + chord.third,
    F: low + chord.fifth,
    O: low + 12,
    // Without a colour of its own the octave takes the place, which one hand can still span.
    C: low + (chord.colour < 7 ? 12 : chord.colour),
    T: low + 12 + chord.third,
    G: low + 12 + chord.fifth,
  }
  return [...new Set([...voices].map((v) => at[v]))].sort((a, b) => a - b)
}

export interface Beat {
  /** In beats from the start of the chord. */
  at: number
  length: number
  pitches: number[]
  /** 1 on the first beat of a bar. */
  accent: number
}

/** The steps that start in the beats from `from` up to `to`. */
export function accompany(chord: Chord, pattern: Pattern, from: number, to: number): Beat[] {
  const result: Beat[] = []
  for (let bar = Math.floor(from / pattern.beats); bar * pattern.beats < to; bar++) {
    for (const [beat, voices, length] of pattern.steps) {
      const at = bar * pattern.beats + beat
      if (at < from - 1e-9 || at >= to - 1e-9) continue
      result.push({ at, length, pitches: voice(chord, voices), accent: beat === 0 ? 1 : 0 })
    }
  }
  return result
}

export interface LoopStep {
  chord: number
  beats: number
}

/** Close a recorded loop: the last chord lasts to the end of its bar. */
export function closeLoop(steps: LoopStep[], bar: number): LoopStep[] {
  return steps.map((s, i) =>
    i < steps.length - 1 ? s : { ...s, beats: Math.max(bar, Math.ceil(s.beats / bar - 0.1) * bar) },
  )
}

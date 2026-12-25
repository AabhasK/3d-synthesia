import type { MidiScore, Note, Pedal } from '@openpiano/score'
import type { Element } from './xml'

/*
 * Play a printed score. MusicXML holds what the page shows: repeats once, `p` in place of a
 * velocity, `rit.` in place of a time. This file does what a careful player does with the page.
 * Positions on the page are in quarter notes, called beats here.
 */

/** Attack level for each dynamic mark, on the scale of `Note.velocity`. */
const LEVELS: Record<string, number> = {
  pppp: 0.17,
  ppp: 0.21,
  pp: 0.28,
  p: 0.37,
  mp: 0.46,
  mf: 0.55,
  f: 0.67,
  ff: 0.8,
  fff: 0.9,
  ffff: 0.96,
}
const ACCENTED = new Set(['sf', 'sfz', 'sffz', 'fz', 'rf', 'rfz', 'sfp', 'sfpp', 'fp'])
/** Quarter notes in a minute for a tempo word, used if the score gives no number. */
const TEMPOS: [RegExp, number][] = [
  [/prestissimo/i, 184],
  [/presto/i, 168],
  [/vivace|vivo/i, 144],
  [/allegretto/i, 108],
  [/allegro/i, 132],
  [/moderato/i, 100],
  [/andantino/i, 84],
  [/andante/i, 76],
  [/larghetto/i, 60],
  [/adagio/i, 60],
  [/lento|largo|grave/i, 50],
]
const SLOWER = /\b(rit|rall|slent|smorz|calando|allarg|morendo|poco rit)/i
const FASTER = /\b(accel|stringendo|string\.)/i
const BACK = /\ba tempo\b|\btempo (i|1|primo)\b/i
/** Beats that a change of tempo lasts if the score does not end it. */
const CHANGE = 8
const GRACE = 0.075
const TRILL = 0.085
const TAIL = 1.5
const STEPS = 'CDEFGAB'
const SEMITONES = [0, 2, 4, 5, 7, 9, 11]

const find = (e: Element | undefined, ...path: string[]) =>
  path.reduce<Element | undefined>((at, name) => at?.children.find((c) => c.name === name), e)
const all = (e: Element, name: string): Element[] =>
  e.children.flatMap((c) => (c.name === name ? [c] : all(c, name)))
const value = (e: Element | undefined, ...path: string[]) => find(e, ...path)?.text.trim() ?? ''
const number = (text: string | undefined, other: number) => {
  const n = parseFloat(text ?? '')
  return Number.isFinite(n) ? n : other
}

interface Written {
  at: number
  beats: number
  pitch: number
  part: number
  staff: number
  /** Neighbour keys in the key signature, for ornaments. */
  upper: number
  lower: number
  tied: boolean
  ties: boolean
  /** Share of the written length that the key stays down. */
  hold: number
  accent: number
  tenuto: boolean
  finger: number
  /** Grace notes before this note, first to last. */
  graces: { pitch: number; finger: number }[]
  /** Place in a rolled chord, from the first note. */
  roll: number
  ornament: '' | 'trill' | 'mordent' | 'prall' | 'turn'
  /** Beats between the notes of a tremolo on one key. */
  tremolo: number
}

type Mark =
  | { at: number; kind: 'level' | 'tempo'; value: number }
  | { at: number; kind: 'accent' | 'slower' | 'faster' | 'back' | 'first' }
  | { at: number; kind: 'louder' | 'softer' | 'even' }
  | { at: number; kind: 'pedal'; down: boolean }
  | { at: number; kind: 'fermata'; beats: number }

interface Measure {
  beats: number
  notes: Written[]
  marks: Mark[]
  forward: boolean
  /** Times that the music before a repeat sign plays, or 0. */
  times: number
  endings: number[]
  endingStops: boolean
  jump?: 'start' | 'segno'
  segno: boolean
  coda: boolean
  toCoda: boolean
  fine: boolean
  trio: boolean
}

function key(step: number, octave: number, fifths: number) {
  const s = ((step % 7) + 7) % 7
  const sharps = [3, 0, 4, 1, 5, 2, 6]
  const order = fifths > 0 ? sharps.indexOf(s) : 6 - sharps.indexOf(s)
  const alter = order < Math.abs(fifths) ? Math.sign(fifths) : 0
  return 12 * (octave + Math.floor(step / 7) + 1) + SEMITONES[s] + alter
}

function readDirection(direction: Element, at: number, measure: Measure, state: { tempo: boolean }) {
  const { marks } = measure
  for (const type of direction.children.filter((c) => c.name === 'direction-type')) {
    for (const mark of type.children) {
      const kind = mark.attributes.type
      if (mark.name === 'dynamics') {
        for (const { name } of mark.children) {
          if (LEVELS[name]) marks.push({ at, kind: 'level', value: LEVELS[name] })
          else if (ACCENTED.has(name)) marks.push({ at, kind: 'accent' })
          if (name === 'fp' || name === 'sfp') marks.push({ at: at + 0.01, kind: 'level', value: LEVELS.p })
        }
      } else if (mark.name === 'wedge') {
        if (kind === 'crescendo') marks.push({ at, kind: 'louder' })
        else if (kind === 'diminuendo') marks.push({ at, kind: 'softer' })
        else if (kind === 'stop') marks.push({ at, kind: 'even' })
      } else if (mark.name === 'pedal') {
        if (kind === 'stop' || kind === 'change') marks.push({ at, kind: 'pedal', down: false })
        if (kind === 'start' || kind === 'change') marks.push({ at, kind: 'pedal', down: true })
      } else if (mark.name === 'segno') measure.segno = true
      else if (mark.name === 'metronome' && !find(direction, 'sound')?.attributes.tempo) {
        const units: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 }
        const unit = (units[value(mark, 'beat-unit')] ?? 1) * (find(mark, 'beat-unit-dot') ? 1.5 : 1)
        const pace = number(value(mark, 'per-minute').replace(/^\D+/, ''), 0) * unit
        if (pace > 0) {
          marks.push({ at, kind: 'tempo', value: pace })
          state.tempo = true
        }
      } else if (mark.name === 'words') {
        const words = mark.text
        if (/\bd\. ?c\.|\bda capo\b/i.test(words)) measure.jump = 'start'
        else if (/\bd\. ?s\.|\bdal segno\b/i.test(words)) measure.jump = 'segno'
        else if (/^\s*fine\b/i.test(words)) measure.fine = true
        else if (/^\s*trio\b/i.test(words)) measure.trio = true
        else if (BACK.test(words)) marks.push({ at, kind: /primo| i\b| 1\b/i.test(words) ? 'first' : 'back' })
        else if (SLOWER.test(words)) marks.push({ at, kind: 'slower' })
        else if (FASTER.test(words)) marks.push({ at, kind: 'faster' })
        else if (!state.tempo) {
          const named = TEMPOS.find(([name]) => name.test(words))
          if (named) {
            marks.push({ at, kind: 'tempo', value: named[1] })
            state.tempo = true
          }
        }
      }
    }
  }
}

function readSound(sound: Element, at: number, measure: Measure, state: { tempo: boolean }) {
  const { tempo, dacapo, dalsegno, segno, coda, tocoda, fine } = sound.attributes
  if (number(tempo, 0) > 0) {
    measure.marks.push({ at, kind: 'tempo', value: number(tempo, 0) })
    state.tempo = true
  }
  if (dacapo === 'yes') measure.jump = 'start'
  if (dalsegno) measure.jump = 'segno'
  if (segno) measure.segno = true
  if (coda) measure.coda = true
  if (tocoda) measure.toCoda = true
  if (fine) measure.fine = true
}

function readBar(bar: Element, measure: Measure) {
  const ending = find(bar, 'ending')
  if (ending) {
    const numbers = (ending.attributes.number ?? '').match(/\d+/g)?.map(Number) ?? []
    if (ending.attributes.type === 'start') measure.endings = numbers
    else measure.endingStops = true
  }
  const repeat = find(bar, 'repeat')
  if (repeat?.attributes.direction === 'forward') measure.forward = true
  if (repeat?.attributes.direction === 'backward')
    measure.times = Math.max(2, number(repeat.attributes.times, 2))
}

/** Read the notes and marks of each measure on the page. */
function readMeasures(parts: Element[]): Measure[] {
  const measures: Measure[] = []
  const state = { tempo: false }
  parts.forEach((part, p) => {
    let divisions = 1
    let fifths = 0
    let shift = 0
    const slurs = new Map<string, number>()
    part.children
      .filter((c) => c.name === 'measure')
      .forEach((source, index) => {
        const measure = (measures[index] ??= {
          beats: 0,
          notes: [],
          marks: [],
          forward: false,
          times: 0,
          endings: [],
          endingStops: false,
          segno: false,
          coda: false,
          toCoda: false,
          fine: false,
          trio: false,
        })
        let at = 0
        let last = 0
        let waiting = new Map<string, Written['graces']>()
        for (const item of source.children) {
          const beats = number(value(item, 'duration'), 0) / divisions
          if (item.name === 'attributes') {
            divisions = number(value(item, 'divisions'), divisions) || 1
            fifths = number(value(item, 'key', 'fifths'), fifths)
            const transpose = find(item, 'transpose')
            if (transpose)
              shift =
                number(value(transpose, 'chromatic'), 0) +
                12 * number(value(transpose, 'octave-change'), 0)
          } else if (item.name === 'backup') at = Math.max(0, at - beats)
          else if (item.name === 'forward') at += beats
          else if (item.name === 'barline') readBar(item, measure)
          else if (item.name === 'sound') readSound(item, at, measure, state)
          else if (item.name === 'direction') {
            readDirection(item, at, measure, state)
            const sound = find(item, 'sound')
            if (sound) readSound(sound, at, measure, state)
          } else if (item.name === 'note' && !find(item, 'cue')) {
            const chord = !!find(item, 'chord')
            const grace = !!find(item, 'grace')
            const start = chord || grace ? (chord ? last : at) : at
            if (!chord && !grace) {
              last = at
              at += beats
              // A rest also fills the bar.
              measure.beats = Math.max(measure.beats, at)
            }
            const voice = value(item, 'voice') || '1'
            const notations = item.children.filter((c) => c.name === 'notations')
            const has = (name: string) => notations.some((n) => all(n, name).length > 0)
            if (has('fermata')) measure.marks.push({ at: start, kind: 'fermata', beats })
            const pitch = find(item, 'pitch')
            if (!pitch) continue
            const step = STEPS.indexOf(value(pitch, 'step'))
            const octave = number(value(pitch, 'octave'), 4)
            const sound =
              12 * (octave + 1) +
              SEMITONES[step] +
              Math.round(number(value(pitch, 'alter'), 0)) +
              shift
            const finger = notations
              .flatMap((n) => all(n, 'fingering'))
              .filter((f) => f.attributes.substitution !== 'yes' && f.attributes.alternate !== 'yes')
              .map((f) => number(f.text.trim()[0], 0))
              .find((f) => f >= 1 && f <= 5)
            if (grace) {
              const list = waiting.get(voice) ?? []
              list.push({ pitch: sound, finger: finger ?? 0 })
              waiting.set(voice, list)
              continue
            }
            // A slur joins its notes, except the last, to the next note.
            const starts = notations.flatMap((n) => all(n, 'slur'))
            const depth =
              (slurs.get(voice) ?? 0) + starts.filter((s) => s.attributes.type === 'start').length
            const after = Math.max(0, depth - starts.filter((s) => s.attributes.type === 'stop').length)
            if (!chord || starts.length) slurs.set(voice, after)
            const tremolo = notations.flatMap((n) => all(n, 'tremolo'))[0]
            const strokes =
              tremolo && (tremolo.attributes.type ?? 'single') === 'single'
                ? number(tremolo.text, 0)
                : 0
            const ties = item.children.filter((c) => c.name === 'tie').map((t) => t.attributes.type)
            measure.notes.push({
              at: start,
              beats,
              pitch: sound,
              part: p,
              staff: number(value(item, 'staff'), 1) + p,
              upper: key(step + 1, octave, fifths) + shift,
              lower: key(step - 1, octave, fifths) + shift,
              tied: ties.includes('stop'),
              ties: ties.includes('start'),
              hold: has('staccatissimo')
                ? 0.3
                : has('staccato')
                  ? has('tenuto') || after
                    ? 0.75
                    : 0.5
                  : has('tenuto') || after
                    ? 1
                    : 0.93,
              accent: has('strong-accent') ? 0.16 : has('accent') ? 0.1 : 0,
              tenuto: has('tenuto'),
              finger: finger ?? 0,
              graces: (!chord && waiting.get(voice)) || [],
              roll: has('arpeggiate') ? 0 : -1,
              ornament: has('trill-mark')
                ? 'trill'
                : has('inverted-mordent')
                  ? 'prall'
                  : has('mordent')
                    ? 'mordent'
                    : has('turn')
                      ? 'turn'
                      : '',
              tremolo: strokes > 0 ? 0.5 ** (strokes + Math.max(0, -Math.floor(Math.log2(beats)))) : 0,
            })
            if (!chord) waiting.delete(voice)
          }
          measure.beats = Math.max(measure.beats, at)
        }
        waiting = new Map()
      })
  })
  for (const { notes } of measures) {
    const rolled = Map.groupBy(notes.filter((n) => n.roll === 0), (n) => n.at)
    for (const chord of rolled.values())
      chord.sort((a, b) => a.pitch - b.pitch).forEach((n, i) => (n.roll = i))
  }
  return measures
}

/** The measures in the order that they sound, with repeats, endings and jumps. */
export function unroll(measures: Omit<Measure, 'notes' | 'marks' | 'beats'>[]): number[] {
  // Spread the numbers of an ending over its measures, and find the last number of its group.
  const endings = measures.map(() => [] as number[])
  const last = measures.map(() => 0)
  let open: number[] = []
  let group: number[] = []
  measures.forEach((m, i) => {
    if (m.endings.length) open = m.endings
    if (open.length) {
      endings[i] = open
      group.push(i)
      const top = Math.max(...group.flatMap((k) => endings[k]))
      for (const k of group) last[k] = top
    } else group = []
    if (m.endingStops) open = []
  })
  // A minuet comes back after its trio and ends before the trio, also if the page has no `Fine`.
  const trio = measures.some((m) => m.fine) ? -1 : measures.findIndex((m) => m.trio)
  const order: number[] = []
  let start = 0
  let pass = 1
  let jumped = false
  for (let i = 0; i < measures.length && order.length < 20000; ) {
    const m = measures[i]
    if (m.forward && start !== i) {
      start = i
      pass = 1
    }
    if (endings[i].length && !endings[i].includes(jumped ? last[i] : pass)) {
      i++
      continue
    }
    order.push(i)
    if (jumped && (m.fine || (trio > 0 && i === trio - 1))) break
    if (jumped && m.toCoda) {
      const coda = measures.findIndex((other, k) => other.coda && k !== i)
      if (coda >= 0) {
        i = coda
        continue
      }
    }
    if (m.times && !jumped && pass < Math.max(m.times, last[i])) {
      pass++
      i = start
      continue
    }
    if (m.times || (endings[i].length && m.endingStops)) {
      pass = 1
      start = i + 1
    }
    if (m.jump && !jumped) {
      jumped = true
      pass = 1
      i = m.jump === 'start' ? 0 : Math.max(0, measures.findIndex((other) => other.segno))
      start = i
      continue
    }
    i++
  }
  return order
}

/** A function from beats to seconds. */
function clock(marks: Mark[], beats: number) {
  const GRID = 8
  const tempos = marks.flatMap((m) => (m.kind === 'tempo' ? [m] : []))
  const first = tempos[0]?.value ?? 100
  // A file with many tempo numbers already plays its `rit.` in them.
  const words = tempos.length < 12
  const stretches = marks.filter((m) => m.kind === 'fermata')
  const table = new Float64Array(Math.ceil(beats * GRID) + 2)
  let base = first
  let next = 0
  let change: { from: number; to: number; goal: number } | undefined
  const changing = marks.filter((m) =>
    ['tempo', 'slower', 'faster', 'back', 'first'].includes(m.kind),
  )
  for (let i = 0; i + 1 < table.length; i++) {
    const at = (i + 0.5) / GRID
    for (; next < changing.length && changing[next].at <= at; next++) {
      const mark = changing[next]
      if (mark.kind === 'tempo') base = mark.value
      else if (mark.kind === 'first') base = first
      const slower = mark.kind === 'slower'
      change = undefined
      if (words && (slower || mark.kind === 'faster')) {
        const end = Math.min(changing[next + 1]?.at ?? beats, mark.at + CHANGE)
        change = { from: mark.at, to: Math.max(end, mark.at + 0.5), goal: slower ? 0.7 : 1.25 }
      }
    }
    let pace = Math.min(400, Math.max(10, base))
    if (change && at < change.to)
      pace *= 1 + ((change.goal - 1) * (at - change.from)) / (change.to - change.from)
    table[i + 1] = table[i] + 60 / pace / GRID
  }
  // A fermata holds its note for longer. The page shows it on several notes of one chord.
  const holds = [...Map.groupBy(stretches, (m) => m.at)]
    .map(([at, list]) => ({ at, beats: Math.min(...list.map((m) => m.beats)) }))
    .filter((m) => m.beats > 0)
    .sort((a, b) => a.at - b.at)
  const plain = (beat: number) => {
    const x = Math.min(table.length - 1, Math.max(0, beat * GRID))
    const i = Math.min(table.length - 2, Math.floor(x))
    return table[i] + (table[i + 1] - table[i]) * (x - i)
  }
  return (beat: number) => {
    let time = plain(beat)
    for (const hold of holds) {
      if (hold.at >= beat) break
      const end = Math.min(beat, hold.at + hold.beats)
      time += 0.7 * (plain(end) - plain(hold.at))
    }
    return time
  }
}

/** A function from beats to the level of the dynamics. It must read the beats in order. */
function loudness(marks: Mark[]) {
  const points: { at: number; level: number }[] = [{ at: 0, level: 0.5 }]
  const level = () => points[points.length - 1].level
  let wedge: { at: number; way: number } | undefined
  marks.forEach((mark, i) => {
    if (mark.kind === 'level') {
      if (wedge) points.push({ at: wedge.at, level: level() }, { at: mark.at, level: mark.value })
      else points.push({ at: mark.at, level: level() }, { at: mark.at, level: mark.value })
      wedge = undefined
    } else if (mark.kind === 'louder' || mark.kind === 'softer')
      wedge = { at: mark.at, way: mark.kind === 'louder' ? 1 : -1 }
    else if (mark.kind === 'even' && wedge) {
      const from = level()
      const goal = marks.slice(i + 1, i + 8).find((m) => m.kind === 'level' && m.at <= mark.at + 1)
      const guess = Math.min(0.88, Math.max(0.22, from + 0.12 * wedge.way))
      const wanted = goal?.kind === 'level' && (goal.value - from) * wedge.way > 0
      const to = wanted ? goal.value : guess
      points.push({ at: wedge.at, level: from }, { at: mark.at, level: to })
      wedge = undefined
    }
  })
  let i = 0
  return (beat: number) => {
    while (i + 1 < points.length && points[i + 1].at <= beat) i++
    const a = points[i]
    const b = points[i + 1]
    return b && b.at > a.at ? a.level + ((b.level - a.level) * (beat - a.at)) / (b.at - a.at) : a.level
  }
}

/** The key presses of one written note, in seconds from its start. */
function strokes(note: Written, seconds: number, tremolo: number) {
  const plain = [{ at: 0, length: seconds * note.hold, pitch: note.pitch }]
  const run = (pitches: number[], step: number) =>
    pitches.map((pitch, i) => ({
      at: i * step,
      length: i === pitches.length - 1 ? Math.max(step, seconds * note.hold - i * step) : step * 0.95,
      pitch,
    }))
  const { pitch, upper, lower } = note
  if (note.ornament === 'trill' && seconds > 3 * TRILL) {
    const count = Math.floor(seconds / TRILL / 2) * 2 + 1
    return run(
      Array.from({ length: count }, (_, i) => (i % 2 ? upper : pitch)),
      seconds / count,
    )
  }
  const short = Math.min(TRILL, seconds / 5)
  if (note.ornament === 'prall') return run([pitch, upper, pitch], short)
  if (note.ornament === 'mordent') return run([pitch, lower, pitch], short)
  if (note.ornament === 'turn') return run([upper, pitch, lower, pitch], short)
  if (tremolo > 0.04 && seconds > 1.5 * tremolo) {
    const count = Math.round(seconds / tremolo)
    return run(Array<number>(count).fill(pitch), seconds / count)
  }
  return plain
}

/** A measure that sounds, in seconds. `measure` is its index on the page. */
export interface Bar {
  measure: number
  start: number
  end: number
}

/** A score to play, with the fingers that the page shows. */
export interface PrintedScore extends MidiScore {
  fingers: Map<Note['id'], number>
  /** Each measure in the order that it sounds. */
  bars: Bar[]
}

export function performScore(root: Element, name: string): PrintedScore {
  if (root.name !== 'score-partwise') throw new Error('Only partwise MusicXML can be read.')
  const parts = root.children.filter((c) => c.name === 'part')
  // Of a song, play only the piano.
  const pianos = parts.filter((part) => all(part, 'staves').some((s) => number(s.text, 1) > 1))
  const measures = readMeasures(pianos.length ? pianos : parts)

  const written: Written[] = []
  const marks: Mark[] = []
  const held = new Map<string, Written>()
  const order: { at: number; beats: number; measure: number }[] = []
  let beats = 0
  for (const index of unroll(measures)) {
    order.push({ at: beats, beats: measures[index].beats, measure: index })
    const measure = measures[index]
    for (const mark of measure.marks) marks.push({ ...mark, at: mark.at + beats })
    for (const source of [...measure.notes].sort((a, b) => a.at - b.at)) {
      const note = { ...source, at: source.at + beats }
      const name = note.part + ' ' + note.pitch
      const before = held.get(name)
      if (note.tied && before && Math.abs(before.at + before.beats - note.at) < 0.01) {
        before.beats += note.beats
        before.hold = note.hold
        if (!note.ties) held.delete(name)
        continue
      }
      written.push(note)
      if (note.ties) held.set(name, note)
      else held.delete(name)
    }
    beats += measure.beats
  }
  marks.sort((a, b) => a.at - b.at)
  // Two voices can share a key. Then the longer note comes last and leads.
  written.sort((a, b) => a.at - b.at || a.pitch - b.pitch || a.beats - b.beats)

  const seconds = clock(marks, beats)
  const level = loudness(marks)
  const accents = new Set(marks.filter((m) => m.kind === 'accent').map((m) => m.at.toFixed(2)))
  // The melody is the highest note of the upper staff, also while faster notes move below it.
  // Tenuto marks in the lower staff give the melody to the left hand.
  const sung = new Set<Written>()
  const lead = written.filter((n) => n.tenuto && n.staff !== 1)
  const upper = written.filter((n) => n.staff === 1)
  let singing: Written | undefined
  upper.forEach((n, i) => {
    if (upper[i + 1]?.at === n.at) return
    if (singing && singing.pitch > n.pitch && singing.at + singing.beats > n.at + 0.01) return
    singing = n
    if (!lead.some((l) => l.at < n.at + 0.01 && l.at + l.beats > n.at + 0.01)) sung.add(n)
  })
  for (const n of lead) sung.add(n)

  type Press = Omit<Note, 'id'> & { finger: number }
  let presses: Press[] = []
  for (const note of written) {
    const start = seconds(note.at) + Math.max(0, note.roll) * 0.032
    const length = seconds(note.at + note.beats) - seconds(note.at)
    const step = note.tremolo ? length * (note.tremolo / note.beats) : 0
    const melody = sung.has(note)
    const velocity = Math.min(
      1,
      Math.max(
        0.12,
        level(note.at) +
          note.accent +
          (note.tenuto ? 0.05 : 0) +
          (accents.has(note.at.toFixed(2)) ? 0.15 : 0) +
          (melody ? 0.04 : -0.03),
      ),
    )
    const press = (time: number, duration: number, pitch: number, finger: number, soft = 0) =>
      presses.push({
        time: Math.max(0, time),
        duration: Math.max(0.05, duration),
        pitch,
        finger,
        velocity: Math.max(0.12, velocity - soft),
        // The planner takes a track as a staff, thus as a sign of the hand.
        track: note.staff,
        channel: 0,
      })
    note.graces.forEach((grace, i) => {
      const early = (note.graces.length - i) * GRACE
      press(start - early, GRACE * 0.95, grace.pitch, grace.finger, 0.06)
    })
    for (const stroke of strokes(note, length, step))
      press(
        start + stroke.at,
        stroke.length,
        stroke.pitch,
        stroke.at === 0 && stroke.pitch === note.pitch ? note.finger : 0,
        stroke.at ? 0.04 : 0,
      )
  }

  // One key plays one note at a time. It needs a moment to come up before it plays again.
  const warnings: string[] = []
  const inside = presses.filter((n) => n.pitch >= 21 && n.pitch <= 108)
  if (inside.length < presses.length) warnings.push('Some notes are outside the keyboard.')
  presses = []
  const latest = new Map<number, Press>()
  for (const note of inside.sort((a, b) => a.time - b.time || a.pitch - b.pitch)) {
    const before = latest.get(note.pitch)
    if (before && note.time - before.time < 0.03) {
      before.duration = Math.max(before.duration, note.duration)
      before.velocity = Math.max(before.velocity, note.velocity)
      before.finger ||= note.finger
      continue
    }
    if (before)
      before.duration = Math.max(0.02, Math.min(before.duration, note.time - before.time - 0.02))
    latest.set(note.pitch, note)
    presses.push(note)
  }
  if (!presses.length) throw new Error('This score has no piano notes.')

  const pedals: Pedal[] = []
  let down: number | undefined
  const end = Math.max(...presses.map((n) => n.time + n.duration))
  for (const mark of marks) {
    if (mark.kind !== 'pedal') continue
    const time = seconds(mark.at)
    if (down !== undefined && time > down)
      pedals.push({ time: down, duration: time - down, channel: 0 })
    // Catch the new harmony, not the end of the old one.
    down = mark.down ? time + 0.08 : undefined
  }
  if (down !== undefined && end > down) pedals.push({ time: down, duration: end - down, channel: 0 })

  const fingers = new Map<number, number>()
  const notes = presses.map(({ finger, ...note }, id) => {
    if (finger) fingers.set(id, finger)
    return { ...note, id }
  })
  const title = value(root, 'movement-title') || value(root, 'work', 'work-title') || name
  const bars = order.map(({ at, beats, measure }) => ({
    measure,
    start: seconds(at),
    end: seconds(at + beats),
  }))
  return { notes, pedals, duration: end + TAIL, title, warnings, fingers, bars }
}

import type { Finger, Hand, PlayedNote } from '@openpiano/score'
import type { Stage } from '../contract'
import { GLANCE, type Thoughts } from '../stage/motion/mind'
import { chooseFingers, type Held, type Place } from './fingers'
import { accompany, patterns, voice, type Chord } from './music'
import { HIGH, LOW, type LiveSound, type Voice } from './sound'

/** Played notes leave the top of the picture after this time, in seconds. */
const VISIBLE = 13
/** How far ahead the left hand knows its pattern, and how far ahead its sound is set. */
const AHEAD = 1.7
const SOUND_AHEAD = 0.12
/** Where now lies on the clock that the hand planner gets for each plan. */
const NOW = 2
/** Pressed this far below the middle, a key belongs to the left hand. */
const SPLIT = 57
/** A resting hand stays at least this many keys away from the other hand. */
const ROOM = 13

/** Keys pressed within this time are one chord. */
const CHORD = 0.12
const hold = (n: PlayedNote, time: number): Held =>
  ({ pitch: n.pitch, finger: n.finger, fresh: time - n.time < CHORD })

interface Live extends PlayedNote {
  /** What holds the key: a pointer, a computer key, or the pattern of the left hand. */
  by: string
  /** False for a key that no finger could reach. It sounds without a hand. */
  fingered: boolean
  /** When the finger leaves, if that is before the key comes up. */
  leaves: number
  voice?: Voice
  struck?: boolean
  damped?: boolean
}

export interface Settings {
  tempo: number
  pattern: number
  soft: boolean
  /** The dampers stay up. */
  pedal: boolean
}

/** Turns presses into sound, light and hands. All times are in seconds of `now`. */
export class Player {
  readonly settings: Settings = { tempo: 76, pattern: 1, soft: false, pedal: false }
  private readonly stage: Stage
  private readonly sound: LiveSound
  private readonly origin = performance.now()
  private readonly worker = new Worker(new URL('./hands.worker.ts', import.meta.url), {
    type: 'module',
  })
  private notes: Live[] = []
  private readonly places: Partial<Record<Hand, Place>> = {}
  private readonly timer: number
  private band?: {
    chord: Chord
    start: number
    made: number
    from: string
    /** The fingers for the whole pattern, when the hand can stay in one place. */
    grip?: { place: Place; fingers: Map<number, Finger> }
  }
  private count = 0
  private planning?: { notes: PlayedNote[]; base: number }
  private stale = true
  private planned = 0

  constructor(stage: Stage, sound: LiveSound) {
    this.stage = stage
    this.sound = sound
    this.worker.onmessage = ({ data }: MessageEvent<Thoughts>) => {
      const plan = this.planning
      this.planning = undefined
      if (plan) stage.play.follow(plan.notes, plan.base, data)
      this.plan()
    }
    this.timer = window.setInterval(() => this.tick(), 30)
    this.show()
  }

  get now() {
    return (performance.now() - this.origin) / 1000
  }

  /** The pitches that sound now. */
  get down(): Set<number> {
    const t = this.now
    return new Set(this.notes.filter((n) => n.time <= t && n.release > t).map((n) => n.pitch))
  }

  press(by: string, pitches: number[], velocity: number) {
    const hand: Hand = pitches[0] < SPLIT ? 'left' : 'right'
    const t = this.now
    this.add(by, pitches, t, Infinity, this.settings.soft ? velocity * 0.55 : velocity, hand)
    this.strike(t)
    this.show()
  }

  release(by: string) {
    const t = this.now
    let any = false
    for (const n of this.notes) {
      if (n.by !== by || n.release <= t) continue
      n.release = Math.max(t, n.time + 0.05)
      if (!this.settings.pedal) this.damp(n, n.release)
      any = true
    }
    if (any) this.show()
  }

  pedal(down: boolean) {
    this.settings.pedal = down
    if (down) return
    const t = this.now
    for (const n of this.notes) if (n.release <= t && n.by !== 'band') this.damp(n, t)
  }

  /** The left hand plays this chord until `stopChord`, or until another chord. */
  startChord(chord: Chord, from = '') {
    const t = this.now
    this.endBand(t)
    this.band = { chord, start: t, made: 0, from, grip: this.gripOf(chord) }
    this.tick()
    this.show()
  }

  /** One place of the hand for the whole pattern, if the hand can reach all of it. */
  private gripOf(chord: Chord) {
    const steps = patterns[this.settings.pattern].steps
    const pitches = [...new Set(steps.flatMap(([, voices]) => voice(chord, voices)))]
    const grip = pitches.length < 6 ? chooseFingers('left', pitches, [], this.places.left) : undefined
    return grip && { place: grip.place, fingers: new Map(pitches.map((p, i) => [p, grip.fingers[i]])) }
  }

  /** `from` stops the chord only if the same key started it. */
  stopChord(from?: string) {
    if (!this.band || (from !== undefined && from !== this.band.from)) return
    this.endBand(this.now)
    this.band = undefined
    this.show()
  }

  /** Continue the chord with the new tempo or pattern. */
  changeBand() {
    if (this.band) this.startChord(this.band.chord, this.band.from)
  }

  silence() {
    this.stopChord()
    const t = this.now
    for (const n of this.notes) {
      n.release = Math.min(n.release, t)
      this.damp(n, t)
    }
    this.show()
  }

  dispose() {
    this.silence()
    clearInterval(this.timer)
    this.worker.terminate()
  }

  private endBand(t: number) {
    for (const n of this.notes) {
      if (n.by !== 'band' || n.damped) continue
      n.release = Math.min(n.release, Math.max(t, n.time))
      this.damp(n, t)
    }
    this.notes = this.notes.filter((n) => n.by !== 'band' || n.time <= t)
  }

  private damp(n: Live, t: number) {
    if (n.damped) return
    n.damped = true
    n.voice?.damp(this.sound.context.currentTime + t - this.now)
  }

  private strike(horizon: number) {
    const t = this.now
    for (const n of this.notes) {
      if (n.struck || n.time > horizon) continue
      n.struck = true
      n.voice = this.sound.strike(
        n.pitch,
        n.velocity,
        this.sound.context.currentTime + Math.max(0, n.time - t),
      )
    }
  }

  private add(by: string, pitches: number[], time: number, release: number, velocity: number,
    hand: Hand) {
    for (const n of this.notes) {
      // A key has to come up before it can go down again.
      if (!pitches.includes(n.pitch) || n.release < time - 0.03 || n.time > time) continue
      n.release = Math.max(n.time + 0.02, time - 0.03)
      this.damp(n, time)
    }
    const hands = this.handsFor(by, pitches, hand, time)
    let grip: ReturnType<typeof chooseFingers>
    let own: Live[] = []
    const steady = by === 'band' ? this.band?.grip : undefined
    let used = hands[0] ?? hand
    if (steady) {
      grip = { fingers: pitches.map((p) => steady.fingers.get(p)!), held: [], place: steady.place }
    } else for (const h of hands) {
      own = this.holding(h, time)
      grip = chooseFingers(h, pitches, own.map((n) => hold(n, time)), this.places[h])
      used = h
      if (grip) break
    }
    if (!grip && hands.length) {
      // The hand gives up the furthest keys until it can take the new ones, as a player would.
      used = hands[0]
      const middle = (Math.min(...pitches) + Math.max(...pitches)) / 2
      own = this.holding(used, time)
        .sort((a, b) => Math.abs(a.pitch - middle) - Math.abs(b.pitch - middle))
      while (!grip && own.length) {
        const n = own.pop()!
        n.leaves = Math.max(n.time + 0.02, time - 0.05)
        grip = chooseFingers(used, pitches, own.map((o) => hold(o, time)), this.places[used])
      }
    }
    if (grip) {
      this.places[used] = grip.place
      for (const [i, n] of own.entries()) n.finger = grip.held[i]
    }
    pitches.forEach((pitch, i) => {
      this.notes.push({
        id: this.count++,
        pitch,
        time,
        duration: Infinity,
        velocity,
        track: 0,
        channel: 0,
        hand: used,
        finger: grip?.fingers[i] ?? (3 as Finger),
        release,
        by,
        fingered: !!grip,
        leaves: release,
      })
    })
  }

  /** The keys that a hand holds at a time. */
  private holding(hand: Hand, time: number) {
    return this.notes.filter(
      (n) => n.hand === hand && n.fingered && Math.min(n.release, n.leaves) > time,
    )
  }

  /** The hands that may take a key, the best one first. They never cross for it. */
  private handsFor(by: string, pitches: number[], hand: Hand, time: number): Hand[] {
    if (by === 'band') return [hand]
    const low = Math.min(...pitches)
    const high = Math.max(...pitches)
    const holds = (h: Hand) => this.holding(h, time).map((n) => n.pitch)
    const free: Hand[] = []
    if (high < Math.min(...holds('right'))) free.push('left')
    if (low > Math.max(...holds('left'))) free.push('right')
    // The left hand is busy with its pattern. A key inside or below it sounds without a hand, but
    // the thumbs may share the top of it.
    if (this.band) {
      const pattern = this.notes
        .filter((n) => n.by === 'band' && n.release > time - 0.3)
        .map((n) => n.pitch)
      return low > Math.max(...pattern) - 6 ? ['right'] : []
    }
    const last = this.places
    const near = (h: Hand) => {
      const place = last[h]?.pitch
      return place === undefined || Math.abs(place - (low + high) / 2) < ROOM
    }
    // The other hand helps only from close by, and only on its own side.
    return free.filter((h) => h === hand || near(h)).sort((a) => (a === hand ? -1 : 1))
  }

  /** Whether a hand without keys is still where the other hand plays now. */
  private inTheWay(hand: Hand, t: number) {
    if (this.holding(hand, t).length) return false
    const own = this.notes.filter((n) => n.hand === hand && n.fingered && n.time <= t).at(-1)
    if (!own || this.notes.some((n) => n.hand === hand && n.time > t)) return false
    return this.holding(hand === 'left' ? 'right' : 'left', t).some(
      (n) => n.time > own.time && (hand === 'left' ? n.pitch - own.pitch : own.pitch - n.pitch) < 7,
    )
  }

  /** Where a hand without keys waits: over its last key, or further out if the other hand is there. */
  private waiting(hand: Hand, own: Live[]) {
    const pitch = own.at(-1)?.pitch ?? (hand === 'left' ? 48 : 67)
    const from = own.at(-1)?.time ?? -1
    const t = this.now
    // Only a hand that played later pushes this one away.
    const others = this.notes
      .filter((n) => n.hand !== hand && n.fingered && n.time > from && n.release > t - 1.2)
      .map((n) => n.pitch)
    const last = this.notes.filter((n) => n.hand !== hand && n.fingered && n.time <= t).at(-1)
    if (last && last.time > from) others.push(last.pitch)
    if (!others.length) return pitch
    return hand === 'left'
      ? Math.max(LOW + 5, Math.min(pitch, Math.min(...others) - ROOM))
      : Math.min(HIGH - 5, Math.max(pitch, Math.max(...others) + ROOM))
  }

  private tick() {
    const t = this.now
    const { band } = this
    let changed = false
    if (band) {
      const rate = this.settings.tempo / 60
      const to = (t + AHEAD - band.start) * rate
      // A tab in the background sleeps. Go on from now and do not play all that it missed.
      const from = Math.max(band.made, (t - band.start) * rate - 0.05)
      if (to > from) {
        const pattern = patterns[this.settings.pattern]
        for (const beat of accompany(band.chord, pattern, from, to)) {
          const time = band.start + beat.at / rate
          const velocity = (0.36 + 0.07 * beat.accent) * (this.settings.soft ? 0.6 : 1)
          this.add('band', beat.pitches, time, time + beat.length / rate, velocity, 'left')
          changed = true
        }
        band.made = to
      }
    }
    this.strike(t + SOUND_AHEAD)
    const kept = this.notes.filter((n) => n.release > t - VISIBLE)
    if (kept.length !== this.notes.length) {
      this.notes = kept
      changed = true
    }
    if (changed) this.show()
    else if (t - this.planned > GLANCE - NOW - 2) this.plan(true)
  }

  private show() {
    this.stage.play.show(this.notes)
    this.plan(true)
  }

  /** Ask the worker for hands that fit the notes. One plan at a time, always from the newest notes. */
  private plan(changed = false) {
    this.stale ||= changed
    if (!this.stale || this.planning) return
    this.stale = false
    const t = this.now
    const base = t - NOW
    const latest = GLANCE - 1.2
    const notes: PlayedNote[] = []
    for (const hand of ['left', 'right'] as const) {
      const own = this.notes
        .filter((n) => n.hand === hand && n.fingered)
        .sort((a, b) => a.time - b.time)
      const near = this.inTheWay(hand, t)
        ? []
        : own.filter((n) => Math.min(n.release, n.leaves) > t - 1.2)
      const last = new Map<Finger, PlayedNote>()
      if (!near.length) {
        // The hand rests over the last key it played.
        const seat = own.at(-1)
        const finger = seat?.finger ?? 3
        const pitch = this.waiting(hand, own)
        near.push({ ...(seat ?? this.seat(hand)), pitch, finger, time: t - 1.4, release: t - 1.2,
          leaves: t - 1.2 })
      }
      for (const n of near) {
        const time = Math.max(0.3, n.time - base)
        const release = Math.min(latest, Math.max(time + 0.04, Math.min(n.release, n.leaves) - base))
        const before = last.get(n.finger)
        // One finger holds one key. A key that is still down got its finger later than an old one.
        if (before && before.release > release && before.release > NOW) continue
        if (before && before.release > time - 0.03)
          before.release = Math.max(before.time + 0.02, time - 0.03)
        const note: PlayedNote = {
          id: n.id,
          pitch: n.pitch,
          time,
          duration: release - time,
          velocity: n.velocity,
          track: 0,
          channel: 0,
          hand,
          finger: n.finger,
          release,
        }
        last.set(n.finger, note)
        notes.push(note)
      }
    }
    notes.sort((a, b) => a.time - b.time)
    this.planned = t
    this.planning = { notes, base }
    this.worker.postMessage(notes)
  }

  private seat(hand: Hand): Live {
    return {
      id: -1,
      pitch: 60,
      time: 0,
      duration: 0,
      velocity: 0.4,
      track: 0,
      channel: 0,
      hand,
      finger: 3,
      release: 0,
      by: '',
      fingered: true,
      leaves: 0,
    }
  }
}

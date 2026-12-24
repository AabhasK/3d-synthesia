import { PlaybackSession, sequence, type Sound } from '@openpiano/audio'
import type { Score } from '@openpiano/score'
import { Bank } from '../../engine/packages/audio/src/bank'
import { Instrument } from '../../engine/packages/audio/src/instrument'

/** The lowest and highest key that is ready to play. */
export const LOW = 21
export const HIGH = 108
/** The middle loudness first. The others load after it and give the tone of soft and loud keys. */
const LAYERS = [0.5, 0.3, 0.76]

function strike(pitch: number, velocity: number): Sound {
  const note = { id: 0, pitch, time: 0, duration: 1, velocity, track: 0, channel: 0 }
  const score = { title: '', warnings: [], notes: [note], pedals: [], duration: 1 } as Score
  return sequence(score).find((s) => /^\d+-\d+$/.test(s.sample))!
}

export interface Voice {
  /** Let the damper fall at `when`, in seconds of the audio clock. */
  damp(when: number): void
}

/** The sampled piano of the player, struck one key at a time. */
export class LiveSound {
  readonly context = new AudioContext({ latencyHint: 'interactive' })
  private readonly session = new PlaybackSession()
  private readonly instrument: Instrument
  private readonly input: AudioNode
  private readonly bank: Bank
  private readonly table: Sound[][]

  constructor(volume: number, light: boolean) {
    this.instrument = new Instrument(this.context, new Bank([]), volume)
    // The engine schedules whole notes. A live note has no end yet, so it needs its own envelope
    // before the same room and limiter.
    this.input = (this.instrument as unknown as { input: AudioNode }).input
    const layers = light ? LAYERS.slice(0, 1) : LAYERS
    const pitches = Array.from({ length: HIGH - LOW + 1 }, (_, i) => LOW + i)
    this.table = layers.map((v) => pitches.map((p) => strike(p, v)))
    const middleOut = pitches.toSorted((a, b) => Math.abs(a - 60) - Math.abs(b - 60))
    this.bank = new Bank(this.table.flatMap((row) => middleOut.map((p) => row[p - LOW])))
  }

  /** Call in a user gesture. Rejects when no sample can load. */
  async start() {
    this.session.activate(this.context)
    void this.context.resume()
    await this.bank.prepare()
  }

  set volume(level: number) {
    this.instrument.setVolume(level)
  }

  /** The nearest sample that has arrived, with the speed for `pitch`. */
  private find(pitch: number, velocity: number) {
    const order = this.table
      .map((row, i) => ({ row, far: Math.abs(LAYERS[i] - velocity) }))
      .sort((a, b) => a.far - b.far)
    for (let away = 0; away < 88; away++) {
      for (const { row } of order) {
        for (const p of away ? [pitch - away, pitch + away] : [pitch]) {
          const sound = row[p - LOW]
          if (sound && this.bank.has(sound.sample))
            return { sample: this.bank.get(sound.sample), speed: sound.speed * 2 ** ((pitch - p) / 12) }
        }
      }
    }
  }

  strike(pitch: number, velocity: number, when: number): Voice | undefined {
    const found = this.find(pitch, velocity)
    if (!found) return
    const { level, decay } = strike(pitch, velocity)
    const { context } = this
    const source = context.createBufferSource()
    source.buffer = found.sample
    source.playbackRate.value = found.speed
    const envelope = context.createGain()
    envelope.gain.value = level
    source.connect(envelope).connect(this.input)
    const start = Math.max(when, context.currentTime)
    source.start(start)
    source.onended = () => envelope.disconnect()
    return {
      damp: (at) => {
        const now = context.currentTime
        if (at <= start && start > now) return source.stop()
        const from = Math.max(at, now, start)
        envelope.gain.cancelScheduledValues(from)
        envelope.gain.setValueAtTime(level, from)
        envelope.gain.exponentialRampToValueAtTime(level * 0.001, from + decay)
        source.stop(from + decay)
      },
    }
  }

  /** Let the last notes ring out, then give the audio device back. */
  close() {
    this.bank.cancel()
    this.session.dispose()
    setTimeout(() => void this.context.close(), 900)
  }
}

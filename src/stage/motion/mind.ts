import { Quaternion, Vector3 } from 'three'
import skeleton from '../../../engine/packages/motion/src/data/rig.json'
import model from './pose.json'
import type { PlayedNote } from '@openpiano/score'
import { home, limit, Part, prepare } from './action'

/*
 * The resting pose of a hand, learned from recordings of pianists. A small convolutional network
 * reads the notes of a hand with their fingers, about one second to each side, and gives the
 * wrist and the five pads. See `CREDITS.md` for the source of the weights and their license.
 */

/** A wrist pose, with the pads relative to their knuckles in the frame of the hand. */
export interface Pose {
  position: Vector3
  yaw: number
  pitch: number
  roll: number
  tips: Vector3[]
}

const { features: INPUTS, channels: WIDTH, outputs: OUTPUTS, dilations, rate: RATE } = model
const KERNEL = 5
/** Frames of context that the network needs on each side. */
const CONTEXT = dilations.reduce((sum, d) => sum + d * (KERNEL >> 1), 0)
const CHUNK = 256
/** Chunks that `think` gives at a time. The first ones are enough to start the piece. */
const BATCH = 4
const roots = skeleton.map((points) => new Vector3(...(points[0] as [number, number, number])))

const weights = (() => {
  const text = atob(model.weights)
  const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0))
  const raw = new Int16Array(bytes.buffer)
  const layers = [
    [INPUTS, 1, WIDTH],
    ...dilations.flatMap(() => [
      [WIDTH, KERNEL, WIDTH],
      [WIDTH, 1, WIDTH],
    ]),
    [WIDTH, 1, OUTPUTS],
  ]
  let offset = 0
  return layers.map(([input, kernel, output], i) => {
    const take = (count: number, scale: number) => {
      const part = Float32Array.from(raw.subarray(offset, offset + count), (v) => v * scale)
      offset += count
      return part
    }
    const weight = take(output * input * kernel, model.scales[i * 2])
    return { input, kernel, output, weight, bias: take(output, model.scales[i * 2 + 1]) }
  })
})()

/** A convolution over frames. Rows are channels, thus the inner loop runs along time. */
function convolve(layer: (typeof weights)[number], data: Float32Array[], dilation = 1) {
  const length = data[0].length
  const half = layer.kernel >> 1
  return Array.from({ length: layer.output }, (_, o) => {
    const out = new Float32Array(length).fill(layer.bias[o])
    for (let i = 0; i < layer.input; i++) {
      const source = data[i]
      for (let k = 0; k < layer.kernel; k++) {
        const w = layer.weight[(o * layer.input + i) * layer.kernel + k]
        const shift = (k - half) * dilation
        const end = Math.min(length, length - shift)
        for (let t = Math.max(0, -shift); t < end; t++) out[t] += w * source[t + shift]
      }
    }
    return out
  })
}

function run(input: Float32Array[]) {
  let state = convolve(weights[0], input)
  dilations.forEach((dilation, i) => {
    const wide = convolve(weights[1 + i * 2], state, dilation)
    for (const row of wide) for (let t = 0; t < row.length; t++) row[t] = Math.max(0, row[t])
    const change = convolve(weights[2 + i * 2], wide)
    state = state.map((row, c) => row.map((v, t) => v + change[c][t]))
  })
  return convolve(weights[weights.length - 1], state)
}

interface Press {
  start: number
  end: number
  x: number
  dark: number
  velocity: number
}

/** The notes of one hand, as the network reads them. */
class Score {
  readonly notes: (Press & { finger: number })[]
  private readonly fingers: Press[][]
  private readonly seconds = new Map<number, Score['notes']>()
  constructor(part: Part) {
    this.notes = part.all.map((n) => ({
      start: n.time,
      end: n.release,
      x: n.x * part.side,
      dark: n.dark ? 1 : 0,
      velocity: n.velocity,
      finger: n.finger - 1,
    }))
    this.fingers = home.map((_, f) => this.notes.filter((n) => n.finger === f))
  }
  /** The notes within some seconds of `t`. A second of the piece shares one list. */
  private near(t: number) {
    const second = Math.floor(t)
    let list = this.seconds.get(second)
    if (!list) {
      list = this.notes.filter((n) => n.start < second + 9 && n.end > second - 8)
      this.seconds.set(second, list)
    }
    return list
  }
  /** Where the notes near `t` want the hand. */
  center(t: number) {
    let sum = 0,
      total = 0
    // Distant notes add nothing. Only a long rest needs all notes.
    const near = this.near(t)
    for (const n of near.length ? near : this.notes) {
      const gap = Math.max(n.start - t, t - n.end, 0)
      const w = Math.exp(-gap / 0.12) + 0.02 * Math.exp(-gap) + 1e-9 * Math.exp(-gap / 20)
      sum += w * (n.x - home[n.finger])
      total += w
    }
    return total > 0 ? sum / total : 159
  }
  read(t: number, center: number, row: number, out: Float32Array[]) {
    this.fingers.forEach((list, f) => {
      if (!list.length) return
      let l = 0,
        r = list.length
      while (l < r) {
        const m = (l + r) >> 1
        if (list[m].start > t) r = m
        else l = m + 1
      }
      const p = list[Math.max(0, l - 1)],
        q = list[Math.min(l, list.length - 1)]
      const since = l > 0 ? Math.max(0, t - p.end) : 99
      const until = l < list.length ? q.start - t : 99
      const a = Math.exp(-since / 0.15),
        b = Math.exp(-until / 0.15)
      const blend = (u: number, v: number) => (Math.max(a, b) * (a * u + b * v)) / (a + b + 1e-6)
      const near = Math.max(a, b)
      const x = (a * p.x + b * q.x) / (a + b + 1e-6)
      out[f * 6][row] = since === 0 ? 1 : 0
      out[f * 6 + 1][row] = a
      out[f * 6 + 2][row] = b
      out[f * 6 + 3][row] = near * limit((x - center - home[f]) / 40, -4, 4)
      out[f * 6 + 4][row] = blend(p.dark, q.dark)
      out[f * 6 + 5][row] = blend(p.velocity, q.velocity)
    })
  }
}

/** Output of the network for each hand, in chunks of frames. */
export type Thoughts = Map<number, Float32Array[][]>

export class Mind {
  private readonly scores: [Score, Score]
  private readonly chunks: Thoughts
  /** `thoughts` are the chunks from `think` for the same notes. Others are made when needed. */
  constructor(parts: [Part, Part], thoughts: Thoughts = new Map()) {
    this.scores = [new Score(parts[0]), new Score(parts[1])]
    this.chunks = thoughts
  }

  /** Run the network up to `end` seconds, some chunks at a time. */
  *think(end: number): Generator<Thoughts> {
    const last = Math.floor((end * RATE) / CHUNK)
    for (let from = -1; from <= last; from += BATCH) {
      const part: Thoughts = new Map()
      for (let i = from; i < Math.min(from + BATCH, last + 1); i++) part.set(i, this.chunk(i))
      yield part
    }
  }

  first(): Thoughts {
    return new Map([[0, this.chunk(0)]])
  }

  private chunk(index: number) {
    let result = this.chunks.get(index)
    if (result) return result
    const length = CHUNK + 2 * CONTEXT
    const time = (row: number) => (index * CHUNK - CONTEXT + row) / RATE
    const centers = this.scores.map((s) =>
      Float32Array.from({ length: length + 2 }, (_, i) => s.center(time(i - 1))),
    )
    result = this.scores.map((score, h) => {
      const input = Array.from({ length: INPUTS }, () => new Float32Array(length))
      for (let row = 0; row < length; row++) {
        const c = centers[h][row + 1]
        score.read(time(row), c, row, input)
        input[30][row] = limit(((centers[h][row + 2] - centers[h][row]) * RATE) / 800, -3, 3)
        input[31][row] = c / 600
        input[32][row] = limit((c + centers[1 - h][row + 1]) / 300, -3, 3)
      }
      input.forEach((row, i) => row.forEach((v, t) => (row[t] = v / model.inputScale[i])))
      return run(input).map((row, i) => {
        const part = row.slice(CONTEXT, CONTEXT + CHUNK)
        return part.map(
          (v, t) =>
            v * model.deviation[i] + model.mean[i] + (i === 0 ? centers[h][CONTEXT + t + 1] : 0),
        )
      })
    })
    this.chunks.set(index, result)
    return result
  }

  /** The pose of a hand, 0 for the left, in its own frame. */
  at(hand: number, t: number): Pose {
    const frame = Math.floor(t * RATE)
    const u = t * RATE - frame,
      s = 1 - u
    const spline = [s ** 3, 3 * u ** 3 - 6 * u * u + 4, 3 * s ** 3 - 6 * s * s + 4, u ** 3]
    const v = new Array<number>(OUTPUTS).fill(0)
    for (let k = 0; k < 4; k++) {
      const f = frame + k - 1
      const index = Math.floor(f / CHUNK)
      const data = this.chunk(index)[hand]
      for (let i = 0; i < OUTPUTS; i++) v[i] += (spline[k] / 6) * data[i][f - index * CHUNK]
    }
    return {
      position: new Vector3(v[0], v[1], v[2]),
      yaw: v[3],
      pitch: v[4],
      roll: v[5],
      tips: roots.map((_, i) => new Vector3(v[6 + i * 3], v[7 + i * 3], v[8 + i * 3])),
    }
  }
}

/**
 * Run the network for all notes. This takes seconds, thus the worker does it, and the piece starts
 * after the first part.
 */
export function think(notes: PlayedNote[]): Generator<Thoughts> {
  const { events } = prepare(notes)
  const mind = new Mind([new Part(events, 'left'), new Part(events, 'right')])
  return mind.think(events.reduce((end, n) => Math.max(end, n.release), 0) + 3)
}

/** The first chunk alone, for some notes in the first seconds of a clock of their own. */
export function glance(notes: PlayedNote[]): Thoughts {
  const { events } = prepare(notes)
  return new Mind([new Part(events, 'left'), new Part(events, 'right')]).first()
}

/** The seconds that `glance` covers. */
export const GLANCE = CHUNK / RATE

/** The pads of a pose for a wrist at `origin` with the rotation `q`. */
export const place = (tips: Vector3[], origin: Vector3, q: Quaternion) =>
  tips.map((tip, i) => tip.clone().add(roots[i]).applyQuaternion(q).add(origin))

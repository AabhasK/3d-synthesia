import { parseMidi } from '@openpiano/score'
import type { MidiScore, PlayedNote } from '@openpiano/score'
import { planPerformance } from './index'
import { printedFingers } from './printed'
import { think, type Thoughts } from '../stage/motion/mind'

export interface WorkerRequest {
  bytes: ArrayBuffer
  name: string
  /** The library piece, if any, to find its printed fingers. */
  piece?: string
  /** The time that the first note needs to fall, in seconds. */
  fall: number
}

/** The score comes first, so that its samples can load during the slower planning. */
export type WorkerResponse =
  | { score: MidiScore; leadIn: number }
  | { notes: PlayedNote[]; thoughts: Thoughts }
  | { error: string }

function delay<T extends { time: number }>(items: readonly T[], seconds: number): T[] {
  return items.map((item) => ({ ...item, time: item.time + seconds }))
}

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  const post = (response: WorkerResponse, transfer: Transferable[] = []) =>
    self.postMessage(response, { transfer })
  try {
    const score = parseMidi(data.bytes, data.name)
    if (!score.notes.length) throw new Error('No piano notes fit on the keyboard.')
    // The silence is part of the score, so notes, hands and sound share one clock from the start.
    const first = score.notes.reduce((time, note) => Math.min(time, note.time), Infinity)
    const leadIn = Math.max(0, data.fall - first)
    post({
      score: {
        ...score,
        notes: delay(score.notes, leadIn),
        pedals: delay(score.pedals, leadIn),
        duration: score.duration + leadIn,
      },
      leadIn,
    })
    const plan = planPerformance(score.notes, score.pedals, printedFingers(data.piece))
    if (!plan.notes.length) throw new Error('No piano notes fit on the keyboard.')
    const notes = delay(plan.notes, leadIn).map((note) => ({
      ...note,
      release: note.release + leadIn,
    }))
    const thoughts = think(notes)
    const buffers = [...thoughts.values()].flat(2).map((row) => row.buffer)
    post({ notes, thoughts }, buffers)
  } catch (err) {
    post({ error: err instanceof Error ? err.message : 'Cannot read this file.' })
  }
}

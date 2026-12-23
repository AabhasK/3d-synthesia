import { parseMidi } from '@openpiano/score'
import type { MidiScore, PlayedNote } from '@openpiano/score'
import { planPerformance } from './index'
import { printedFingers } from './printed'

export interface WorkerRequest {
  bytes: ArrayBuffer
  name: string
  /** The library piece, if any, to find its printed fingers. */
  piece?: string
}

export type WorkerResponse =
  { score: MidiScore; notes: PlayedNote[]; skipped: number } | { error: string }

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  let response: WorkerResponse
  try {
    const score = parseMidi(data.bytes, data.name)
    const { notes, unplayed } = planPerformance(
      score.notes,
      score.pedals,
      printedFingers(data.piece),
    )
    if (!notes.length) throw new Error('No piano notes fit on the keyboard.')
    response = { score, notes, skipped: unplayed.length }
  } catch (err) {
    response = { error: err instanceof Error ? err.message : 'Cannot read this file.' }
  }
  self.postMessage(response)
}

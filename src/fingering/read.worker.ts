import { parseMidi, writeMidi } from '@openpiano/score'
import type { MidiScore, PlayedNote } from '@openpiano/score'
import { express } from '../expression'
import { planPerformance } from './index'
import { printedFingers } from './printed'
import { findAbc, performAbc } from '../score/abc'
import { performScore, type Bar } from '../score/musicxml'
import { looksLikeXml, musicXmlText, readXml } from '../score/xml'
import { think, type Thoughts } from '../stage/motion/mind'

export interface WorkerRequest {
  bytes: ArrayBuffer
  name: string
  /** The library piece, if any, to find its printed fingers. */
  piece?: string
  /** The time that the first note needs to fall, in seconds. */
  fall: number
}

/** The page of an opened MusicXML file, and when each of its measures sounds. */
export interface Sheet {
  xml: string
  measures: Bar[]
}

/** The score comes first, so that its samples can load during the slower planning. */
export type WorkerResponse =
  | { score: MidiScore; leadIn: number; sheet?: Sheet }
  | { notes: PlayedNote[]; thoughts: Thoughts }
  /** The rest of the thoughts, while the piece already plays. */
  | { more: Thoughts }
  | { done: true }
  | { error: string }

function delay<T extends { time: number }>(items: readonly T[], seconds: number): T[] {
  return items.map((item) => ({ ...item, time: item.time + seconds }))
}

/** ABC notation becomes MIDI, with a track for each hand. */
function readNotes(bytes: ArrayBuffer, name: string): MidiScore {
  const [m, t] = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength))
  const abc = m === 0x4d && t === 0x54 ? undefined : findAbc(new TextDecoder().decode(bytes))
  if (abc === undefined) return parseMidi(bytes, name)
  const tune = performAbc(abc)
  const midi = writeMidi({ ...tune, title: tune.title || name })
  return parseMidi(midi.slice().buffer, name)
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  const post = (response: WorkerResponse, transfer: Transferable[] = []) =>
    self.postMessage(response, { transfer })
  try {
    const xml = looksLikeXml(data.bytes) ? await musicXmlText(data.bytes) : undefined
    const printed = xml === undefined ? undefined : performScore(readXml(xml), data.name)
    const score = printed ?? readNotes(data.bytes, data.name)
    if (!score.notes.length) throw new Error('No piano notes fit on the keyboard.')
    // The silence is part of the score, so notes, hands and sound share one clock from the start.
    const first = score.notes.reduce((time, note) => Math.min(time, note.time), Infinity)
    const leadIn = Math.max(0, data.fall - first)
    post({
      score: {
        title: score.title,
        warnings: score.warnings,
        notes: delay(score.notes, leadIn),
        pedals: delay(score.pedals, leadIn),
        duration: score.duration + leadIn,
      },
      leadIn,
      ...(xml !== undefined &&
        printed && {
          sheet: {
            xml,
            measures: printed.bars.map((bar) => ({
              ...bar,
              start: bar.start + leadIn,
              end: bar.end + leadIn,
            })),
          },
        }),
    })
    const plan = planPerformance(
      score.notes,
      score.pedals,
      printed?.fingers ?? printedFingers(data.piece),
    )
    if (!plan.notes.length) throw new Error('No piano notes fit on the keyboard.')
    const planned = delay(plan.notes, leadIn).map((note) => ({
      ...note,
      release: note.release + leadIn,
    }))
    const notes = express(planned, delay(score.pedals, leadIn))
    let begun = false
    for (const thoughts of think(notes)) {
      const buffers = [...thoughts.values()].flat(2).map((row) => row.buffer)
      post(begun ? { more: thoughts } : { notes, thoughts }, buffers)
      begun = true
    }
    post({ done: true })
  } catch (err) {
    post({ error: err instanceof Error ? err.message : 'Cannot read this file.' })
  }
}

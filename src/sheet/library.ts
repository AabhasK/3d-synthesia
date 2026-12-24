import available from './library.json'
import type { Bar } from './layout'
import { musicXmlText } from '../score/xml'

const pieces = new Set(available)
/** Browsers keep the files for a month. Raise this when a file in `public/scores/` changes. */
const EDITION = 2

/**
 * The printed score of a library piece, or nothing if there is none. The recording has its own
 * tempo and repeats, so a second file gives the time of each measure: index, start, end, in turn.
 */
export async function librarySheet(piece: string, leadIn: number) {
  if (!pieces.has(piece)) return
  const get = async (type: string) => {
    const reply = await fetch(`/scores/${piece}.${type}?v=${EDITION}`, { priority: 'low' })
    if (!reply.ok) throw Error('No score')
    return reply
  }
  const [score, times] = await Promise.all([get('mxl'), get('json')])
  const xml = await musicXmlText(await score.arrayBuffer())
  const list = (await times.json()) as number[]
  const measures: Bar[] = []
  for (let i = 0; i < list.length; i += 3)
    measures.push({ measure: list[i], start: list[i + 1] + leadIn, end: list[i + 2] + leadIn })
  return { xml, measures }
}

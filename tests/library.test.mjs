import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseMidi, pieces, pieceId, searchPieces } from '@openpiano/score'
import { planPerformance } from '../src/fingering/index.ts'
import { printedFingers } from '../src/fingering/printed.ts'

test('every listed piece is playable MIDI', async () => {
  assert.ok(pieces.length >= 332)
  for (const piece of pieces) {
    const bytes = await readFile(new URL('../engine/public/music/' + piece.path, import.meta.url))
    const score = parseMidi(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      piece.title,
    )
    assert.ok(score.duration > 0 && score.notes.length > 0, piece.path)
  }
})

test('opening repertoire has playable finger assignments', async () => {
  for (const id of ['141', '029', '041']) {
    const piece = pieces.find((p) => pieceId(p) === id)
    const bytes = await readFile(new URL('../engine/public/music/' + piece.path, import.meta.url))
    const score = parseMidi(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      piece.title,
    )
    const plan = planPerformance(score.notes, score.pedals, printedFingers(id))
    assert.equal(plan.notes.length, score.notes.length, piece.title)
  }
})

test('Für Elise opens with 4-3-4-3-4, each time it comes back', async () => {
  const bytes = await readFile(new URL('../engine/public/music/classics/041.mid', import.meta.url))
  const score = parseMidi(Uint8Array.from(bytes).buffer, 'Für Elise')
  const plan = planPerformance(score.notes, score.pedals, printedFingers('041'))
  const right = plan.notes.filter((note) => note.hand === 'right')
  const theme = [76, 75, 76, 75, 76, 71, 74, 72, 69]
  let count = 0
  right.forEach((_, i) => {
    const phrase = right.slice(i, i + theme.length)
    if (phrase.map((note) => note.pitch).join() !== theme.join()) return
    count++
    assert.equal(phrase.map((note) => note.finger).join(''), '434341431')
  })
  assert.ok(count >= 8, count + ' themes')
})

test('search accepts unaccented titles and mixed composer queries', () => {
  assert.ok(searchPieces(pieces, 'beethoven fur elise').some((p) => pieceId(p) === '041'))
  assert.ok(searchPieces(pieces, 'clair debussy').some((p) => pieceId(p) === '141'))
})

test('all local credits links resolve', async () => {
  const html = await readFile(new URL('../src/credits.html', import.meta.url), 'utf8')
  for (const [, path] of html.matchAll(/href="(\/licenses\/[\w.-]+)"/g)) {
    const text = await readFile(new URL('../public' + path, import.meta.url), 'utf8').catch(() =>
      readFile(new URL('../engine/public' + path, import.meta.url), 'utf8'),
    )
    assert.ok(text.trim().length, path)
  }
})

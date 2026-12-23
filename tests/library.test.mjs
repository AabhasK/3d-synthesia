import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseMidi, pieces, pieceId, searchPieces } from '@openpiano/score'
import { planPerformance } from '@openpiano/fingering'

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
    const plan = planPerformance(score.notes, score.pedals)
    assert.equal(plan.notes.length, score.notes.length, piece.title)
  }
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

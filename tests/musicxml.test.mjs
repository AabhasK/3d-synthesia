import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { looksLikeXml, musicXmlText, readXml } from '../src/score/xml.ts'
import { performScore, unroll } from '../src/score/musicxml.ts'

const note = (step, octave, extra = '', duration = 1, before = '') =>
  `<note>${before}<pitch><step>${step}</step><octave>${octave}</octave></pitch>` +
  `<duration>${duration}</duration><voice>1</voice>${extra}</note>`
const marks = (inner) => `<notations>${inner}</notations>`
const direction = (type, sound = '') =>
  `<direction><direction-type>${type}</direction-type>${sound}</direction>`
const score = (...measures) =>
  '<?xml version="1.0"?><!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "x">' +
  '<score-partwise><!-- a > b --><part id="P1">' +
  measures.map((m, i) => `<measure number="${i + 1}">${m}</measure>`).join('') +
  '</part></score-partwise>'
const start =
  '<attributes><divisions>1</divisions><key><fifths>0</fifths></key></attributes>' +
  '<sound tempo="60"/>'
const play = (...measures) => performScore(readXml(score(...measures)), 'Test')
const near = (a, b, e = 0.02) => assert.ok(Math.abs(a - b) < e, `${a} is not near ${b}`)

test('notes, chords, ties and fingers', () => {
  const s = play(
    start +
      note('C', 4, marks('<technical><fingering>1</fingering></technical>')) +
      note('E', 4, marks('<technical><fingering>3</fingering></technical>'), 1, '<chord/>') +
      note('G', 4, '<tie type="start"/>', 1),
    note('G', 4, '<tie type="stop"/>', 2),
  )
  assert.deepEqual(s.notes.map((n) => n.pitch), [60, 64, 67])
  assert.deepEqual([...s.fingers], [[0, 1], [1, 3]])
  near(s.notes[2].time, 1)
  assert.ok(s.notes[2].duration > 2.7)
})

test('a rest at the end of a bar and a bar of rests keep their time', () => {
  const rest = (beats) => `<note><rest/><duration>${beats}</duration><voice>1</voice></note>`
  const s = play(start + note('C', 4) + rest(3), rest(4), note('D', 4))
  assert.deepEqual(s.bars.map((bar) => Math.round(bar.start)), [0, 4, 8])
  near(s.notes[1].time, 8)
})

test('a tenuto in the lower staff gives the melody to the left hand', () => {
  const low = (extra) => `<staff>2</staff>` + extra
  const s = play(
    start +
      ['E', 'G', 'E', 'G'].map((step) => note(step, 5, '<staff>1</staff>')).join('') +
      '<backup><duration>4</duration></backup>' +
      note('C', 3, low(marks('<articulations><tenuto/></articulations>')), 4),
  )
  const sung = s.notes.find((n) => n.pitch === 48)
  assert.ok(s.notes.every((n) => n === sung || n.velocity < sung.velocity))
})

test('dynamics, hairpins, accents and staccato shape the sound', () => {
  const four = note('C', 4) + note('D', 4) + note('E', 4) + note('F', 4)
  const s = play(
    start + direction('<dynamics><p/></dynamics>') + direction('<wedge type="crescendo"/>') + four,
    direction('<wedge type="stop"/>') + direction('<dynamics><f/></dynamics>') + four,
    note('C', 5, marks('<articulations><staccato/></articulations>')) +
      note('C', 5, marks('<articulations><accent/></articulations>')),
  )
  const v = s.notes.map((n) => n.velocity)
  for (let i = 0; i < 4; i++) assert.ok(v[i + 1] > v[i])
  near(v[4], v[7])
  assert.ok(v[9] > v[8])
  assert.ok(s.notes[8].duration < 0.6 && s.notes[9].duration > 0.8)
})

test('rit. slows down and a tempo comes back', () => {
  const four = note('C', 4) + note('D', 4) + note('E', 4) + note('F', 4)
  const s = play(
    start + direction('<words>rit.</words>') + four,
    direction('<words>a tempo</words>') + four,
  )
  const gap = (i) => s.notes[i + 1].time - s.notes[i].time
  assert.ok(gap(3) > gap(0) && gap(3) > 1.2)
  near(gap(5), 1)
})

test('pedal marks and trills', () => {
  const s = play(
    start +
      direction('<pedal type="start"/>') +
      note('C', 4, marks('<ornaments><trill-mark/></ornaments>'), 2) +
      direction('<pedal type="stop"/>') +
      note('E', 4),
  )
  assert.equal(s.pedals.length, 1)
  const trill = s.notes.filter((n) => n.time < 1.99)
  assert.ok(trill.length > 15)
  assert.deepEqual(new Set(trill.map((n) => n.pitch)), new Set([60, 62]))
})

const plain = { forward: false, times: 0, endings: [], endingStops: false, segno: false }
const bar = (extra = {}) => ({ ...plain, coda: false, toCoda: false, fine: false, trio: false, ...extra })

test('repeats, endings and jumps', () => {
  assert.deepEqual(unroll([bar({ times: 2 }), bar({ forward: true }), bar({ times: 2 })]), [0, 0, 1, 2, 1, 2])
  const first = bar({ endings: [1], endingStops: true, times: 2 })
  const second = bar({ endings: [2], endingStops: true })
  assert.deepEqual(unroll([bar(), first, second, bar()]), [0, 1, 0, 2, 3])
  assert.deepEqual(unroll([bar({ times: 2, fine: true }), bar({ jump: 'start' })]), [0, 0, 1, 0])
  assert.deepEqual(
    unroll([bar(), bar({ segno: true }), bar({ toCoda: true }), bar({ jump: 'segno' }), bar({ coda: true })]),
    [0, 1, 2, 3, 1, 2, 4],
  )
  assert.deepEqual(unroll([bar({ times: 2 }), bar({ trio: true }), bar({ jump: 'start' })]), [0, 0, 1, 2, 0])
})

/** A zip archive with one compressed file. */
function zip(name, content) {
  const data = deflateRawSync(Buffer.from(content))
  const file = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(8, 8)
  local.writeUInt16LE(file.length, 26)
  const entry = Buffer.alloc(46)
  entry.writeUInt32LE(0x02014b50, 0)
  entry.writeUInt16LE(8, 10)
  entry.writeUInt32LE(data.length, 20)
  entry.writeUInt16LE(file.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(30 + file.length + data.length, 16)
  return Uint8Array.from(Buffer.concat([local, file, data, entry, file, end])).buffer
}

test('opens compressed scores and refuses damaged files', async () => {
  const archive = zip('score.xml', score(start + note('A', 4)))
  assert.ok(looksLikeXml(archive))
  assert.equal(performScore(readXml(await musicXmlText(archive)), 'x').notes[0].pitch, 69)
  assert.equal(looksLikeXml(new TextEncoder().encode('MThd').buffer), false)
  assert.throws(() => readXml('<a><b></a>'))
  await assert.rejects(musicXmlText(archive.slice(0, 60)))
  assert.throws(() => play(start), /no piano notes/)
})

test('the music composed by AI plays, and its melody is louder than the notes around it', async () => {
  const { readFile } = await import('node:fs/promises')
  const { imagined } = await import('../src/imagined.ts')
  const scores = []
  for (const piece of imagined) {
    const text = await readFile(new URL('../public/' + piece.path, import.meta.url), 'utf8')
    const score = performScore(readXml(text), piece.title)
    assert.deepEqual(score.warnings, [])
    assert.ok(Math.abs(score.duration - piece.seconds) < 2, piece.title + ' ' + score.duration)
    scores.push(score)
  }
  const louder = (score, bar, melody, others) => {
    const { start, end } = score.bars[bar - 1]
    const notes = score.notes.filter((n) => n.time >= start - 0.01 && n.time < end - 0.01)
    const sung = notes.find((n) => n.pitch === melody)
    // Only the next second, because the whole bar can grow louder.
    const rest = notes.filter((n) => others(n) && Math.abs(n.time - sung.time) < 1)
    assert.ok(rest.length > 2)
    assert.ok(rest.every((n) => n.velocity < sung.velocity), 'bar ' + bar)
  }
  const [sonata, etude] = scores
  // The right hand holds B 4 above fast broken chords in the left hand.
  louder(sonata, 17, 71, (n) => n.track === 2)
  // The right hand holds G sharp 4 while triplets move below it.
  louder(sonata, 103, 68, (n) => n.track === 1 && n.pitch < 68)
  louder(etude, 2, 75, (n) => n.track === 1 && n.pitch < 75)
})

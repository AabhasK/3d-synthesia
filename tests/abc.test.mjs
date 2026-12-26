import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findAbc, performAbc, reviewAbc } from '../src/score/abc'

const tune = `X:1
T:Evening Prelude
C:Claude
M:3/4
L:1/8
Q:1/4=96
K:C
V:1 clef=treble
!p! e2 g2 c'2 | b4 a2 | g2 e2 d2 | c6 |]
V:2 clef=bass
!p! C,2 G,2 E2 | F,2 C2 A2 | G,,2 G,2 B,2 | C,6 |]`

test('finds the tune in the answer of an assistant', () => {
  assert.equal(findAbc(tune), tune)
  assert.equal(
    findAbc('Here is your piece:\n\n```abc\n' + tune + '\n```\nEnjoy the last bar!'),
    tune,
  )
  // An assistant that forgets the code block.
  assert.equal(
    findAbc('Here is your piece.\n\n' + tune + '\n\nI hope you like it. A big hug!'),
    tune,
  )
  assert.equal(findAbc(tune.replaceAll('\n', '\r\n')), tune)
  assert.equal(findAbc('No music today, sorry | maybe tomorrow.'), undefined)
  assert.equal(findAbc('MThd'), undefined)
})

test('plays both hands with their names', () => {
  const piece = performAbc(tune)
  assert.equal(piece.title, 'Evening Prelude')
  assert.equal(piece.composer, 'Claude')
  assert.deepEqual(piece.warnings, [])
  assert.deepEqual([...new Set(piece.tones.map((t) => t.staff))].sort(), [0, 1])
})

test('changes the pedal with the harmony', () => {
  const { pedals } = performAbc(tune)
  // One pedal for each bar. A bar has three beats of 0.625 seconds.
  assert.deepEqual(
    pedals.map((p) => Math.round(p.time / 1.875)),
    [0, 1, 2, 3],
  )
  for (const [i, p] of pedals.entries()) {
    assert.ok(p.duration > 0.1)
    if (i) assert.ok(pedals[i - 1].time + pedals[i - 1].duration <= p.time)
  }
  // A broken chord goes down again to its own notes. The foot stays, so the bass still sounds.
  const broken = performAbc(
    'X:1\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:1 clef=treble\nc8|]\nV:2 clef=bass\nC,G,CEG,CEC|]',
  )
  assert.equal(broken.pedals.length, 1)
  assert.deepEqual(performAbc(tune.replace('T:', '%%pedal none\nT:')).pedals, [])
})

test('tells the writer what a hand cannot do', () => {
  assert.deepEqual(reviewAbc(tune).problems, [])
  assert.equal(Math.round(reviewAbc(tune).seconds * 10) / 10, 7.5)
  const wide = reviewAbc(tune.replace('C,6 |]', '[C,,G,E]6 |]'))
  assert.match(wide.problems.join(), /Left hand at 5\.6 s: C2 to E4 is wider than a tenth/)
  const short = reviewAbc(tune.replace('b4 a2', 'b4 a'))
  assert.match(short.problems.join(), /bar 2/)
  const lone = reviewAbc(tune.slice(0, tune.indexOf('V:2')))
  assert.match(lone.problems.join(), /one voice/i)
  assert.throws(() => reviewAbc('X:1\nK:C\n|'), /no notes/)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { express, soundingNotes } from '../src/expression/index.ts'
import { expressionTransform } from '../scripts/expression-transform.ts'

function note(id, pitch, time, velocity = 0.5) {
  return { id, pitch, time, velocity, duration: 0.17, release: time + 0.14,
    hand: pitch < 60 ? 'left' : 'right', finger: pitch < 50 || pitch > 70 ? 5 : 2,
    channel: 0, track: 1 }
}
const chords = Array.from({ length: 24 }, (_, i) =>
  [43, 55, 64, 76].map((p, j) => note(i * 4 + j, p, i * 0.21))).flat()

test('deterministic attacks, intact identities, bounded shifts and unchanged releases', () => {
  const original = structuredClone(chords)
  const pedals = [{ time: 0.42, duration: 1, channel: 0 }]
  const out = express(chords, pedals)
  assert.deepEqual(chords, original)
  assert.deepEqual(out, express(chords, pedals))
  assert.deepEqual(out.map(n => n.id).sort((a,b) => a-b), original.map(n => n.id))
  for (const [i, n] of out.entries()) {
    const old = original[n.id]
    assert.ok(n.time >= old.time && n.time - old.time <= 0.025)
    assert.ok(!i || out[i - 1].time <= n.time)
    assert.ok(!i || original[out[i - 1].id].time <= old.time)
    assert.ok(Math.abs(n.time + n.duration - old.time - old.duration) < 1e-9)
    assert.equal(n.release, old.release)
    assert.ok(n.time < n.release)
    if (n.time <= 5) assert.equal(n.toneVelocity, old.velocity)
  }
  assert.deepEqual(express([], []), [])
  assert.deepEqual(soundingNotes(chords, out.filter(n => n.id !== 9)).find(n => n.id === 9), chords[9])
})

test('flat exports gain a voiced melody, bass support and changing accents', () => {
  const out = express(chords, [])
  const voice = p => out.filter(n => n.pitch === p)
  const average = p => voice(p).reduce((s,n) => s+n.velocity,0) / voice(p).length
  assert.ok(average(76) > average(43) && average(43) > average(55))
  assert.ok(voice(76).every((n, i) => n.time < voice(55)[i].time))
  assert.ok(new Set(voice(76).map(n => n.velocity.toFixed(2))).size >= 6)
  for (const v of [0, 1])
    assert.ok(express(chords.map(n => ({...n, velocity:v})), []).every(n => n.velocity >= 0.05 && n.velocity <= 1))
})

test('fast trills, repeated single notes and staggered attacks retain their times', () => {
  const run = Array.from({length: 40}, (_, i) => note(i, i < 12 ? 60 : 60 + i % 2, i * 0.047))
  const out = express(run, [])
  assert.deepEqual(out.map(n => n.time), run.map(n => n.time))
  assert.notEqual(out[0].velocity, out[1].velocity)
})

test('shaped phrases keep velocity rank correlation above 0.9', () => {
  const input = chords.map((n,i) => ({ ...n, velocity: 0.28 + 0.004 * ((i * 37) % chords.length) }))
  const out = express(input, [])
  const ranks = a => new Map([...a].sort((x,y) => x.velocity-y.velocity).map((n,i) => [n.id, i]))
  const a = ranks(input), b = ranks(out)
  const d = input.reduce((s,n) => s + (a.get(n.id)-b.get(n.id)) ** 2, 0)
  assert.ok(1 - 6*d / (input.length * (input.length ** 2 - 1)) > 0.9)
})

test('transform only changes sequence and guards each upstream expression', () => {
  const path = '/audio/src/sequence.ts'
  const input = readFileSync('engine/packages' + path, 'utf8')
  const code = expressionTransform(input, path)
  assert.equal(expressionTransform(input, '/other.ts'), undefined)
  assert.equal(code.match(/tone\(note\) \* 127/g).length, 2)
  assert.throws(() => expressionTransform(input.replace('1.48','1.49'), path), /OpenPiano/)
})

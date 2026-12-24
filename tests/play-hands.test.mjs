import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chords, patterns } from '../src/play/music.ts'
import { glance } from '../src/stage/motion/mind.ts'
import { prepare } from '../src/stage/motion/action.ts'
import { Performer } from '../src/stage/motion/performer.ts'

// The player needs a browser clock, a worker and a sound. Here the test moves the clock.
let clock = 0
let tick
let plan
globalThis.window = { setInterval: (run) => ((tick = run), 1) }
globalThis.Worker = class {
  postMessage(notes) {
    plan = { worker: this, notes }
  }
  terminate() {}
}
const now = performance.now
performance.now = () => clock * 1000
// The test runner needs the real clock to finish.
after(() => {
  performance.now = now
})
const { Player } = await import('../src/play/player.ts')

function setup() {
  let shown = []
  const stage = { play: { show: (notes) => (shown = notes), follow() {} } }
  const sound = { context: { currentTime: 0 }, strike: () => ({ damp() {} }) }
  const player = new Player(stage, sound)
  const wait = (seconds) => {
    for (const end = clock + seconds; clock < end; ) {
      clock += 0.03
      tick()
      plan?.worker.onmessage({ data: new Map() })
    }
  }
  /** How far the right wrist is to the right of the left one, in millimetres. */
  const apart = () => {
    // Answer until the newest notes are planned.
    for (let i = 0; i < 3; i++) plan.worker.onmessage({ data: new Map() })
    const { events } = prepare(plan.notes.map((n) => ({ ...n })))
    const hands = new Performer(events, true, glance(events), true)
    hands.at(2.2)
    return hands.right.origin.x + hands.left.origin.x
  }
  return { player, wait, apart, shown: () => shown }
}

test('A key above a busy right hand does not go to the left hand', () => {
  const { player, wait, apart, shown } = setup()
  player.press('a', [67], 0.5)
  wait(0.2)
  player.press('b', [88], 0.5)
  assert.equal(shown().at(-1).hand, 'right')
  wait(0.1)
  assert.ok(apart() > 90, apart().toFixed())
  player.release('a')
  player.release('b')
  wait(3)
  assert.ok(apart() > 90, 'at rest ' + apart().toFixed())
})

test('A resting hand makes room for the other one', () => {
  for (const [first, second] of [[55, 58], [76, 36], [40, 57], [56, 60]]) {
    const { player, wait, apart } = setup()
    for (const pitch of [first, second]) {
      player.press('x', [pitch], 0.5)
      wait(0.3)
      player.release('x')
      wait(1.6)
    }
    assert.ok(apart() > 90, `${first} then ${second}: ${apart().toFixed()}`)
  }
})

test('Wild playing never leaves the hands crossed', () => {
  let seed = 7
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n
  for (const band of [false, true]) {
    const { player, wait, apart, shown } = setup()
    if (band) player.startChord(chords({ tonic: 0, mode: 0 }, 2)[random(10)])
    for (let i = 0; i < 40; i++) {
      player.press('k' + (i % 5), [30 + random(70)], 0.5)
      wait(0.12 + random(4) / 10)
      const d = apart()
      assert.ok(d > 40, `band ${band}, press ${i}: ${d.toFixed()} mm, ` +
        shown().slice(-6).map((n) => n.hand[0] + n.pitch).join(' '))
      // Up to five keys stay down, so many presses are out of reach of the hand they belong to.
      if (i % 5 === 4) for (let k = 0; k < 5; k++) player.release('k' + k)
    }
    player.silence()
    wait(3)
    assert.ok(apart() > 90, 'at rest ' + apart().toFixed())
  }
})

test('The right hand can play the lowest note over every pattern', () => {
  for (let tonic = 0; tonic < 12; tonic++)
    for (const chord of chords({ tonic, mode: 0 }, 2))
      for (let pattern = 0; pattern < patterns.length; pattern++) {
        const { player, wait, shown } = setup()
        player.settings.pattern = pattern
        player.startChord(chord)
        wait(0.1)
        player.press('a', [60 + tonic], 0.5)
        const note = shown().findLast((n) => n.by === 'a')
        assert.ok(note.fingered && note.hand === 'right', chord.name + ' ' + patterns[pattern].name)
      }
  const { player, wait, apart } = setup()
  player.settings.pattern = 4
  player.startChord(chords({ tonic: 0, mode: 0 }, 2)[4])
  for (let i = 0; i < 12; i++) {
    player.press('a', [60 + (i % 3)], 0.5)
    wait(0.25)
    assert.ok(apart() > 60, apart().toFixed())
    player.release('a')
  }
})

test('Every key that is down keeps a finger of its own', () => {
  let seed = 3
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n
  for (let round = 0; round < 12; round++) {
    const { player, wait, shown } = setup()
    for (let i = 0; i < 25; i++) {
      player.press('k' + (i % 6), [50 + random(40)], 0.5)
      if (random(3)) wait(0.1 + random(4) / 10)
      if (random(2)) player.release('k' + random(6))
      // A finger that hands over its key takes a moment.
      wait(0.03)
      for (let k = 0; k < 3; k++) plan.worker.onmessage({ data: new Map() })
      for (const hand of ['left', 'right']) {
        const down = shown().filter((n) =>
          n.hand === hand && n.fingered && Math.min(n.release, n.leaves) === Infinity)
        assert.equal(new Set(down.map((n) => n.finger)).size, down.length)
        for (const n of down) {
          const planned = plan.notes.find((p) => p.id === n.id)
          assert.ok(planned?.release > 6, `${hand} ${n.pitch}/${n.finger} was cut`)
        }
      }
    }
  }
})

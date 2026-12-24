import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accompany, chords, closeLoop, gentleRow, modes, patterns, rightHand, scaleRow, step, voice }
  from '../src/play/music.ts'
import { chooseFingers } from '../src/play/fingers.ts'
import { glance } from '../src/stage/motion/mind.ts'
import { prepare, surface } from '../src/stage/motion/action.ts'
import { Performer } from '../src/stage/motion/performer.ts'

test('Chords have the names and notes of their key', () => {
  const names = (tonic, mode, colour) => chords({ tonic, mode }, colour).map((c) => c.name)
  assert.deepEqual(names(0, 0, 0), ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim', 'Fm', 'E', 'B♭'])
  assert.deepEqual(names(9, 1, 1).slice(0, 7), ['Am7', 'Bm7♭5', 'Cmaj7', 'Dm7', 'Em7', 'Fmaj7', 'G7'])
  assert.deepEqual(names(2, 0, 2).slice(0, 3), ['Dadd9', 'Emadd9', 'F♯m7'])
})

test('The left hand can take every step, and all notes are on the piano', () => {
  for (let tonic = 0; tonic < 12; tonic++)
    for (let mode = 0; mode < modes.length; mode++) {
      const key = { tonic, mode }
      const own = new Set(scaleRow().map((i) => step(key, i) % 12))
      for (const i of gentleRow(key)) assert.ok(own.has(step(key, i) % 12))
      for (const i of [...scaleRow(), ...gentleRow(key)])
        for (let shape = 0; shape < 4; shape++) {
          const pitches = rightHand(key, i, shape)
          assert.ok(pitches.every((p) => p >= 60 && p <= 108))
          assert.ok(chooseFingers('right', pitches, []), pitches.join())
        }
      for (let colour = 0; colour < 4; colour++)
        for (const chord of chords(key, colour))
          for (const { steps } of patterns)
            for (const [, voices] of steps) {
              const pitches = voice(chord, voices)
              assert.ok(pitches[0] >= 33 && pitches.at(-1) < 65)
              assert.ok(chooseFingers('left', pitches, []), chord.name + ' ' + pitches.join())
            }
    }
})

test('A pattern gives each step once, however the time is cut', () => {
  const chord = chords({ tonic: 0, mode: 0 }, 0)[0]
  for (const pattern of patterns) {
    const whole = accompany(chord, pattern, 0, 12)
    const parts = []
    for (let i = 0; i < 40; i++) parts.push(...accompany(chord, pattern, i * 0.3, (i + 1) * 0.3))
    assert.deepEqual(parts.map((s) => s.at), whole.map((s) => s.at), pattern.name)
  }
  assert.deepEqual(
    closeLoop([{ chord: 0, beats: 4.1 }, { chord: 3, beats: 2.9 }], 4).map((s) => s.beats),
    [4.1, 4],
  )
})

test('A scale uses the thumb to pass, and fingers do not cross', () => {
  let last
  const fingers = [60, 62, 64, 65, 67, 69, 71, 72].map((pitch) => {
    const grip = chooseFingers('right', [pitch], [], last)
    last = grip.place
    return grip.fingers[0]
  })
  fingers.slice(1).forEach((f, i) => assert.ok(f > fingers[i] || f === 1, fingers.join()))
  assert.deepEqual(chooseFingers('right', [60, 64, 67], []).fingers, [1, 3, 5])
  assert.deepEqual(chooseFingers('left', [48, 52, 55], []).fingers, [5, 3, 1])
  const above = chooseFingers('right', [67], [{ pitch: 60, finger: 1 }])
  assert.ok(above.fingers[0] > 1)
})

test('The finger is on the key that the player pressed', () => {
  const radius = [9.22, 7.28, 7.63, 7.42, 6.35]
  const note = (id, pitch, time, release, hand, finger) =>
    ({ id, pitch, time, release, duration: release - time, velocity: 0.5, track: 0, channel: 0, hand, finger })
  for (const pitch of [60, 66, 74, 84]) {
    const { fingers } = chooseFingers('right', [pitch], [])
    // The plan as the page makes it: a key pressed now, at 2 s, and held.
    const { events } = prepare([
      note(0, 48, 0.6, 0.8, 'left', 3),
      note(1, 67, 0.6, 0.8, 'right', 3),
      note(2, pitch, 2, 7.3, 'right', fingers[0]),
    ])
    const hands = new Performer(events, true, glance(events), true)
    for (const t of [2.1, 3, 5]) {
      hands.at(t)
      const n = hands.parts[1].all.at(-1)
      const pad = hands.right.pads[n.finger - 1]
      const y = surface(n.dark, n.touchZ, 1) + radius[n.finger - 1]
      const miss = Math.hypot(pad.x - n.x, pad.y - y, pad.z - n.touchZ)
      assert.ok(miss < 5, `${pitch} at ${t}: ${miss.toFixed(1)} mm`)
      // The free hand stays over the keys.
      assert.ok(hands.left.origin.z < 200, 'left hand at ' + hands.left.origin.z)
    }
  }
})

test('Octaves use the thumb, on black keys too, and the hand never opens too far', () => {
  for (const hand of ['left', 'right']) {
    let last
    for (let pitch = 40; pitch < 90; pitch++) {
      const grip = chooseFingers(hand, [pitch, pitch + 12], [], last)
      last = grip.place
      assert.ok(grip.fingers.includes(1), `${hand} ${pitch}: ${grip.fingers}`)
      // With the index finger down, the hand changes to the thumb to reach the octave.
      const key = hand === 'right' ? pitch + 12 : pitch - 12
      const { held, fingers } = chooseFingers(hand, [key], [{ pitch, finger: 2 }])
      assert.deepEqual([...held, ...fingers], [1, 5])
    }
  }
})

test('Fingers never cross, whatever the hand holds', () => {
  for (const hand of ['left', 'right'])
    for (let a = 50; a < 62; a++)
      for (let b = a + 1; b < a + 13; b++)
        for (let finger = 1; finger < 6; finger++) {
          const grip = chooseFingers(hand, [b], [{ pitch: a, finger }])
          const [low, high] = [grip.held[0], grip.fingers[0]]
          assert.ok(hand === 'right' ? low < high : low > high, `${hand} ${a}/${low} ${b}/${high}`)
        }
})

test('A key stays under its finger when more keys follow', () => {
  const note = (id, pitch, finger, time, hand = 'right', release = 7.3) =>
    ({ id, pitch, finger, time, release, duration: release - time, velocity: 0.5, track: 0, channel: 0, hand })
  for (const grip of [[[60, 1], [72, 5]], [[63, 1], [75, 5]], [[60, 1], [74, 5]], [[64, 1], [78, 5]],
    [[60, 1], [64, 2], [67, 3], [72, 5]]]) {
    const { events } = prepare([note(9, 45, 3, 0.6, 'left', 0.8),
      ...grip.map(([pitch, finger], i) => note(i, pitch, finger, 1.8 + i * 0.06))])
    const hands = new Performer(events, true, glance(events), true)
    hands.at(3)
    for (const n of hands.parts[1].all) {
      const miss = Math.abs(hands.right.pads[n.finger - 1].x - n.x)
      assert.ok(miss < 5, `${grip.join(' ')}, finger ${n.finger}: ${miss.toFixed()} mm`)
    }
  }
})

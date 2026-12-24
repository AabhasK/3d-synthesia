import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { sampleTransform } from '../scripts/sample-transform.ts'

function transform(name) {
  const path = '/audio/src/' + name + '.ts'
  const input = readFileSync('engine/packages' + path, 'utf8')
  return sampleTransform(input, path)
}

test('sample transform rejects incompatible engine versions', () => {
  for (const name of ['piano', 'bank'])
    assert.throws(() => sampleTransform('', '/audio/src/' + name + '.ts'), /OpenPiano/)
  assert.equal(sampleTransform('', '/stage/piano.ts'), undefined)
})

test('concurrent workers share one decoder probe, including FLAC fallback', async t => {
  const script = stripTypeScriptTypes(transform('bank'), { mode: 'transform' })
  for (const supported of [true, false]) {
    const urls = []
    let probes = 0
    class Decoder {
      async decodeAudioData(data) {
        if (data.byteLength) {
          probes++
          if (!supported) throw new Error('Unsupported codec')
          return { length: 960, numberOfChannels: 2 }
        }
        return { length: 10, numberOfChannels: 2 }
      }
    }
    const { Bank } = await import('data:text/javascript;base64,' +
      Buffer.from(script).toString('base64') + '#' + supported)
    t.mock.method(globalThis, 'fetch', async url => {
      urls.push(url)
      return new Response(new ArrayBuffer(0))
    })
    const previous = globalThis.OfflineAudioContext
    try {
      globalThis.OfflineAudioContext = Decoder
      const bank = new Bank(['a', 'b', 'c'].map((sample, time) => ({ sample, time })))
      await bank.prepareRange(0, 1)
      assert.equal(urls.length, 2)
      await bank.prepare()
      assert.equal(probes, 1)
      assert.deepEqual(urls, ['a', 'b', 'c'].map(k =>
        '/music/grand/' + k + (supported ? '.opus' : '.flac')))
    } finally {
      if (previous === undefined) delete globalThis.OfflineAudioContext
      else globalThis.OfflineAudioContext = previous
      t.mock.restoreAll()
    }
  }
})

test('live scheduling recovers late notes independently and drops expired notes', () => {
  const code = transform('piano')
  assert.match(code, /prepareRange\(this.position, 5 \* this.rate/)
  const body = code.slice(code.indexOf('const waiting ='), code.indexOf('this.playback = { context'))
  const play = new Function('events', 'bank', 'instrument', 'context',
    'let cursor=0, start=0, speed=1, zero=0, duration=30;\n' +
    stripTypeScriptTypes(body) + '\nreturn advance')
  const ready = new Set(['b'])
  const scheduled = []
  const context = { currentTime: 0 }
  const advance = play.call({ time: 0 }, ['a', 'b', 'c'].map(sample => ({
    sample, time: 1, release: sample === 'c' ? 1 : 3, decay: 0.1,
  })), { has: key => ready.has(key) }, {
    schedule: (sound, zero, speed, earliest) => scheduled.push([sound.sample, earliest]),
  }, context)
  advance.call({ time: 0 })
  ready.add('a')
  ready.add('c')
  context.currentTime = 1.5
  advance()
  advance()
  assert.deepEqual(scheduled, [['b', 0], ['a', 1.5]])
})

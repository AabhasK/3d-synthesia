// A 20 ms excerpt of 60-1. Probe the actual Web Audio decoder, including
// pre-skip, without serializing the first network requests behind one file.
const probe = 'T2dnUwACAAAAAAAAAABjCJznAAAAAOs22j4BE09wdXNIZWFkAQI4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAGMInOcBAAAAfgQ9hwE9T3B1c1RhZ3MMAAAATGF2ZjYxLjcuMTAwAQAAAB0AAABlbmNvZGVyPUxhdmM2MS4xOS4xMDAgbGlib3B1c09nZ1MABPgEAAAAAAAAYwic5wIAAABiV55eAoeO/MqbT17hUDbzlU679vYIGL5kBTu4/H6JxfAPJW99TQVHFrrPhxiw+gRiLoc6B+wKRmTXqSyvp4ZmQm6p3u1c3yQFgsZ8RJk0236sJlbO+lE6nAKGxslxkQVASJ/myNcjW9WJtYCcQDuXIJTgdBZvR8YuAWC61hSIFLhsDBVdIpttzSLIzka3/H9P8BR2B9N6tfGoAZzWBYcSWAtHiCwAdq26sZDzusy/828M/NLG0tEyxIyD8KCGjJJ1H/+R3KeoS4lTkBu+zp7X+d91wZkx+0mYQtNdJYzO/GqjeB5IDcQJOBux++7s640O20avBh4upeDp46cj/02eQ2uUfxaYyQS3acJMyw91ZzRwGK5iUNO5cmpU+w=='

const codec = `
let format: Promise<string> | undefined
async function detectFormat(decoder: OfflineAudioContext) {
  try {
    const bytes = Uint8Array.from(atob('${probe}'), c => c.charCodeAt(0))
    const result = await decoder.decodeAudioData(bytes.buffer)
    if (result.length === 960 && result.numberOfChannels === 2) return '.opus'
  } catch {
    // Older WebKit can play some Opus containers but cannot decode Ogg Opus.
  }
  return '.flac'
}
`

export function sampleTransform(code: string, id: string) {
  const replace = (before: string, after: string) => {
    if (code.split(before).length !== 2)
      throw new Error('OpenPiano sample loading changed. Review ' + before)
    code = code.replace(before, () => after)
  }
  if (id.endsWith('/audio/src/bank.ts')) {
    replace('let sharedCacheBytes = 0', codec + '\nlet sharedCacheBytes = 0')
    replace('const decoder = getDecoder()', `const decoder = getDecoder()
    const extension = await (format ??= detectFormat(decoder))`)
    replace("job.key + '.flac'", 'job.key + extension')
    // Key and pedal noise is one long file. The music starts without it and it joins when ready.
    replace("if (this.names.has('mechanics')) result.add('mechanics')", "result.delete('mechanics')")
  } else if (id.endsWith('/audio/src/piano.ts')) {
    for (const method of ['prepareRange(this.position, 14', 'prepareRange(position, 14', 'hasRange(position, 10']) {
      replace(method + ' * this.rate', method.split(',')[0] + ', 5 * this.rate')
    }
    // prepare() queues unique samples in first-use order. Keep its full-score
    // behaviour for background streaming and offline export.
    replace('const advance = () => {', `const waiting = new Set<Sound>()
    const advance = () => {`)
    replace('const horizon = (now + 2 - zero) * speed', `const horizon = (now + 2 - zero) * speed
      const earliest = Math.max(now, start)
      for (const sound of waiting) {
        if (zero + sound.release / speed + sound.decay <= earliest) {
          waiting.delete(sound)
        } else if (bank.has(sound.sample)) {
          waiting.delete(sound)
          instrument.schedule(sound, zero, speed, earliest)
        }
      }`)
    replace('instrument.schedule(events[cursor++], zero, speed, Math.max(now, start))',
      `const sound = events[cursor++]
        if (bank.has(sound.sample)) instrument.schedule(sound, zero, speed, earliest)
        else waiting.add(sound)`)
  } else return
  return code
}

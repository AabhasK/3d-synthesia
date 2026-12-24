// Run from the repository root with ffmpeg (libopus) on PATH.
import { execFile } from 'node:child_process'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

const encode = promisify(execFile)
const [bitrate, sourceDir, outputDir, ...extra] = process.argv.slice(2)
if (!['64', '80', '96'].includes(bitrate) || extra.length) {
  console.error('Usage: node scripts/samples.mjs <64|80|96> [sourceDir] [outputDir]')
  process.exit(1)
}
const source = resolve(sourceDir ?? 'engine/public/music/grand')
const target = resolve(outputDir ?? 'public/music/grand')
const files = (await readdir(source)).filter(name => name.endsWith('.flac')).sort()
if (!files.length) throw new Error('Missing piano samples. Check the engine submodule.')
await mkdir(target, { recursive: true })
let bytes = 0
const queue = files.values()

async function worker() {
  for (const file of queue) {
    const output = resolve(target, file.replace(/\.flac$/, '.opus'))
    const temporary = output + '.' + process.pid + '.tmp'
    try {
      await encode(process.env.FFMPEG || 'ffmpeg', [
        '-nostdin', '-loglevel', 'error', '-i', resolve(source, file),
        '-map', '0:a:0', '-ar', '48000', '-ac', '2', '-c:a', 'libopus',
        '-b:a', bitrate + 'k', '-f', 'opus', temporary,
      ])
      const { size } = await stat(temporary)
      await rename(temporary, output)
      bytes += size
    } finally {
      await rm(temporary, { force: true })
    }
  }
}

await Promise.all(Array.from({ length: 4 }, worker))
console.log(files.length, 'Opus files at', bitrate, 'kbps,', bytes, 'bytes in', process.uptime().toFixed(1), 'seconds')

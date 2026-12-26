import { sampleTransform } from './scripts/sample-transform.ts'
import { expressionTransform } from './scripts/expression-transform.ts'
import { localConnector } from './server/local.ts'
import { defineConfig } from 'vite'
import { cpSync, existsSync, statSync } from 'node:fs'
import { resolve, sep } from 'node:path'
const engine = resolve(import.meta.dirname, 'engine')
const appPublic = resolve(import.meta.dirname, 'public')
export default defineConfig({
  root: import.meta.dirname,
  publicDir: resolve(engine, 'public'),
  server: { fs: { allow: [import.meta.dirname] } },
  // Only Vercel serves the script that counts page views.
  define: { 'import.meta.env.VITE_ANALYTICS': JSON.stringify(process.env.VERCEL ?? '') },
  optimizeDeps: { entries: ['index.html'] },
  build: { copyPublicDir: false, license: { fileName: 'third-party.md' } },
  plugins: [
    localConnector(),
    { name: 'piano-expression', enforce: 'pre', transform: expressionTransform },
    { name: 'progressive-samples', enforce: 'pre', transform: sampleTransform },
    {
      name: 'piano-assets',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          const url = req.url ?? ''
          let path: string
          try {
            path = decodeURIComponent(url.split('?')[0])
          } catch {
            return next()
          }
          const file = resolve(appPublic, '.' + path)
          if (
            path.startsWith('/') &&
            !path.includes('\0') &&
            file.startsWith(appPublic + sep) &&
            statSync(file, { throwIfNoEntry: false })?.isFile()
          )
            req.url = '/public' + url
          next()
        })
      },
      writeBundle(options) {
        const out = options.dir ?? resolve(import.meta.dirname, 'dist')
        for (const asset of ['music', 'stage/hand.dat', 'licenses']) {
          cpSync(resolve(engine, 'public', asset), resolve(out, asset), { recursive: true })
        }
        if (existsSync(appPublic)) cpSync(appPublic, out, { recursive: true })
        for (const name of ['LICENSE', 'CREDITS.md']) cpSync(resolve(import.meta.dirname, name), resolve(out, name))
        for (const name of ['LICENSE', 'NOTICE'])
          cpSync(resolve(engine, name), resolve(out, 'licenses', 'openpiano-' + name + '.txt'))
      },
    },
    {
      name: 'hall-acoustics',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/audio/src/instrument.ts')) return
        for (const [before, after] of [
          ['treble.gain.value = -0.4', 'treble.gain.value = -3'],
          ['sampleRate * 1.45', 'sampleRate * 2.6'],
          ['0.55 - 0.26 * t', '0.55 - 0.16 * t'],
          ['Math.exp(-5.7 * t)', 'Math.exp(-3 * t)'],
          ['wet.gain.value = 0.22', 'wet.gain.value = 0.32'],
        ]) {
          if (!code.includes(before))
            this.error('OpenPiano audio changed. Review hall setting ' + before)
          code = code.replace(before, after)
        }
        return code
      },
    },
  ],
})

import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import app from '../../../vite.config'

const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({
  root,
  optimizeDeps: { entries: ['src/stage/dev/index.html'] },
  // The first plugin of the app serves its own public folder next to that of the engine.
  plugins: [app.plugins?.[0]],
  publicDir: resolve(root, 'engine/public'),
  cacheDir: resolve(root, 'node_modules/.stage-harness'),
  server: { host: '127.0.0.1', port: 5197, strictPort: true, fs: { allow: [root] } },
})

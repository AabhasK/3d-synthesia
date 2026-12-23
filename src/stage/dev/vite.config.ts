import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const root = resolve(import.meta.dirname, '../../..')
export default defineConfig({
  root,
  publicDir: resolve(root, 'engine/public'),
  cacheDir: resolve(root, 'node_modules/.stage-harness'),
  server: { host: '127.0.0.1', port: 5197, strictPort: true, fs: { allow: [root] } },
})

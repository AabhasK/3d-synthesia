// Optional same-origin endpoint. Mount behind a trusted proxy that sets the country header.
// Keep the database outside the web root. No raw requests or network addresses are logged.
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const dimensions = {
  clothes: ['sweater', 'long-sweater', 'blue-shirt', 'white-shirt'],
  lighting: ['concert', 'studio', 'morning', 'golden', 'candle', 'spotlight', 'midnight'],
  palette: ['dusk', 'moonlight', 'pearl', 'aurora', 'ember'],
  camera: ['overhead', 'close', 'pianist', 'side', 'keyside', 'cuts'],
}
const bounded = (x, max) => (Number.isFinite(x) ? Math.max(0, Math.min(x, max)) : 0)

export function createCounter(file) {
  const db = new DatabaseSync(file)
  db.exec(
    'CREATE TABLE IF NOT EXISTS totals(hour TEXT, metric TEXT, label TEXT, count INTEGER, value REAL, PRIMARY KEY(hour,metric,label))',
  )
  const add = db.prepare(
    'INSERT INTO totals VALUES(?,?,?,1,?) ON CONFLICT(hour,metric,label) DO UPDATE SET count=count+1,value=value+excluded.value',
  )
  return createServer(async (req, res) => {
    const end = (status) => {
      res.writeHead(status)
      res.end()
    }
    if (req.method !== 'POST' || req.url !== '/api/visit') return end(404)
    if (req.headers.dnt === '1' || req.headers['sec-gpc'] === '1') return end(204)
    if (
      req.headers['content-type'] !== 'application/json' ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      return end(400)
    try {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 1024) return end(413)
      }
      const e = JSON.parse(body)
      const hour = new Date().toISOString().slice(0, 13)
      const record = (metric, label, value = 0) => add.run(hour, metric, label, value)
      if (e.type === 'visit') {
        const country = req.headers['x-country']
        record(
          'country',
          typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : 'unknown',
        )
        record(
          'load_ms',
          e.device === 'touch' ? 'touch' : 'desktop',
          bounded(e.milliseconds, 600000),
        )
        record('return', e.previous === -1 ? 'first' : String(Math.floor(bounded(e.previous, 365))))
        record(
          'referrer',
          typeof e.referrer === 'string' && /^[a-z0-9.-]{1,253}$/.test(e.referrer)
            ? e.referrer
            : 'direct',
        )
      } else if (e.type === 'time') record('visit_seconds', 'all', bounded(e.seconds, 86400))
      else if (e.type === 'look') {
        for (const [key, values] of Object.entries(dimensions))
          if (values.includes(e[key])) record(key, e[key])
      } else if (typeof e.piece === 'string' && /^(local|[0-9]{3})$/.test(e.piece)) {
        if (e.type === 'open') record('opens', e.piece)
        if (e.type === 'heard') {
          record('listening_seconds', e.piece, bounded(e.seconds, 86400))
          if (e.piece !== 'local') record('fraction', e.piece, bounded(e.fraction, 1))
        }
      }
      end(204)
    } catch {
      end(400)
    }
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createCounter(process.env.PIANO_DB || 'piano.sqlite').listen(8787, '127.0.0.1')
}

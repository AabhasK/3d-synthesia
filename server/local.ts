import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { connector, piece } from './connector.js'
import { memoryShelf } from './shelf.js'

/** The two functions in `api/`, for `pnpm dev` and `pnpm preview`. Pieces live until the server stops. */
export function localConnector(): Plugin {
  const shelf = memoryShelf()
  const answer = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: (error?: unknown) => void,
  ) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
    const handle = { '/mcp': connector, '/api/piece': piece }[url.pathname]
    if (!handle) return next()
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const headers = Object.entries(req.headers).filter(
        (h): h is [string, string] => typeof h[1] === 'string',
      )
      const body = chunks.length ? Buffer.concat(chunks) : undefined
      const response = await handle(new Request(url, { method: req.method, headers, body }), shelf)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      next(error)
    }
  }
  const use = (server: { middlewares: { use(handler: typeof answer): void } }) => {
    server.middlewares.use(answer)
  }
  return { name: 'local-connector', configureServer: use, configurePreviewServer: use }
}

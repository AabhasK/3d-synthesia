import { createHash } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { notation } from '../src/compose/guide.js'
import { findAbc, LONGEST, reviewAbc } from '../src/score/abc.js'
import type { Shelf } from './shelf.js'

const tool = {
  name: 'play_on_piano',
  title: 'Play on the 3D piano',
  description: `Plays a new piano composition on a web page, where two animated 3D hands perform it, and returns the link to that page. For requests to compose piano music or to hear a composed piece on the piano.

The result has the link, the title, the length in seconds and a list of problems, for example a bar that does not fill the meter or a chord that one hand cannot reach. A corrected piece can be sent again and gets its own link.

Each piece is saved, and anyone who has its link can open it.`,
  inputSchema: {
    type: 'object' as const,
    properties: {
      abc: {
        type: 'string',
        description: `The whole piece as text, from X:1 to the last bar. ${notation}

Pieces of 24 to 48 bars suit the page best, with a theme that a listener can hum, a contrasting middle, one high point, a true ending and a left hand that moves.`,
      },
    },
    required: ['abc'],
  },
  annotations: {
    title: 'Play on the 3D piano',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
}

const fail = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })

async function play(input: unknown, origin: string, shelf: Shelf) {
  if (typeof input !== 'string') return fail('Give the piece as text in `abc`.')
  if (input.length > LONGEST)
    return fail(`The text is longer than ${LONGEST} characters. Write a shorter piece.`)
  const abc = findAbc(input)
  if (!abc) return fail('This is not ABC notation. Start with X:1 and give a K: field and bars.')
  let review
  try {
    review = reviewAbc(abc)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The ABC text could not be read.')
  }
  const id = createHash('sha256').update(abc).digest('base64url').slice(0, 10)
  try {
    await shelf.put(id, abc)
  } catch (error) {
    console.error('A piece was not saved.', error)
    return fail(
      `The piece was not saved, so there is no link. The page can still play the ABC text: paste it at ${origin} under "Compose with your AI".`,
    )
  }
  const result = {
    link: `${origin}/#piece=${id}`,
    title: review.title,
    seconds: Math.round(review.seconds),
    problems: review.problems,
  }
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
  }
}

/** Answer an assistant over MCP. Each request stands alone, so any server can take the next one. */
export async function connector(request: Request, shelf: Shelf): Promise<Response> {
  if (request.method !== 'POST')
    return new Response('This address is for an assistant. Add it as a custom connector.', {
      status: 405,
      headers: { Allow: 'POST' },
    })
  const server = new Server(
    { name: 'aabhask-3d-synthesia', title: '3d-synthesia by AabhasK', version: '1.0.1' },
    { capabilities: { tools: {} } },
  )
  const { origin } = new URL(request.url)
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [tool] }))
  server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
    params.name === tool.name
      ? play(params.arguments?.abc, origin, shelf)
      : fail(`There is no tool "${params.name}".`),
  )
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}

/** The text of a piece, for the page that its link opens. */
export async function piece(request: Request, shelf: Shelf): Promise<Response> {
  const id = new URL(request.url).searchParams.get('id') ?? ''
  const headers = {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  }
  const missing = () => new Response('There is no such piece.', { status: 404, headers })
  if (!/^[\w-]{10}$/.test(id)) return missing()
  try {
    const text = await shelf.get(id)
    if (text === undefined) return missing()
    return new Response(text, {
      headers: { ...headers, 'Cache-Control': 'public, max-age=31536000, immutable' },
    })
  } catch (error) {
    console.error('A piece was not read.', error)
    return new Response('The piece cannot be read now.', { status: 503, headers })
  }
}

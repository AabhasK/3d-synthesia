import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { connector, piece } from '../server/connector'
import { memoryShelf } from '../server/shelf'

const abc = `X:1
T:Small Rain
C:Claude
M:4/4
L:1/8
Q:1/4=80
K:Am
V:1 clef=treble
!p! e4 c4 | B4 A4 |]
V:2 clef=bass
!p! A,,2 E,2 A,2 C2 | E,,2 E,2 A,,4 |]`

/** A real client, whose requests go to the connector without a network. */
async function connect(shelf) {
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://piano.test/mcp'), {
      fetch: (url, init) => connector(new Request(url, init), shelf),
    }),
  )
  return client
}

test('an assistant composes a piece and gets a link that opens it', async () => {
  const shelf = memoryShelf()
  const client = await connect(shelf)
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    ['play_on_piano'],
  )
  assert.match(tools[0].inputSchema.properties.abc.description, /V:2 clef=bass/)
  // The text describes the tool. It gives the assistant no orders.
  assert.doesNotMatch(JSON.stringify(tools), /\byou\b|memory|the person|call the tool/i)

  const call = { name: 'play_on_piano', arguments: { abc } }
  const { structuredContent: result, isError } = await client.callTool(call)
  assert.ok(!isError)
  assert.equal(result.title, 'Small Rain')
  assert.deepEqual(result.problems, [])
  const id = /^https:\/\/piano\.test\/#piece=([\w-]{10})$/.exec(result.link)?.[1]
  assert.ok(id, result.link)
  // The same music has the same link.
  assert.equal((await client.callTool(call)).structuredContent.link, result.link)

  const answer = await piece(new Request('https://piano.test/api/piece?id=' + id), shelf)
  assert.equal(answer.status, 200)
  assert.equal(await answer.text(), abc)
  assert.match(answer.headers.get('content-type'), /^text\/plain/)
  await client.close()
})

test('faults come back to the assistant', async () => {
  const client = await connect(memoryShelf())
  const play = (text) => client.callTool({ name: 'play_on_piano', arguments: { abc: text } })
  const short = await play(abc.replace('B4 A4', 'B4 A3'))
  assert.match(short.structuredContent.problems.join(), /shorter/)
  assert.ok(short.structuredContent.link)
  for (const bad of ['Dear diary', undefined, 'X:1\nK:C\n' + 'c|'.repeat(40000)]) {
    const result = await play(bad)
    assert.equal(result.isError, true)
    assert.ok(result.content[0].text.length > 20)
  }
  await client.close()
})

test('a shelf that fails does not lose the piece', async () => {
  const broken = {
    put: () => Promise.reject(Error('secret detail')),
    get: () => Promise.reject(Error()),
  }
  const client = await connect(broken)
  const result = await client.callTool({ name: 'play_on_piano', arguments: { abc } })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /paste/)
  assert.doesNotMatch(result.content[0].text, /secret/)
  assert.equal(
    (await piece(new Request('https://piano.test/api/piece?id=abcdefghij'), broken)).status,
    503,
  )
  await client.close()
})

test('other requests are refused', async () => {
  const shelf = memoryShelf()
  assert.equal((await connector(new Request('https://piano.test/mcp'), shelf)).status, 405)
  for (const id of ['', '../secret', 'abcdefghij'])
    assert.equal(
      (await piece(new Request('https://piano.test/api/piece?id=' + encodeURIComponent(id)), shelf))
        .status,
      404,
    )
})

/** An element of an XML document. Text next to child elements is not kept apart. */
export interface Element {
  name: string
  attributes: Record<string, string>
  children: Element[]
  text: string
}

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decode(text: string) {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return entities[name] ?? whole
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

/**
 * Read an XML document. Workers have no `DOMParser`. This reader knows the parts of XML that
 * MusicXML uses. It does not expand entities from a document type, thus a file cannot grow.
 */
export function readXml(source: string): Element {
  const root: Element = { name: '', attributes: {}, children: [], text: '' }
  const open = [root]
  const token =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE(?:[^>[]|\[[\s\S]*?\])*>|<(\/?)([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g
  for (const [, data, closing, name, rest, text] of source.matchAll(token)) {
    const parent = open[open.length - 1]
    if (text !== undefined) parent.text += decode(text)
    else if (data !== undefined) parent.text += data
    else if (closing) {
      if (parent.name !== name) throw new Error('The XML is not well formed.')
      open.pop()
    } else if (name) {
      const element: Element = { name, attributes: {}, children: [], text: '' }
      for (const [, key, a, b] of rest.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        element.attributes[key] = decode(a ?? b)
      parent.children.push(element)
      if (!rest.endsWith('/')) open.push(element)
    }
  }
  if (open.length !== 1 || !root.children.length) throw new Error('The XML is not complete.')
  return root.children[0]
}

/** The largest score that the reader accepts, in bytes. */
const LIMIT = 64 * 1024 * 1024

async function inflate(data: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > LIMIT) {
      await reader.cancel()
      throw new Error('The score is too large.')
    }
    chunks.push(value as Uint8Array<ArrayBuffer>)
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

/** The files in a zip archive, each with a function that reads it. */
function unzip(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw new Error('The archive is not complete.')
  const files = new Map<string, () => Promise<Uint8Array>>()
  let at = view.getUint32(end + 16, true)
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('The archive is damaged.')
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    files.set(name, async () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const data = bytes.subarray(start, start + size)
      if (method === 0) return data
      if (method === 8) return inflate(data)
      throw new Error('The archive uses an unknown compression.')
    })
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return files
}

function text(bytes: Uint8Array) {
  const wide = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-16le'
  const marked = (bytes[0] === 0xff && bytes[1] === 0xfe) || wide === 'utf-16be'
  return new TextDecoder(marked ? wide : 'utf-8').decode(bytes)
}

/** True for a zip archive or an XML text. A MIDI file starts with `MThd` or `RIFF`. */
export function looksLikeXml(buffer: ArrayBuffer) {
  const [a, b, c, d] = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))
  const zip = a === 0x50 && b === 0x4b
  const marked = (a === 0xef && b === 0xbb) || (a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff)
  return zip || marked || [a, b, c, d].find((byte) => byte > 0x20) === 0x3c
}

/** The text of a `.musicxml`, `.xml` or `.mxl` file. */
export async function musicXmlText(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer)
  if (bytes.length > LIMIT) throw new Error('The score is too large.')
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return text(bytes)
  const files = unzip(bytes)
  const container = await files.get('META-INF/container.xml')?.()
  const named = container && /<rootfile\b[^>]*full-path\s*=\s*["']([^"']+)/.exec(text(container))
  const other = [...files.keys()].find((n) => /\.(music)?xml$/i.test(n) && !n.startsWith('META-INF'))
  const file = files.get(named?.[1] ?? '') ?? files.get(other ?? '')
  if (!file) throw new Error('The archive has no score.')
  return text(await file())
}

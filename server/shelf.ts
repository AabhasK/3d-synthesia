import { get, put } from '@vercel/blob'

/** Where the pieces from the connector are kept, by the name in their link. */
export interface Shelf {
  put(id: string, text: string): Promise<void>
  get(id: string): Promise<string | undefined>
}

/** For a local server and for tests. It forgets the pieces when the program ends. */
export function memoryShelf(): Shelf {
  const pieces = new Map<string, string>()
  return {
    put: async (id, text) => void pieces.set(id, text),
    get: async (id) => pieces.get(id),
  }
}

const path = (id: string) => `pieces/${id}.abc`

/** A private Vercel Blob store. Vercel gives the function its credentials. */
export const blobShelf: Shelf = {
  async put(id, text) {
    // The name comes from the text, so a second write holds the same text.
    await put(path(id), text, {
      access: 'private',
      contentType: 'text/plain',
      allowOverwrite: true,
    })
  },
  async get(id) {
    const found = await get(path(id), { access: 'private' })
    return found?.statusCode === 200 ? new Response(found.stream).text() : undefined
  },
}

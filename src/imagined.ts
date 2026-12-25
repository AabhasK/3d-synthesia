import type { Piece } from '@openpiano/score'

/** New music by an AI model that goes on where a famous work ends. The path is below `public/`. */
export const imagined: readonly Piece[] = [
  {
    path: 'imagined/moonlight-4.musicxml',
    composer: 'AI, after Beethoven',
    title: 'Moonlight Sonata: an imagined fourth movement',
    seconds: 244,
    author: 'Claude (AI)',
    source: 'https://github.com/AabhasK/3d-synthesia',
    license: 'MIT',
    licenseUrl: 'https://opensource.org/license/mit',
  },
]

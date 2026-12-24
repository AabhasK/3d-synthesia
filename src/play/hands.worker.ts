import type { PlayedNote } from '@openpiano/score'
import { glance } from '../stage/motion/mind'

/** The network takes too long for a frame, so the hands follow a live note from here. */
self.onmessage = ({ data }: MessageEvent<PlayedNote[]>) => {
  const thoughts = glance(data)
  self.postMessage(thoughts, {
    transfer: [...thoughts.values()].flat(2).map((row) => row.buffer),
  })
}

import type { IconNode } from 'lucide'

/* Our own thin, square-cornered icons for the look menus, in the node format of Lucide. */
const line = (d: string): IconNode => [
  ['path', { d, 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter' }],
]

/** An open shirt, seen from the front. */
export const Shirt = line('M8.5 3 12 6l3.5-3 4.5 2 2 6-3.5 1V21h-13v-9L2 11l2-6zM12 6v15')
/** A table lamp with a straight shade. */
export const Lamp = line('M8.5 3h7L19 12H5zM12 12v9M7.5 21h9M16 12v3.5')
export const Droplet = line('M12 2.8c3.6 4.6 6.2 7.7 6.2 11.6a6.2 6.2 0 0 1-12.4 0c0-3.9 2.6-7 6.2-11.6z')
export const Camera: IconNode = [
  ...line('M2.5 7h4.7l2-3h5.6l2 3h4.7v13h-19z'),
  ['circle', { cx: 12, cy: 13, r: 3.8 }],
]
export const Maximize = line('M3 8.5V3h5.5M15.5 3H21v5.5M21 15.5V21h-5.5M8.5 21H3v-5.5')

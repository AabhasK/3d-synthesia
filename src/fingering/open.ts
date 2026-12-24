import type { Finger } from '@openpiano/score'

/** Comfortable distance in white keys between two fingers, without the thumb: `OPEN[low][high]`. */
const OPEN: Partial<Record<number, Partial<Record<number, number>>>> = {
  2: { 3: 2.2, 4: 4.1, 5: 6.1 },
  3: { 4: 2.1, 5: 4.1 },
  4: { 5: 2.6 },
}

/** White keys past the comfortable distance of two fingers. The long fingers do not open far. */
export function stretch(a: Finger, b: Finger, distance: number) {
  const open = OPEN[Math.min(a, b)]?.[Math.max(a, b)]
  return open === undefined ? 0 : Math.max(0, Math.abs(distance) - open)
}

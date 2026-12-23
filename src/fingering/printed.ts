import type { Printed } from './index'
import table from './printed.json'

// Each piece is a flat list of note id and finger, in turn. The sources are on the credits page.
const pieces: Partial<Record<string, number[]>> = table

export function printedFingers(piece?: string): Printed | undefined {
  const list = piece ? pieces[piece] : undefined
  if (!list) return
  const fingers = new Map<number, number>()
  for (let i = 0; i < list.length; i += 2) fingers.set(list[i], list[i + 1])
  return fingers
}

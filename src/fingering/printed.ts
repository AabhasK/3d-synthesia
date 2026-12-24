import type { Printed } from './index'
import table from './printed.json'
import editions from './edited.json'

// Each piece is a flat list of note id and finger, in turn. The sources are on the credits page.
const pieces: Partial<Record<string, number[]>> = table
// Each piece is one digit for each note id, 0 without a finger. These come from fuller editions.
const edited: Partial<Record<string, string>> = editions

export function printedFingers(piece?: string): Printed | undefined {
  if (!piece) return
  const digits = edited[piece]
  const list = pieces[piece]
  if (!digits && !list) return
  const fingers = new Map<number, number>()
  if (digits) for (let i = 0; i < digits.length; i++) if (digits[i] !== '0') fingers.set(i, +digits[i])
  if (!digits && list) for (let i = 0; i < list.length; i += 2) fingers.set(list[i], list[i + 1])
  return fingers
}

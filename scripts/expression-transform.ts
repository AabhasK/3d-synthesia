/** Apply before TypeScript compilation. Fail closed if the upstream sampler changes. */
export function expressionTransform(code: string, id: string) {
  if (!id.endsWith('/audio/src/sequence.ts')) return
  for (const [before, after] of [
    ['Math.round(velocity * 127)', 'Math.round(tone(note) * 127)'],
    ['Math.round(note.velocity * 127)', 'Math.round(tone(note) * 127)'],
    ['0.012 + 0.72 * velocity ** 1.48', '0.009 + 0.84 * velocity ** 2.04'],
  ]) {
    if (code.split(before).length !== 2)
      throw Error('OpenPiano dynamics changed. Review ' + before)
    code = code.replace(before, after)
  }
  return code + `
function tone(note: Note & { toneVelocity?: number }) {
  return note.toneVelocity ?? note.velocity
}
`
}

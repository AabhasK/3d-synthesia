export interface Bar {
  measure: number
  start: number
  end: number
}
export interface Span {
  left: number
  right: number
}
export interface Place extends Span {
  row: number
  last: boolean
}

const unit = (n: number) => Math.max(0, Math.min(1, n))

// Search performance time, never the printed numbers (pickups, repeats and codas).
export function locate(bars: readonly Bar[], time: number) {
  let low = 0
  let high = bars.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (bars[mid].start <= time) low = mid + 1
    else high = mid
  }
  const bar = bars[Math.max(0, low - 1)]
  if (!bar) return
  return {
    measure: bar.measure,
    part: unit((time - bar.start) / Math.max(0.001, bar.end - bar.start)),
  }
}

export function position(place: Place, part: number, count: number, visible: number, reduced: boolean) {
  const t = unit(part)
  const top = Math.min(place.row, Math.max(0, count - visible))
  // Reveal the incoming line without losing the active staff. Never turn past the end.
  const turn = !reduced && place.last && top + visible < count ? unit((t - 0.76) / 0.24) : 0
  return {
    x: place.left + (place.right - place.left) * t,
    top,
    preview: 0.09 * turn * turn * (3 - 2 * turn),
  }
}

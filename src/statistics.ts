import { inject } from '@vercel/analytics'
import type { Look } from './contract'

/** The visitor asks not to be counted. */
const optedOut = () =>
  navigator.doNotTrack === '1' ||
  !!(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl

/** Vercel Web Analytics: page views without cookies, only on Vercel. */
export function pageViews() {
  if (import.meta.env.VITE_ANALYTICS === '1' && !optedOut()) inject({ mode: 'production' })
}

// Opt in only on hosts that run the aggregate counter.
export function statistics() {
  if (import.meta.env.VITE_VISITS !== '1' || optedOut()) return
  let previous = -1
  try {
    const today = Math.floor(Date.now() / 86400000)
    const day = Number(localStorage.getItem('piano-day'))
    if (day > 0) previous = Math.max(0, today - day)
    localStorage.setItem('piano-day', String(today))
  } catch {
    /* No storage on this browser. */
  }
  const send = (event: object) => {
    void fetch('/api/visit', {
      method: 'POST',
      credentials: 'omit',
      keepalive: true,
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    }).catch(() => {})
  }
  let referrer = ''
  try {
    referrer = new URL(document.referrer).hostname
  } catch {
    /* Direct visit. */
  }
  let since = performance.now(),
    last = since,
    heard = 0,
    piece = '',
    duration = 0
  let visible = !document.hidden
  let look: Look | undefined
  function flush() {
    if (piece && heard > 0)
      send({
        type: 'heard',
        piece,
        seconds: Math.round(heard),
        fraction: piece === 'local' ? 0 : Math.min(1, heard / duration),
      })
    heard = 0
    if (visible) send({ type: 'time', seconds: Math.round((performance.now() - since) / 1000) })
    since = performance.now()
  }
  document.addEventListener('visibilitychange', () => {
    flush()
    visible = !document.hidden
  })
  window.addEventListener('pagehide', flush)
  return {
    ready() {
      send({
        type: 'visit',
        previous,
        referrer,
        device: matchMedia('(pointer:coarse)').matches ? 'touch' : 'desktop',
        milliseconds: Math.round(performance.now()),
      })
    },
    start(id: string, seconds: number, settings: Look) {
      flush()
      piece = id
      duration = seconds
      look = settings
      send({ type: 'open', piece })
      if (piece !== 'local') send({ type: 'look', ...look })
    },
    settings(settings: Look) {
      if (piece && piece !== 'local') send({ type: 'look', ...settings })
    },
    tick(playing: boolean) {
      const now = performance.now()
      if (playing && piece) heard += Math.min(1, (now - last) / 1000)
      last = now
    },
    stop() {
      flush()
      piece = ''
    },
  }
}

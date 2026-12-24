import type { Row } from './engrave.worker'
import engraver from './engrave.worker?worker&url'
import { position, type Place } from './layout'
import './sheet.css'

export function createSheet(host: HTMLElement) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const rows: Row[] = []
  const places: Place[] = []
  const mounted = new Map<number, HTMLImageElement>()
  const track = document.createElement('div')
  const cursor = document.createElement('span')
  const message = document.createElement('div')
  message.setAttribute('role', 'status')
  host.classList.add('sheet-view')
  host.replaceChildren(track, message)
  host.hidden = true
  track.append(cursor)
  let worker: Worker | undefined
  let finish: (() => void) | undefined
  let source = ''
  let measure = 0, part = 0
  let width = 0, height = 0, visible = 1, top = -1

  function release(i: number, image: HTMLImageElement) {
    image.remove()
    URL.revokeObjectURL(image.src)
    mounted.delete(i)
  }

  function clear() {
    worker?.terminate()
    worker = undefined
    finish?.()
    finish = undefined
    mounted.forEach((image, i) => release(i, image))
    rows.length = places.length = 0
    top = -1
    track.hidden = true
    message.textContent = ''
  }

  // Keep only the visible systems and their immediate neighbours decoded.
  function windowAt(next: number) {
    const animate = !reduced.matches && top >= 0 && next === top + 1
    top = next
    track.style.transition = animate ? 'transform 240ms ease-out' : 'none'
    track.style.transform = 'translate3d(0,' + -top * height + 'px,0)'
    for (const [i, image] of mounted)
      if (i < top - 1 || i > top + visible) release(i, image)
    for (let i = Math.max(0, top - 1); i <= top + visible && i < rows.length; i++) {
      if (mounted.has(i)) continue
      const image = new Image()
      image.alt = ''
      image.decoding = 'async'
      image.src = URL.createObjectURL(rows[i].image)
      image.style.top = i * height + 'px'
      mounted.set(i, image)
      track.append(image)
    }
  }

  function at(index: number, fraction: number) {
    measure = index
    part = fraction
    const place = places[index]
    if (host.hidden || !height) return
    if (!place) {
      if (worker && !track.hidden) {
        track.hidden = true
        message.textContent = 'Preparing sheet music…'
      }
      return
    }
    if (track.hidden) {
      track.hidden = false
      message.textContent = ''
      top = -1
    }
    const p = position(place, part, rows.length, visible, reduced.matches)
    if (top !== p.top) windowAt(p.top)
    const ink = Math.min(width, height * rows[place.row].ratio)
    const x = width / 2 + (p.x - 0.5) * ink
    track.style.translate = '0 ' + -p.preview * height + 'px'
    cursor.style.transform = 'translate3d(' + x + 'px,' + place.row * height + 'px,0)'
  }

  function size() {
    if (host.hidden || !rows.length) return
    width = host.clientWidth
    visible = width >= 820 && innerHeight >= 1200 && rows.length > 1 ? 2 : 1
    height = Math.floor(Math.min(innerHeight * (visible === 2 ? 0.145 : 0.255), width / 2.8, 210))
    host.style.height = height * visible + 'px'
    host.style.setProperty('--system-height', height + 'px')
    for (const [i, image] of mounted) image.style.top = i * height + 'px'
    top = -1
    at(measure, part)
  }

  function render(): Promise<void> {
    message.textContent = 'Preparing sheet music…'
    return new Promise((resolve, reject) => {
      finish = resolve
      const job = new Worker(engraver, { type: 'module' })
      worker = job
      const fail = () => {
        if (worker !== job) return
        finish = undefined
        clear()
        message.textContent = 'Sheet music unavailable'
        reject(Error('Could not engrave this score.'))
      }
      job.onerror = fail
      job.onmessage = ({ data }: MessageEvent<{ row?: Row; done?: boolean; error?: boolean }>) => {
        if (worker !== job) return
        if (data.error) return fail()
        if (data.row) {
          const row = rows.push(data.row) - 1
          const bars = data.row.bars
          bars.forEach((span, i) => places.push({ ...span, row, last: i === bars.length - 1 }))
          if (!host.hidden && places[measure] && (track.hidden || row <= top + visible)) {
            message.textContent = ''
            track.hidden = false
            size()
          }
        }
        if (data.done) {
          job.terminate()
          worker = finish = undefined
          source = ''
          message.textContent = ''
          track.hidden = false
          size()
          resolve()
        }
      }
      job.postMessage({ xml: source, narrow: host.clientWidth < 720 })
    })
  }

  async function warm() {
    if (worker || rows.length) return
    const reply = await fetch(engraver, { priority: 'low' }).catch(() => undefined)
    await reply?.arrayBuffer().catch(() => {})
  }

  async function load(xml: string) {
    clear()
    host.style.height = ''
    source = xml
    measure = part = 0
    if (!host.hidden && source) await render()
    // The engraver is large. Bring it to the browser cache now, behind the sound samples.
    else if (source) window.setTimeout(() => source === xml && void warm(), 4000)
  }

  function show(on: boolean) {
    host.hidden = !on
    if (!on) return
    if (!worker && source && !rows.length) {
      void render().catch(() => { message.textContent = 'Sheet music unavailable' })
    } else {
      if (places[measure]) {
        message.textContent = ''
        track.hidden = false
      }
      size()
    }
  }

  function dispose() {
    clear()
    source = ''
    host.hidden = true
    host.replaceChildren()
    host.classList.remove('sheet-view')
    host.style.removeProperty('--system-height')
    host.style.height = ''
  }

  return { load, show, at, size, dispose }
}

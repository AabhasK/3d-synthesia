import './style.css'
import { soundingNotes } from './expression'
import { sheetControl } from './sheet/control'
import { librarySheet } from './sheet/library'
import { imagined } from './imagined'
import { composeWindow, findMusic } from './compose/window'
import credits from './credits.html?raw'
import { pageViews, statistics } from './statistics'
import { Piano } from '@openpiano/audio'
import { pieces, pieceUrl, pieceId, searchPieces, type Piece } from '@openpiano/score'
import { createIcons, ArrowLeft, Play, Pause, Volume2 } from 'lucide'
import { Shirt, Lamp, Droplet, Camera, Maximize } from './icons'
import type { PlayPage } from './play'
import { cameras, clothes, lightings, palettes, defaultLook, type Stage } from './contract'
import type { WorkerRequest, WorkerResponse } from './fingering/read.worker'

const get = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!
const main = get('main'),
  footer = get('footer'),
  section = get('section')
const search = get<HTMLInputElement>('input[type=search]')
const file = get<HTMLInputElement>('input[type=file]')
const position = get<HTMLInputElement>('#position'),
  volume = get<HTMLInputElement>('#volume')
const canvas = get<HTMLCanvasElement>('canvas'),
  status = get('output')
const dialog = get<HTMLDialogElement>('dialog')
const piano = new Piano()
const sheet = sheetControl(get('#sheet'), get<HTMLButtonElement>('#sheet-toggle'))
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const graphicsMessage =
  'This piano needs WebGL 2. Enable hardware acceleration or try another browser.'
const audioMessage = 'Sound is blocked. Allow audio for this page, then press Play.'
const counter = statistics()
pageViews()
const look = { ...defaultLook }
const titleCard = document.createElement('div')
titleCard.id = 'title-card'
titleCard.setAttribute('aria-hidden', 'true')
canvas.after(titleCard)
/** True from the choice of a piece or a press of Play until the audio clock runs. */
let starting = false
/** A chosen piece is on screen, but its hands are not planned yet. */
let preparing = false
let starts = 0
/** Seconds of silence before the score, in which the first notes fall from the top. */
let leadIn = 0
let cardTimer = 0

function dismissCard() {
  clearTimeout(cardTimer)
  titleCard.hidden = true
  titleCard.replaceChildren()
}

function showCard(title: string, composer?: string) {
  dismissCard()
  if (composer) {
    const name = document.createElement('span')
    name.textContent = composer
    titleCard.append(name)
  }
  const work = document.createElement('em')
  work.textContent = title
  titleCard.append(work)
  titleCard.hidden = false
  cardTimer = window.setTimeout(dismissCard, reduced.matches ? 3500 : 4100)
}

let stage: Stage | undefined
/** Open while the visitor plays. */
let own: PlayPage | undefined
let generation = 0,
  timer = 0,
  idle = 0
function createReader() {
  return new Worker(new URL('./fingering/read.worker.ts', import.meta.url), { type: 'module' })
}
/** Made before the first choice, so that its code is ready. Replaced if a choice interrupts it. */
let worker = createReader()
let reading = false
const icons = { ArrowLeft, Play, Pause, Maximize, Shirt, Lamp, Droplet, Camera, Volume2 }
let current: Piece | undefined
/** The smallest share of the full resolution on a slow computer. Below it the keys look blurred. */
const SMALLEST = 0.7
const pace = Array<number>(90).fill(0)
let scale = 1,
  sampleStart = 0,
  frames = 0
function notify(text = '', delay = 0) {
  clearTimeout(timer)
  status.textContent = text
  status.hidden = !text
  if (delay) timer = window.setTimeout(() => notify(), delay)
}
function resize() {
  sheet.size()
  stage?.size(innerWidth, innerHeight, Math.min(devicePixelRatio, 1.5) * scale)
  own?.size()
  if (footer.hidden) stage?.frame(piano.time, false)
}
window.addEventListener('resize', resize)
const ready = import('./stage/index')
  .then(async ({ createStage }) => {
    stage = await createStage(canvas, look)
    resize()
    // The library shows the resting piano out of focus behind it.
    if (footer.hidden) stage.frame(0, false)
    counter?.ready()
  })
  .catch((error) => {
    console.error(error)
    if (typeof WebGL2RenderingContext === 'undefined' || /webgl|context/i.test(String(error)))
      return graphicsMessage
    return 'The piano could not load. Check your connection and reload the page.'
  })
const featured = [141, 31, 88, 29, 303, 41, 192, 103, 286, 15, 121, 80, 195, 231, 252]
// Let the final notes and hall reflections decay before advancing to another piece.
const releaseTailSeconds = 4
/** The time that a note takes from the top of the screen to the keys. */
const fallSeconds = 3.4
function clock(t: number) {
  return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')
}
function group(title: string, items: readonly Piece[], intro = false, list = section) {
  if (title) {
    const heading = document.createElement('h2')
    heading.textContent = title
    list.append(heading)
  }
  for (const item of items) {
    const button = document.createElement('button'),
      info = document.createElement('small')
    info.textContent = intro ? item.composer : clock(item.seconds)
    button.append(item.title, info)
    button.onclick = () => void load(item)
    list.append(button)
  }
}
function render() {
  section.replaceChildren()
  if (!search.value.trim())
    group(
      'To begin with',
      featured.map((id) => pieces.find((p) => Number(pieceId(p)) === id)!),
      true,
    )
  const matches = searchPieces(pieces, search.value)
  if (search.value.trim()) group('', matches, true)
  else
    for (const [name, items] of Object.entries(Object.groupBy(matches, (p) => p.composer)))
      group(name, items!)
  if (!matches.length) {
    const none = document.createElement('p')
    none.textContent = 'No piece has that name. You can open a file of your own.'
    section.append(none)
  }
  main.scrollTop = section.scrollTop = 0
}
search.oninput = render
render()
get('#open').onclick = () => file.click()
file.onchange = () => {
  if (file.files?.[0]) void load(file.files[0])
  file.value = ''
}
const aside = get('aside')
window.ondragover = (e) => {
  e.preventDefault()
  aside.hidden = false
}
window.ondragleave = (e) => {
  if (!e.relatedTarget) aside.hidden = true
}
window.ondrop = (e) => {
  e.preventDefault()
  aside.hidden = true
  const dropped = e.dataTransfer?.files[0]
  if (dropped) void load(dropped)
}
/** New music by an AI has its own window, apart from the real works. */
get('#ai').onclick = () => {
  const box = document.createElement('div'),
    title = document.createElement('h1'),
    note = document.createElement('p')
  box.className = 'imagined'
  title.textContent = 'Composed by AI'
  note.textContent = 'Where a famous work ends, an AI imagines what could come next.'
  box.append(title, note)
  group('', imagined, true, box)
  get('article').replaceChildren(box)
  dialog.showModal()
}
get('#compose').onclick = () => {
  get('article').replaceChildren(composeWindow(playMusic))
  dialog.showModal()
}
function playMusic(music: NonNullable<ReturnType<typeof findMusic>>) {
  void load(new File([music.text], music.title), music.composer)
}
/** A link from the connector names a piece. Sound needs a click, so the piece waits for one. */
async function openLink() {
  const id = /^#piece=([\w-]+)$/.exec(location.hash)?.[1]
  if (!id) return
  try {
    const answer = await fetch('/api/piece?id=' + id)
    const music = answer.ok ? findMusic(await answer.text()) : undefined
    if (!music)
      throw Error(
        answer.status === 404 || answer.ok
          ? 'This link has no piece. Copy the whole link and try again.'
          : 'The piece could not be loaded. Try again in a moment.',
      )
    const box = document.createElement('div'),
      title = document.createElement('h1'),
      by = document.createElement('p'),
      play = document.createElement('button')
    box.className = 'gift'
    title.textContent = music.title
    by.textContent = music.composer ? 'Composed by ' + music.composer : 'Composed by AI'
    play.textContent = 'Play it'
    play.autofocus = true
    play.onclick = () => playMusic(music)
    box.append(title, by, play)
    get('article').replaceChildren(box)
    if (!dialog.open) dialog.showModal()
  } catch (e) {
    notify(e instanceof Error ? e.message : 'The piece could not be loaded.', 5500)
  }
}
window.addEventListener('hashchange', () => void openLink())
void openLink()
get('#credits').onclick = () => {
  get('article').innerHTML = credits
  if (import.meta.env.VITE_ANALYTICS === '1')
    get('article').insertAdjacentHTML(
      'beforeend',
      '<h2>Page views</h2><p>Vercel Web Analytics counts page views, with country, device and referring site. It uses no cookies. Global Privacy Control and Do Not Track disable it. Your own files stay on your device.</p>',
    )
  if (import.meta.env.VITE_VISITS === '1')
    get('article').insertAdjacentHTML(
      'beforeend',
      '<h2>Visit statistics</h2><p>We count visits by hour, country, device, referring site, load time and time spent here. Your browser remembers the last visit day and reports how many days have passed. We count library plays, listening time and chosen looks. For your own files we count only opens and listening time. Names and files stay on your device. The counter uses no cookies or visitor IDs and stores no IP addresses. Global Privacy Control and Do Not Track disable counting.</p>',
    )
  dialog.showModal()
}
function library() {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  if (own) {
    own.close()
    own = undefined
    document.body.classList.remove('own')
    stage?.setNotes([])
  }
  sheet.set()
  starting = preparing = false
  dismissCard()
  counter?.stop()
  generation++
  if (reading) {
    worker.terminate()
    worker = createReader()
    reading = false
  }
  piano.pause()
  notify()
  main.hidden = false
  footer.hidden = true
  wake()
  closeMenus()
  document.title = 'Piano'
}
get('#back').onclick = () => {
  library()
  // On a phone this would open the keyboard over the list.
  if (matchMedia('(pointer: fine)').matches) search.focus({ preventScroll: true })
}
type Reply<K extends string> = Extract<WorkerResponse, Record<K, unknown>>
/** Read a file in the worker. `onScore` runs first, the promise resolves with the fingers. */
function read(
  bytes: ArrayBuffer,
  name: string,
  piece: string | undefined,
  onScore: (reply: Reply<'score'>) => void,
) {
  return new Promise<Reply<'notes'>>((resolve, reject) => {
    const reader = worker
    let thoughts: Reply<'notes'>['thoughts']
    reading = true
    const fail = (text: string) => {
      if (reader === worker) reading = false
      reject(Error('Cannot read this file.' + text))
    }
    reader.onerror = () => {
      if (reader === worker) {
        reader.terminate()
        worker = createReader()
        reading = false
      }
      fail('')
    }
    reader.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if ('error' in data) fail(' Choose a MIDI, MusicXML or ABC file with piano notes.')
      else if ('score' in data) onScore(data)
      else if ('more' in data) for (const [index, part] of data.more) thoughts.set(index, part)
      else if ('done' in data) reading = false
      else {
        thoughts = data.thoughts
        resolve(data)
      }
    }
    reader.postMessage({ bytes, name, piece, fall: fallSeconds } satisfies WorkerRequest, [bytes])
  })
}
async function load(source: Piece | File, author?: string) {
  library()
  dialog.close()
  const id = generation
  const ai = !(source instanceof File) && imagined.includes(source)
  // Most pieces open at once. Only a slow connection needs a message.
  const patience = window.setTimeout(() => {
    if (id === generation) notify('Preparing the piano…')
  }, 1500)
  try {
    try {
      piano.unlock()
    } catch {
      throw Error('Audio is unavailable. Enable sound and reopen the piece.')
    }
    const data = source instanceof File ? source : await fetch(ai ? '/' + source.path : pieceUrl(source))
    if (data instanceof Response && !data.ok) throw Error('This piece could not be loaded.')
    const bytes = await data.arrayBuffer()
    if (id !== generation) return
    const title = source instanceof File ? source.name : source.title
    const piece = source instanceof File || ai ? undefined : pieceId(source)
    let duration = 0
    let preview!: Reply<'score'>['score']
    let warm: Promise<void> = Promise.resolve()
    const composer = source instanceof File ? author : source.composer
    /** Show the piano with the title while the worker plans the hands. */
    const open = async () => {
      await ready
      if (id !== generation || !stage) return
      stage.setNotes([])
      position.max = String(duration)
      position.value = '0'
      position.disabled = true
      position.removeAttribute('aria-valuetext')
      current = source instanceof File ? undefined : source
      document.title = title + ' · ' + (composer ?? 'Piano')
      get('#track em').textContent = title
      starting = preparing = true
      // The title card stands where the message would be.
      clearTimeout(patience)
      notify()
      main.hidden = true
      footer.hidden = false
      wake()
      if (document.body.matches(':focus-visible') || keyboard) get('#play').focus()
      stage.frame(0, false)
      showCard(title, composer)
    }
    let opened: Promise<void> = Promise.resolve()
    const { notes, thoughts } = await read(bytes, title, piece, ({ score, leadIn: silence, sheet: page }) => {
      if (id !== generation) return
      sheet.set(page)
      leadIn = silence
      duration = score.duration + releaseTailSeconds
      preview = { ...score, duration }
      piano.load(preview, true)
      // Start the downloads now. `play` waits for them and reports a failure.
      warm = piano.prepareWindow(0, 5).catch(() => {})
      opened = open()
    })
    // Let the preview finish warming before load replaces its bank. Decoded
    // samples carry over, and the final score and hand plan share attacks.
    const [error] = await Promise.all([ready, warm, opened])
    if (id !== generation) return
    piano.load({ ...preview, notes: soundingNotes(preview.notes, notes) }, true)
    if (!stage) throw Error(error || 'The piano needs WebGL 2.')
    stage.setNotes(notes, thoughts)
    position.disabled = false
    counter?.start(piece ?? 'local', duration, look)
    sampleStart = performance.now()
    frames = 0
    if (scale < 1) {
      scale = 1
      resize()
    }
    clearTimeout(patience)
    notify()
    preparing = false
    if (starting) void startAudio()
    if (piece)
      void librarySheet(piece, leadIn)
        .then((page) => page && id === generation && sheet.set(page))
        .catch(() => {})
  } catch (e) {
    if (id === generation) {
      library()
      notify(e instanceof Error ? e.message : 'Cannot play this file.', 5500)
    }
  } finally {
    clearTimeout(patience)
  }
}
get('#self').onclick = async () => {
  library()
  const id = generation
  const patience = window.setTimeout(() => notify('Preparing the piano…'), 600)
  try {
    // Sound needs the click itself, so the page must open without a wait where it can.
    const [{ openPlay }, error] = await Promise.all([import('./play'), ready])
    if (id !== generation) return
    if (!stage) throw Error(error || graphicsMessage)
    current = undefined
    document.title = 'Play yourself · Piano'
    get('#track em').textContent = 'Play yourself'
    get('#track div').textContent = ''
    main.hidden = true
    footer.hidden = false
    document.body.classList.add('own')
    stage.setNotes([])
    own = openPlay(stage, canvas, get('#desk'), piano.volume, () =>
      notify('Piano samples could not load. Check your connection and open this page again.', 6000),
    )
    ;(document.activeElement as HTMLElement | null)?.blur()
    sampleStart = performance.now()
    frames = 0
    wake()
    clearTimeout(patience)
    notify()
  } catch (e) {
    clearTimeout(patience)
    if (id !== generation) return
    library()
    notify(e instanceof Error ? e.message : 'The piano could not open.', 5500)
  }
}
let keyboard = false
window.addEventListener(
  'keydown',
  () => {
    keyboard = true
    wake()
  },
  true,
)
window.addEventListener(
  'pointerdown',
  () => {
    keyboard = false
  },
  true,
)
async function startAudio() {
  const id = generation
  const timeout = window.setTimeout(() => {
    if (id === generation && !piano.audible) notify(audioMessage)
  }, 1800)
  const run = ++starts
  starting = true
  try {
    await piano.play()
    if (id === generation) notify(piano.audible ? '' : audioMessage)
  } catch {
    if (id === generation)
      notify(
        piano.audible
          ? 'Piano samples could not load. Check your connection and press Play.'
          : audioMessage,
      )
  } finally {
    if (run === starts) starting = false
    clearTimeout(timeout)
  }
}
function toggle() {
  if (footer.hidden) return
  // The piece starts by itself when it is ready, unless the player pauses it before.
  if (preparing) starting = !starting
  else if (starting || piano.playing) {
    starting = false
    piano.pause()
  } else {
    if (piano.time >= Number(position.max) - 0.01) piano.seek(0)
    void startAudio()
  }
  wake()
}
get('#play').onclick = toggle
canvas.onclick = () => {
  if (own) return
  if (!document.body.classList.contains('idle')) toggle()
  wake()
}
function updateRange(input: HTMLInputElement) {
  input.style.setProperty('--progress', (100 * input.valueAsNumber) / Number(input.max) + '%')
}
let savedVolume = 0.85
volume.oninput = () => {
  piano.volume = volume.valueAsNumber
  if (own) own.volume = piano.volume
  updateRange(volume)
  get('#mute').setAttribute('aria-pressed', String(!piano.volume))
}
get('#mute').onclick = () => {
  if (volume.valueAsNumber) savedVolume = volume.valueAsNumber
  volume.valueAsNumber = volume.valueAsNumber ? 0 : savedVolume
  volume.dispatchEvent(new Event('input'))
}
updateRange(volume)
piano.volume = 0.85
function seek(seconds: number) {
  dismissCard()
  piano.seek(seconds)
}
position.oninput = () => seek(position.valueAsNumber)
get('#full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    notify('Fullscreen unavailable', 2500)
  }
}
function closeMenus() {
  document.querySelectorAll<HTMLElement>('[role=menu]').forEach((menu) => (menu.hidden = true))
  document
    .querySelectorAll('[aria-expanded]')
    .forEach((b) => b.setAttribute('aria-expanded', 'false'))
}
for (const [key, label, icon, choices] of [
  ['clothes', 'Clothes', 'shirt', clothes],
  ['lighting', 'Lighting', 'lamp', lightings],
  ['palette', 'Colour of the notes', 'droplet', palettes],
  ['camera', 'Camera', 'camera', cameras],
] as const) {
  const button = document.createElement('button'),
    menu = document.createElement('div')
  button.setAttribute('aria-label', label)
  button.setAttribute('aria-haspopup', 'menu')
  button.setAttribute('aria-expanded', 'false')
  menu.id = 'menu-' + key
  menu.setAttribute('aria-label', label)
  button.setAttribute('aria-controls', menu.id)
  button.title = label
  button.innerHTML = '<i data-lucide="' + icon + '"></i>'
  menu.role = 'menu'
  menu.hidden = true
  button.onclick = () => {
    const show = menu.hidden
    closeMenus()
    menu.hidden = !show
    button.setAttribute('aria-expanded', String(show))
    if (show) menu.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus()
  }
  button.onkeydown = (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    if (menu.hidden) button.click()
    const items = menu.querySelectorAll('button')
    items[e.key === 'ArrowDown' ? 0 : items.length - 1].focus()
  }
  menu.onkeydown = (e) => {
    e.stopPropagation()
    if (e.key === 'Tab' || e.key === 'Escape') {
      if (e.key === 'Escape') e.preventDefault()
      closeMenus()
      button.focus()
      return
    }
    const items = Array.from(menu.querySelectorAll('button'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: items.length - 1,
    }
    if (Object.hasOwn(next, e.key)) {
      e.preventDefault()
      items[(next[e.key] + items.length) % items.length].focus()
    }
  }
  for (const [value, text] of choices) {
    const option = document.createElement('button')
    option.role = 'menuitemradio'
    option.tabIndex = -1
    option.textContent = text
    if (key !== 'camera') option.dataset.swatch = value
    option.setAttribute('aria-checked', String(value === look[key]))
    option.onclick = () => {
      Object.assign(look, { [key]: value })
      counter?.settings(look)
      stage?.setLook({ [key]: value })
      for (const child of menu.children)
        child.setAttribute('aria-checked', String(child === option))
      closeMenus()
      button.focus()
    }
    menu.append(option)
  }
  const group = document.createElement('div')
  group.className = 'look'
  group.append(button, menu)
  get('#looks').append(group)
}
createIcons({ icons })
window.addEventListener('pointerdown', (e) => {
  if (!get('#looks').contains(e.target as Node)) closeMenus()
})
window.onkeydown = (e) => {
  if (dialog.open) return
  if (e.key === 'Escape') {
    if (document.querySelector('[role=menu]:not([hidden])')) closeMenus()
    else if (!footer.hidden) get('#back').click()
  }
  if (footer.hidden || e.target instanceof HTMLInputElement) return
  if (own) {
    // Space and Enter still work on the buttons at the top.
    const pressing = e.target instanceof HTMLButtonElement && footer.contains(e.target)
    if (!pressing || !['Space', 'Enter'].includes(e.code)) own.keydown(e)
    return
  }
  sheet.key(e)
  if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault()
    toggle()
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    seek(Math.max(0, Math.min(+position.max, piano.time + (e.key === 'ArrowLeft' ? -5 : 5))))
}
window.onkeyup = (e) => {
  own?.keyup(e)
}
function wake() {
  document.body.classList.remove('idle')
  clearTimeout(idle)
  if (!footer.hidden && !reduced.matches)
    idle = window.setTimeout(() => {
      if (piano.playing && !document.querySelector('[role=menu]:not([hidden])'))
        document.body.classList.add('idle')
      else wake()
    }, 2600)
}
window.onpointermove = wake
reduced.addEventListener('change', wake)
let last = false
function draw() {
  if (!footer.hidden) {
    const t = own ? own.now : piano.time
    if (!own) {
      sheet.frame(t)
      counter?.tick(piano.playing)
    }
    // A new size clears the picture, so it must come before the drawing.
    const now = performance.now()
    pace[frames++] = now - sampleStart
    sampleStart = now
    if (frames === pace.length) {
      frames = 0
      // The median: one pause, such as another program that starts, must not blur the picture.
      const ms = pace.slice().sort((a, b) => a - b)[pace.length >> 1]
      if (ms > 24 && scale > SMALLEST && !document.hidden) {
        // It stays there until the next piece. Going up again would only bring back the slow size.
        scale = Math.max(SMALLEST, scale - 0.15)
        resize()
      }
    }
    stage?.frame(t, (!!own || piano.playing) && !reduced.matches)
    if (own) return void requestAnimationFrame(draw)
    position.value = String(t)
    updateRange(position)
    const elapsed = clock(Math.max(0, t - leadIn)) + ' / ' + clock(+position.max - leadIn)
    if (position.getAttribute('aria-valuetext') !== elapsed) {
      position.setAttribute('aria-valuetext', elapsed)
      get('#track div').textContent = (current ? current.composer + ' · ' : '') + elapsed
    }
    if (last && !piano.playing && current && t >= +position.max - 0.01) {
      const others = pieces.filter((p) => p !== current)
      void load(others[Math.floor(Math.random() * others.length)])
    }
    const active = starting || piano.playing
    if (last !== active) {
      last = active
      get('#play').innerHTML = last ? '<i data-lucide="pause"></i>' : '<i data-lucide="play"></i>'
      createIcons({ icons })
      wake()
    }
  }
  requestAnimationFrame(draw)
}
draw()

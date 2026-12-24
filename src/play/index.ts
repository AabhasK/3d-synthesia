import './play.css'
import type { Stage } from '../contract'
import {
  chords,
  closeLoop,
  colours,
  gentleRow,
  modes,
  noteName,
  patterns,
  rightHand,
  scaleRow,
  shapes,
  step,
  tonics,
  type LoopStep,
  type Tonality,
} from './music'
import { Player } from './player'
import { LiveSound } from './sound'

type Layout = 'guided' | 'piano'

/** The computer keys of each row, left to right, as positions on the keyboard. */
const ROWS = {
  patterns: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8',
    'Digit9', 'Digit0'],
  scale: ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'],
  gentle: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon'],
  chords: ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
}
/** Two octaves and more, laid out like a piano. An empty place keeps the black keys in line. */
const BLACK_UP = ['', 'Digit2', 'Digit3', '', 'Digit5', 'Digit6', 'Digit7', '', 'Digit9', 'Digit0']
const WHITE_UP = ROWS.scale
const BLACK_LOW = ['', 'KeyS', 'KeyD', '', 'KeyG', 'KeyH', 'KeyJ', '', 'KeyL', 'Semicolon']
const WHITE_LOW = ROWS.chords
const WHITES = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16]

const SYMBOLS: Record<string, string> = { Semicolon: ';', Comma: ',', Period: '.', Slash: '/' }

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, name = '', text = '') => {
  const node = document.createElement(tag)
  if (name) node.className = name
  node.textContent = text
  return node
}

export interface PlayPage {
  readonly now: number
  volume: number
  /** Returns true when the page used the key. */
  keydown(event: KeyboardEvent): boolean
  keyup(event: KeyboardEvent): boolean
  size(): void
  close(): void
}

/** `failed` runs when the samples cannot load. */
export function openPlay(
  stage: Stage,
  canvas: HTMLCanvasElement,
  desk: HTMLElement,
  volume: number,
  failed: () => void,
): PlayPage {
  const touch = matchMedia('(pointer: coarse)').matches
  const sound = new LiveSound(volume, touch)
  const player = new Player(stage, sound)
  const key: Tonality = { tonic: 0, mode: 0 }
  const events = new AbortController()
  let layout: Layout = 'guided'
  let colour = 2
  let shape = 0
  let octave = 0
  let goOn = true
  let labels: { get(code: string): string | undefined } | undefined
  let loop: { state: 'armed' | 'recording' | 'playing'; steps: LoopStep[]; since: number }
    | undefined
  let loopTimer = 0
  /** What each computer key, pointer or pad holds down. */
  const held = new Map<string, () => void>()

  let closed = false
  sound.start().catch(() => {
    if (!closed) failed()
  })

  const hint = element('p', 'hint')
  const pads = new Map<string, HTMLButtonElement>()
  const letter = (code: string) =>
    (labels?.get(code) ?? SYMBOLS[code] ?? code.replace(/^(Key|Digit)/, '')).toUpperCase()

  function press(id: string, code: string, velocity = 0.6) {
    if (held.has(id)) return
    const act = actions.get(code)
    if (!act) return
    void sound.context.resume()
    hint.textContent = ''
    const pad = pads.get(code)
    pad?.classList.add('down')
    const undo = act(id, velocity)
    held.set(id, () => {
      pad?.classList.remove('down')
      undo?.()
    })
  }
  function release(id: string) {
    const undo = held.get(id)
    held.delete(id)
    undo?.()
  }
  function releaseAll() {
    for (const id of [...held.keys()]) release(id)
  }

  type Act = (id: string, velocity: number) => (() => void) | void
  const actions = new Map<string, Act>()

  const notes = (pitches: () => number[]): Act => (id, velocity) => {
    player.press(id, pitches().filter((p) => p >= 21 && p <= 108), velocity)
    return () => player.release(id)
  }

  function playChord(index: number, from: string) {
    player.startChord(chords(key, colour)[index], from)
    desk.querySelectorAll('.sounding').forEach((pad) => pad.classList.remove('sounding'))
    pads.get(ROWS.chords[index])?.classList.add('sounding')
  }
  function stopChord(from?: string) {
    player.stopChord(from)
    desk.querySelectorAll('.sounding').forEach((pad) => pad.classList.remove('sounding'))
  }

  const beats = () => ((player.now - loop!.since) * player.settings.tempo) / 60
  function noteLoop(index: number) {
    if (!loop) return
    if (loop.state === 'playing') endLoop()
    else {
      const last = loop.steps.at(-1)
      if (last) last.beats = Math.max(0.25, beats())
      loop.steps.push({ chord: index, beats: 0 })
      loop.since = player.now
      loop.state = 'recording'
      drawLoop()
    }
  }
  function endLoop() {
    clearTimeout(loopTimer)
    loop = undefined
    drawLoop()
  }
  function toggleLoop() {
    if (!loop) loop = { state: 'armed', steps: [], since: 0 }
    else if (loop.state === 'recording') {
      loop.steps.at(-1)!.beats = beats()
      loop.steps = closeLoop(loop.steps, patterns[player.settings.pattern].beats)
      loop.state = 'playing'
      // The last chord sounds already. It keeps its place until its bar ends.
      const last = loop.steps.length - 1
      turn(last, loop.since + (loop.steps[last].beats * 60) / player.settings.tempo)
    } else {
      endLoop()
      stopChord()
    }
    drawLoop()
  }
  /** Step `index` ends at `end`. Then the next one starts. */
  function turn(index: number, end: number) {
    loopTimer = window.setTimeout(() => {
      if (loop?.state !== 'playing') return
      const next = (index + 1) % loop.steps.length
      playChord(loop.steps[next].chord, 'loop')
      // Count from the planned end, so late timers do not add up. After a sleep, start anew.
      const start = player.now - end > 0.5 ? player.now : end
      turn(next, start + (loop.steps[next].beats * 60) / player.settings.tempo)
    }, Math.max(0, (end - player.now) * 1000))
  }

  function pad(code: string, text: string, act: Act, label = text) {
    const button = element('button', 'pad')
    button.type = 'button'
    button.setAttribute('aria-label', label)
    const cap = element('kbd', '', letter(code))
    cap.dataset.code = code
    cap.setAttribute('aria-hidden', 'true')
    button.append(cap, element('span', '', text))
    button.dataset.pad = code
    pads.set(code, button)
    actions.set(code, act)
    return button
  }
  const row = (name: string, title: string, items: HTMLElement[]) => {
    const node = element('div', 'row ' + name)
    node.setAttribute('role', 'group')
    node.setAttribute('aria-label', title)
    node.append(element('h3', '', title), ...items)
    return node
  }
  function stepper(title: string, value: string, change: (by: number) => void) {
    const node = element('div', 'stepper')
    node.setAttribute('role', 'group')
    node.setAttribute('aria-label', title)
    const less = element('button', '', '‹')
    const more = element('button', '', '›')
    less.type = more.type = 'button'
    less.setAttribute('aria-label', title + ', previous')
    more.setAttribute('aria-label', title + ', next')
    for (const [button, by, mark] of [[less, -1, 'less'], [more, 1, 'more']] as const) {
      button.dataset.step = title + mark
      button.onclick = () => {
        change(by)
        // The panel is new, so the focus has to move to the new button.
        desk.querySelector<HTMLElement>(`[data-step="${title + mark}"]`)?.focus()
      }
    }
    node.append(element('h3', '', title), less, element('output', '', value), more)
    return node
  }
  const wrap = (n: number, by: number, size: number) => (n + by + size) % size

  const changes = {
    key(by: number) {
      key.tonic = wrap(key.tonic, by, 12)
      draw()
    },
    mode(by: number) {
      key.mode = wrap(key.mode, by, modes.length)
      draw()
    },
    colour(by: number) {
      colour = wrap(colour, by, colours.length)
      draw()
    },
    shape(by: number) {
      shape = wrap(shape, by, shapes.length)
      draw()
    },
    tempo(by: number) {
      player.settings.tempo = Math.min(160, Math.max(40, player.settings.tempo + 4 * by))
      player.changeBand()
      draw()
    },
    octave(by: number) {
      releaseAll()
      octave = Math.min(2, Math.max(-2, octave + by))
      draw()
      frame()
    },
  }

  function toggleButton(code: string, cap: string, text: string, on: boolean, act: Act) {
    const button = pad(code, text, act)
    button.classList.add('wide')
    button.querySelector('kbd')!.textContent = cap
    delete button.querySelector('kbd')!.dataset.code
    button.setAttribute('aria-pressed', String(on))
    return button
  }
  const mark = (code: string, on: boolean) =>
    pads.get(code)?.setAttribute('aria-pressed', String(on))

  const soft: Act = () => {
    player.settings.soft = !player.settings.soft
    mark('ShiftLeft', player.settings.soft)
  }
  const pedal: Act = () => {
    player.pedal(!player.settings.pedal)
    mark('Space', player.settings.pedal)
  }

  function drawLoop() {
    const button = pads.get('Enter')
    if (!button) return
    const text = { armed: 'Now play some chords', recording: 'Close the loop', playing: 'Stop the loop' }
    button.querySelector('span')!.textContent = loop ? text[loop.state] : 'Record a loop'
    button.setAttribute('aria-label', button.querySelector('span')!.textContent!)
    button.setAttribute('aria-pressed', String(!!loop))
  }

  function guided() {
    const pitchPads = (codes: string[], steps: number[]) =>
      codes.map((code, i) => {
        const name = noteName(step(key, steps[i]), key)
        const button = pad(code, name, notes(() => rightHand(key, steps[i], shape)))
        if (steps[i] % 7 === 0) button.classList.add('tonic')
        return button
      })
    return [
      row('settings', 'Settings', [
        stepper('Key', tonics[key.tonic], changes.key),
        stepper('Scale', modes[key.mode].name, changes.mode),
        stepper('Chords', colours[colour], changes.colour),
        stepper('Right hand', shapes[shape], changes.shape),
        stepper('Tempo', String(player.settings.tempo), changes.tempo),
      ]),
      row('patterns', 'Left hand', patterns.map((p, i) => {
        const button = pad(ROWS.patterns[i], p.name, () => {
          player.settings.pattern = i
          player.changeBand()
          ROWS.patterns.forEach((code, k) => mark(code, k === i))
        })
        button.setAttribute('aria-pressed', String(i === player.settings.pattern))
        return button
      })),
      row('notes', 'Every note', pitchPads(ROWS.scale, scaleRow())),
      row('notes', 'Safe notes', pitchPads(ROWS.gentle, gentleRow(key))),
      row('chords', 'Chords', chords(key, colour).map((chord, i) =>
        pad(ROWS.chords[i], chord.name, (id) => {
          noteLoop(i)
          playChord(i, id)
          return () => {
            if (!goOn && !loop) stopChord(id)
          }
        }),
      )),
      row('extras', 'More', [
        toggleButton('Enter', 'Enter', 'Record a loop', !!loop, toggleLoop),
        toggleButton('ShiftLeft', 'Shift', 'Soft', player.settings.soft, soft),
        toggleButton('Space', 'Space', 'Pedal', player.settings.pedal, pedal),
        toggleButton('BracketLeft', '[', 'Chords go on', goOn, () => {
          goOn = !goOn
          if (!goOn && !loop) stopChord()
          mark('BracketLeft', goOn)
        }),
      ]),
    ]
  }

  function pianoRows() {
    const place = (codes: string[], base: number, dark: boolean) =>
      codes.map((code, i) => {
        if (!code) return element('i')
        const pitch = base + 12 * octave + WHITES[i] - (dark ? 1 : 0)
        const button = pad(code, noteName(pitch, { tonic: 7, mode: 0 }), notes(() => [pitch]))
        button.classList.add(dark ? 'dark' : 'light')
        return button
      })
    return [
      row('settings', 'Settings', [
        stepper('Octave', octave > 0 ? '+' + octave : String(octave), changes.octave),
      ]),
      row('letters shifted', 'Upper black keys', place(BLACK_UP, 60, true)),
      row('letters', 'Upper white keys', place(WHITE_UP, 60, false)),
      row('letters shifted low', 'Lower black keys', place(BLACK_LOW, 48, true)),
      row('letters low', 'Lower white keys', place(WHITE_LOW, 48, false)),
      row('extras', 'More', [
        toggleButton('ShiftLeft', 'Shift', 'Soft', player.settings.soft, soft),
        toggleButton('Space', 'Space', 'Pedal', player.settings.pedal, pedal),
      ]),
    ]
  }

  function draw() {
    const sounding = desk.querySelector<HTMLElement>('.sounding')?.dataset.pad
    // A held pad would lose its button, and with it the end of its note.
    releaseAll()
    pads.clear()
    actions.clear()
    const tabs = element('div', 'tabs')
    tabs.setAttribute('role', 'group')
    tabs.setAttribute('aria-label', 'How to play')
    for (const [value, text] of [['guided', 'With help'], ['piano', 'Like a piano']] as const) {
      const button = element('button', '', text)
      button.type = 'button'
      button.setAttribute('aria-pressed', String(layout === value))
      button.onclick = () => {
        if (layout === value) return
        if (loop) endLoop()
        stopChord()
        layout = value
        hint.textContent = greeting()
        draw()
        frame()
        desk.querySelector<HTMLElement>('.tabs [aria-pressed=true]')?.focus()
      }
      tabs.append(button)
    }
    desk.className = layout
    desk.replaceChildren(hint, tabs, ...(layout === 'guided' ? guided() : pianoRows()))
    if (sounding) pads.get(sounding)?.classList.add('sounding')
    drawLoop()
  }
  const greeting = () =>
    layout === 'guided'
      ? touch
        ? 'Touch a chord, then play the safe notes over it'
        : `Press ${letter('KeyZ')} for a chord, then play the safe notes over it`
      : touch
        ? 'Touch the piano keys'
        : 'Click the piano, or use the letters below'

  /** Put the keys into the part of the screen above the panel. */
  function frame() {
    const { innerWidth: width, innerHeight: height } = window
    const free = (height - desk.offsetHeight) / height
    // Overhead, the front of the keys lies at 0.673 of the height. The hands may pass behind.
    const lift = Math.max(0, 0.673 - free + 0.05)
    if (layout === 'piano' && (touch || width / height < 1.15)) {
      // Keys as wide as a finger, as many as fit.
      const white = Math.min(52, Math.max(8, width / 38))
      const half = Math.max((white * 23.5) / 2, (130 * width) / height)
      const middle = 60 + 12 * octave
      stage.play.frame({ lift, half, x: ((middle - 64) / 12) * 164.5 + (half < 200 ? 60 : 0) })
    } else stage.play.frame({ lift })
  }

  // Pads and piano keys share one way of pointing: press, slide to the next one, let go.
  const slide = { passive: false, signal: events.signal }
  const at = new Map<number, string>()
  function point(event: PointerEvent, first: boolean) {
    const id = 'pointer' + event.pointerId
    if (at.get(event.pointerId) === 'desk') {
      const target = document.elementFromPoint(event.clientX, event.clientY)
      const code = target?.closest<HTMLElement>('[data-pad]')?.dataset.pad
      if (code === spot.get(event.pointerId)) return
      // Sliding is for notes and chords. A switch that a finger passes over must not change.
      if (!first && code && pads.get(code)?.hasAttribute('aria-pressed')) return
      release(id)
      if (code) {
        spot.set(event.pointerId, code)
        press(id, code)
      } else spot.delete(event.pointerId)
      return
    }
    const hit = stage.play.keyAt(event.clientX, event.clientY)
    const name = hit ? String(hit.pitch) : undefined
    if (name === spot.get(event.pointerId)) return
    release(id)
    if (!hit) return void spot.delete(event.pointerId)
    spot.set(event.pointerId, name!)
    void sound.context.resume()
    hint.textContent = ''
    // Near its front edge a key plays louder, as it does under a finger with more leverage.
    player.press(id, [hit.pitch], 0.42 + 0.34 * hit.depth)
    held.set(id, () => player.release(id))
  }
  const spot = new Map<number, string>()
  const start = (area: string) => (event: PointerEvent) => {
    if (event.button || (area === 'desk' && !(event.target as Element).closest('[data-pad]'))) return
    if (area === 'keys') event.preventDefault()
    // A finger is bound to the element it touched first. Free it, so that it can slide.
    const touched = event.target as Element
    if (touched.hasPointerCapture(event.pointerId)) touched.releasePointerCapture(event.pointerId)
    at.set(event.pointerId, area)
    point(event, true)
  }
  const stop = (event: PointerEvent) => {
    at.delete(event.pointerId)
    spot.delete(event.pointerId)
    release('pointer' + event.pointerId)
  }
  canvas.addEventListener('pointerdown', start('keys'), slide)
  desk.addEventListener('pointerdown', start('desk'), slide)
  window.addEventListener('pointermove', (event) => {
    if (at.has(event.pointerId)) point(event, false)
    else if (event.target === canvas)
      canvas.style.cursor = stage.play.keyAt(event.clientX, event.clientY) ? 'pointer' : ''
  }, slide)
  window.addEventListener('pointerup', stop, slide)
  window.addEventListener('pointercancel', stop, slide)
  // A screen reader or a switch clicks without a pointer.
  desk.addEventListener('click', (event) => {
    const code = (event.target as Element).closest<HTMLElement>('[data-pad]')?.dataset.pad
    if (event.detail || !code) return
    press('click', code)
    setTimeout(() => release('click'), 400)
  }, slide)
  desk.addEventListener('contextmenu', (event) => event.preventDefault(), slide)
  window.addEventListener('blur', releaseAll, slide)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return
    releaseAll()
    if (loop) endLoop()
    stopChord()
  }, slide)

  const board = (navigator as Navigator & {
    keyboard?: { getLayoutMap?(): Promise<{ get(code: string): string | undefined }> }
  }).keyboard
  void board?.getLayoutMap?.().then((map) => {
    labels = map
    if (!closed) desk.querySelectorAll<HTMLElement>('kbd[data-code]').forEach((cap) => {
      cap.textContent = letter(cap.dataset.code!)
    })
  }, () => {})

  hint.textContent = greeting()
  desk.hidden = false
  draw()
  frame()

  const code = (event: KeyboardEvent) => (event.code === 'ShiftRight' ? 'ShiftLeft' : event.code)
  return {
    get now() {
      return player.now
    },
    set volume(level: number) {
      sound.volume = level
    },
    keydown(event) {
      if (event.ctrlKey || event.metaKey || event.altKey) return false
      const steps: Record<string, () => void> =
        layout === 'guided'
          ? {
              ArrowUp: () => changes.key(1),
              ArrowDown: () => changes.key(-1),
              ArrowRight: () => changes.colour(1),
              ArrowLeft: () => changes.colour(-1),
              Backslash: () => changes.mode(1),
              Quote: () => changes.shape(1),
              Equal: () => changes.tempo(1),
              Minus: () => changes.tempo(-1),
            }
          : { ArrowRight: () => changes.octave(1), ArrowLeft: () => changes.octave(-1) }
      const known = Object.hasOwn(steps, event.code)
      if (!known && !actions.has(code(event))) return false
      // Space and Enter would also click the button that has the focus.
      event.preventDefault()
      if (event.repeat) return true
      if (known) steps[event.code]()
      else press(event.code, code(event))
      return true
    },
    keyup(event) {
      if (!held.has(event.code)) return false
      event.preventDefault()
      release(event.code)
      return true
    },
    size: frame,
    close() {
      closed = true
      events.abort()
      clearTimeout(loopTimer)
      releaseAll()
      player.dispose()
      canvas.style.cursor = ''
      desk.hidden = true
      desk.replaceChildren()
      sound.close()
    },
  }
}

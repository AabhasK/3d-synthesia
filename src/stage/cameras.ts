import { PerspectiveCamera, Vector3 } from 'three'
import type { Camera, PlayFrame } from '../contract'
import type { CameraRig } from './parts'

type View = Exclude<Camera, 'cuts'>

interface Shot {
  pos: Vector3
  target: Vector3
  up: Vector3
  fov: number
  roll: number
  tilt: number
}

const DEG = Math.PI / 180
const KEYS_HALF = 610.53
/** Half the width of the frame at the key tops in overhead: 6 px spare at each end of 1440. */
const FULL_HALF = KEYS_HALF / (1 - 6 / 720)
/** Where the fronts of the white keys sit in overhead, in NDC: y 606 of 900. */
const FRONT_NDC = -(606 - 450) / 450
const OVERHEAD_FOV = 18
/** Narrower frames than this stop fitting all 88 keys and follow the hands instead. */
const PORTRAIT = 1.15
const CUT_EASE = 2.6
const FOLLOW = 1.6
const CUTS: readonly View[] = ['pianist', 'close', 'side', 'overhead', 'keyside']

const newShot = (): Shot => ({
  pos: new Vector3(),
  target: new Vector3(),
  up: new Vector3(0, 1, 0),
  fov: OVERHEAD_FOV,
  roll: 0,
  tilt: 0,
})

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

function hash(n: number) {
  const s = Math.sin(n * 91.345 + 47.853) * 43758.5453
  return s - Math.floor(s)
}

export function createCameraRig(): CameraRig {
  const camera = new PerspectiveCamera(OVERHEAD_FOV, 1.6, 10, 30000)
  let aspect = 1.6
  let mode: Camera = 'overhead'
  let active: View = 'overhead'
  let restart = false
  let pending = 0
  let progress = 1
  let duration = 0
  let focus = 0
  let phase = 0.5
  let room: PlayFrame | undefined
  let lift = 0
  let height = 1
  let width = 1
  const from = newShot()
  const goal = newShot()
  const now = newShot()

  /** `u` runs from -0.5 to 0.5 through a cut, for the drift. */
  function aim(view: View, out: Shot, u: number) {
    out.up.set(0, 1, 0)
    out.roll = 0
    switch (view) {
      case 'overhead': {
        const halfH = room?.half
          ? Math.min(FULL_HALF, room.half) / aspect
          : FULL_HALF / Math.max(aspect, PORTRAIT)
        const side = Math.max(0, FULL_HALF - halfH * aspect)
        const x = clamp(room?.x ?? focus, -side, side)
        const z = FRONT_NDC * halfH
        out.fov = OVERHEAD_FOV
        out.pos.set(x, halfH / Math.tan((OVERHEAD_FOV * DEG) / 2), z)
        out.target.set(x, 0, z)
        out.up.set(0, 0, -1)
        out.tilt = 0
        break
      }
      case 'close': {
        const x = clamp(focus, -260, 260) + u * 70
        out.fov = 21.6
        // The camera stands on the treble side, so the bass keys look smaller.
        out.pos.set(x + 484, 1011, -142)
        out.target.set(x, 0, -53.6)
        out.up.set(0, 0, -1)
        out.roll = -1.43 * DEG
        out.tilt = 0
        break
      }
      case 'pianist': {
        const x = focus * clamp((1.3 - aspect) / 0.5, 0, 1)
        out.fov = 27.2
        out.pos.set(x - 40 + u * 90, 915, 904)
        out.target.set(x - 50 + u * 50, 0, -133)
        out.roll = 0
        out.tilt = 45 * DEG
        break
      }
      case 'side': {
        out.fov = 28.6
        out.pos.set(-711 + u * 60, 366 - u * 30, 390 + u * 40)
        out.target.set(-135 + u * 40, 0, -76)
        out.roll = 2.48 * DEG
        out.tilt = 83 * DEG
        break
      }
      case 'keyside': {
        out.fov = 24.8
        out.pos.set(735 - u * 50, 300 + u * 16, 330 + u * 30)
        out.target.set(-40 - u * 40, 0, -110)
        out.roll = -4.09 * DEG
        out.tilt = 83 * DEG
        break
      }
    }
  }

  /** The view of the slow cuts at score time `t`. Also sets `phase`, the progress through it. */
  function cut(t: number): View {
    const time = Math.max(0, t)
    let start = 0
    let index = 0
    for (let n = 0; ; n++) {
      const length = 12 + 6 * hash(n)
      if (time < start + length || n > 4096) {
        phase = clamp((time - start) / length, 0, 1)
        return CUTS[index]
      }
      start += length
      // Never the same view twice in a row.
      index = (index + 1 + Math.floor(hash(n + 0.37) * (CUTS.length - 1))) % CUTS.length
    }
  }

  function begin(view: View, seconds: number) {
    copy(from, now)
    active = view
    duration = seconds
    progress = seconds > 0 ? 0 : 1
  }

  function copy(out: Shot, a: Shot) {
    out.pos.copy(a.pos)
    out.target.copy(a.target)
    out.up.copy(a.up)
    out.fov = a.fov
    out.roll = a.roll
    out.tilt = a.tilt
  }

  function blend(out: Shot, a: Shot, b: Shot, k: number) {
    out.pos.lerpVectors(a.pos, b.pos, k)
    out.target.lerpVectors(a.target, b.target, k)
    out.up.lerpVectors(a.up, b.up, k).normalize()
    out.fov = a.fov + (b.fov - a.fov) * k
    out.roll = a.roll + (b.roll - a.roll) * k
    out.tilt = a.tilt + (b.tilt - a.tilt) * k
  }

  function apply(s: Shot) {
    camera.position.copy(s.pos)
    camera.up.copy(s.up)
    camera.lookAt(s.target)
    camera.rotateZ(s.roll)
    if (camera.fov !== s.fov || camera.aspect !== aspect) {
      camera.fov = s.fov
      camera.aspect = aspect
      camera.updateProjectionMatrix()
    }
    const down = Math.round(lift * height)
    if (down !== (camera.view?.enabled ? camera.view.offsetY : 0)) {
      if (down) camera.setViewOffset(width, height, 0, down, width, height)
      else camera.clearViewOffset()
    }
  }

  aim('overhead', now, 0)
  apply(now)

  return {
    camera,
    get noteTilt() {
      return now.tilt
    },
    set(view: Camera, seconds: number) {
      mode = view
      pending = seconds
      restart = true
    },
    frame(frame?: PlayFrame) {
      if (!frame && !room) return
      room = frame
      begin(active, 0.7)
    },
    size(w: number, h: number) {
      width = w
      height = Math.max(1, h)
      aspect = width / height
      // The offset is in pixels of the old size.
      camera.clearViewOffset()
      camera.aspect = aspect
      camera.updateProjectionMatrix()
    },
    update(dt: number, t: number, focusX: number) {
      const step = Math.max(0, dt)
      const x = Number.isFinite(focusX) ? clamp(focusX, -KEYS_HALF, KEYS_HALF) : 0
      focus += (x - focus) * (1 - Math.exp(-step / FOLLOW))
      lift += ((room?.lift ?? 0) - lift) * (1 - Math.exp(-step / 0.18))
      if (Math.abs((room?.lift ?? 0) - lift) * height < 0.5) lift = room?.lift ?? 0
      const want = mode === 'cuts' ? cut(t) : mode
      if (restart || want !== active) begin(want, restart ? pending : CUT_EASE)
      restart = false
      if (progress < 1) progress = duration > 0 ? Math.min(1, progress + step / duration) : 1
      aim(active, goal, mode === 'cuts' ? phase - 0.5 : 0)
      // Smootherstep, so a move starts and settles without a jolt.
      const k = progress * progress * progress * (progress * (progress * 6 - 15) + 10)
      blend(now, from, goal, k)
      apply(now)
    },
  }
}

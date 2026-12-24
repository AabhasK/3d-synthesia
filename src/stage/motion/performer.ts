import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import skeleton from '../../../engine/packages/motion/src/data/rig.json'
import pads from '../../../engine/packages/motion/src/data/pads.json'
import {
  after,
  depression,
  ease,
  KEY_TRAVEL,
  limit,
  mix,
  Part,
  smoother,
  surface,
} from './action'
import type { Strike } from './action'
import { Mind, place, type Thoughts } from './mind'

const digits = skeleton.map((points, i) => {
  const joints = points.map((p) => new Vector3(...p))
  const delta = joints.slice(1).map((p, k) => p.clone().sub(joints[k]))
  const length = delta.map((v) => v.length())
  return {
    joints,
    dirs: delta.map((v) => v.normalize()),
    length,
    reach: length[0] + length[1] + length[2],
    radius: [9.22, 7.28, 7.63, 7.42, 6.35][i],
  }
})

interface Tip {
  pos: Vector3
  pin: number
  event?: Strike
  touch: boolean
  /** The time to the nearest contact of a finger in the air, in seconds. */
  away?: number
}

type Wrist = ReturnType<Part['phrase']>

/** The time in which a finger lets go of a key that lies `far` millimetres from its place. */
function letGo(far: number) {
  return mix(STRETCH_TIME, FLEE, ease((far - 30) / 60))
}

/** `rest` is where the finger goes when it does not play. */
function goal(t: number, part: Part, i: number, wrist: Guide, rest: Vector3): Tip {
  const notes = part.fingers[i]
  const index = after(notes, t)
  const prev = notes[index - 1],
    next = notes[index]
  const neutral = rest.clone()
  const a = prev ? t - prev.leave : Infinity
  const b = next ? next.down - t : Infinity
  const away = Math.min(a, b)
  const d = digits[i]
  const exact = (n: Strike) =>
    new Vector3(n.x * part.side, surface(n.dark, n.touchZ, depression(n, t)) + d.radius, n.touchZ)
  if (a <= 0 || b <= 0) {
    const n = b <= 0 ? next : prev
    return { pos: exact(n), pin: 1, event: n, touch: true }
  }

  // Let the finger leave the old key before its pad moves sideways.
  if (prev && next && a + b < 0.39 && (prev.pitch !== next.pitch || a + b < 0.255)) {
    const phase = a / (a + b)
    const lift = Math.sin(Math.PI * phase)
    // A leap within a few frames moves at an even speed, which keeps its peak speed low.
    const p = exact(prev).lerp(exact(next), mix(phase, ease(phase), limit((a + b) / 0.16)))
    if (prev.pitch === next.pitch) {
      // Release the old key anchor proportionally when other fingers carry the wrist away between repeated pitches.
      const driftFromKnuckle = Math.abs(neutral.x - prev.x * part.side)
      const pullAway = ease((driftFromKnuckle - 32) / 30) * lift
      p.y += Math.min(5, (a + b) * 26) * lift * lift
      p.lerp(neutral, pullAway * 0.85)
      return { pos: p, pin: 1 - 0.88 * pullAway, event: a < b ? prev : next, touch: false, away }
    }
    const leap = Math.min(11, Math.abs(prev.x - next.x) * 0.083)
    const pass =
      i === 0 && (prev.dark || next.dark) ? ease((Math.abs(prev.x - next.x) - 24) / 46) : 0
    p.z += pass * (prev.dark && next.dark ? 33 : 18) * lift
    p.y += lift * (Math.min(11, (a + b) * 85) + leap + 0.31 * wrist.leap) * (1 - pass * 0.74)
    // On a longer way the finger lets go of both keys and travels in its place in the hand.
    // A short gap leaves no time for that.
    const loose =
      ease(away / letGo(Math.abs(p.x - neutral.x))) *
      ease((a + b - 0.07) / 0.08) *
      ease((Math.abs(p.x - neutral.x) - 18) / 60)
    p.lerp(neutral, loose)
    return { pos: p, pin: (1 - 0.22 * lift) * (1 - loose), event: a < b ? prev : next, touch: false, away }
  }
  const left = a < (a + b) * 0.42
  const n = left ? prev : next
  if (!n) return { pos: neutral, pin: 0, touch: false, away }
  const targetPos = exact(n)
  const distance = Math.abs(neutral.x - n.x * part.side)
  const farFade = ease((distance - 50) / 80)
  const windowSec = Math.min(
    (a + b) * (left ? 0.42 : 0.58),
    left ? mix(0.165, 0.062, farFade) : mix(0.205, 0.095, farFade),
  )
  const time = (left ? a : b) / Math.max(0.02, windowSec)
  const weight = 1 - ease(time)
  if (weight <= 0) return { pos: neutral, pin: 0, touch: false, away }
  if (weight <= 0.001) return { pos: neutral, pin: 0, touch: false, away }
  const p = neutral.lerp(targetPos, weight)
  p.y += Math.min(9, distance * 0.12) * Math.sin(Math.PI * limit(time))
  return { pos: p, pin: weight, event: n, touch: false, away }
}

function enforceNonCrossing(tips: Tip[], wide: number, passes: number) {
  for (let k = 0; k < passes; ++k) {
    const forward = k % 2 === 0
    for (let step = 1; step < 4; ++step) {
      const i = forward ? step : 4 - step
      const a = tips[i],
        b = tips[i + 1]
      const baseGap = i === 3 ? mix(16.0, 19.2, wide) : mix(17.2, 22.0, wide)
      const minFloor = i === 3 ? 14.2 : 15.6
      const gap = Math.max(minFloor, baseGap - limit(Math.abs(a.pos.z - b.pos.z) - 5, 0, 10) * 0.35)
      const push = gap - (b.pos.x - a.pos.x)
      if (push <= 0) continue
      const freeA = a.touch || a.pin >= 0.999 ? 0 : 1 - a.pin,
        freeB = b.touch || b.pin >= 0.999 ? 0 : 1 - b.pin
      const sum = freeA + freeB
      if (sum < 1e-5) continue
      const factor = push / sum
      a.pos.x -= factor * freeA
      b.pos.x += factor * freeB
    }
    // Resolve multi-finger inversions (e.g. descending leap where f2 still releases above approaching f4)
    // directly across non-adjacent non-thumb pairs rather than bottlenecking through free f3.
    for (let i = 1; i < 4; ++i) {
      for (let j = i + 2; j <= 4; ++j) {
        const a = tips[i],
          b = tips[j]
        const minSpan = (j - i) * 14.2
        const push = minSpan - (b.pos.x - a.pos.x)
        if (push <= 0) continue
        const freeA = a.touch || a.pin >= 0.999 ? 0 : 1 - a.pin,
          freeB = b.touch || b.pin >= 0.999 ? 0 : 1 - b.pin
        const sum = freeA + freeB
        if (sum < 1e-5) continue
        const factor = push / sum
        a.pos.x -= factor * freeA
        b.pos.x += factor * freeB
      }
    }
  }
}

const thumbHint = new Vector3(-0.89, 0.82, -0.31)
const armAxis = new Vector3(0, 0, 1)
const zero = new Vector3()
const upAxis = new Vector3(0, 1, 0)
const boneOffset = new Vector3()
const traceDir = new Vector3()
const traceUp = new Vector3()
const reachDelta = new Vector3()
const finalRot = new Quaternion()
const finalStep = new Quaternion()
const finalPath = new Vector3()
const finalLocal = new Vector3()
const finalArmDir = new Vector3()
const rotEuler = new Euler(0, 0, 0, 'YXZ')
const traceRightAxis = new Vector3()
const traceUpright = new Vector3()

function boneMatrix(out: Matrix4, source: Vector3, target: Vector3, q: Quaternion) {
  boneOffset.copy(source).applyQuaternion(q)
  out
    .makeRotationFromQuaternion(q)
    .setPosition(target.x - boneOffset.x, target.y - boneOffset.y, target.z - boneOffset.z)
}

// The distal joint follows the middle joint. Solve the flexion from the
// wrist-to-pad constraint. All transformations keep the phalanx lengths.
function flex(length: number[], distance: number, thumb: boolean, flatTip = 0) {
  const [a, b, c] = length
  const ratio = thumb ? 0.47 : mix(0.35, 0.23, flatTip)
  let lo = 0,
    hi = thumb ? 1.42 : 1.94
  const r = distance * distance - a * a - b * b - c * c
  for (let step = 0; step < 12; step++) {
    const angle = (lo + hi) * 0.5
    const result =
      2 *
      (a * b * Math.cos(angle) +
        b * c * Math.cos(ratio * angle) +
        a * c * Math.cos((1 + ratio) * angle))
    if (result > r) lo = angle
    else hi = angle
  }
  const v = (lo + hi) * 0.5,
    w = (1 + ratio) * v
  const start = Math.atan2(b * Math.sin(v) + c * Math.sin(w), a + b * Math.cos(v) + c * Math.cos(w))
  return [start, start - v, start - w]
}

// The distal bend changes the height of the pad center above the key.
function support(i: number, bone: Matrix4, note: Strike, t: number) {
  const a = KEY_TRAVEL * depression(note, t)
  const e = bone.elements
  const points = pads[i]
  let clearance = 0
  const slope = Math.tan(a)
  for (let j = 0; j < points.length; j += 3) {
    const x = points[j],
      y = points[j + 1],
      z = points[j + 2]
    const dz = e[2] * x + e[6] * y + e[10] * z
    let h = -(e[1] * x + e[5] * y + e[9] * z) - slope * dz
    if (note.dark) {
      const dx = e[0] * x + e[4] * y + e[8] * z
      const edge = Math.max(0, Math.abs(dx) - 4.94)
      const nose = Math.max(0, note.touchZ + dz + 62.4 - 27.5 * Math.sin(a))
      h -= edge * edge * 6 + Math.min(2.12 * nose, 0.56 * nose * nose)
    } else if (note.touchZ + dz > 15 * Math.sin(a)) continue
    clearance = Math.max(clearance, h)
  }
  return clearance
}

type Guide = Pick<Wrist, 'position' | 'pitch' | 'yaw' | 'roll' | 'leap' | 'idle' | 'wide'> & {
  tips: Vector3[]
}

/** A little finger plays long and nearly straight: the least share of its reach that it uses. */
const PINKY_OPEN = 0.9

/** The largest speed-free shift of the learned wrist towards the keys, as a share of the error. */
const HOLD = 0.35

// The learned pose is close to the keys but not exact. Move the whole hand towards its keys
// first, so the fingers keep their natural shape and only make the last small correction.
function steer(part: Part, mind: Mind, t: number): Guide & Pick<Wrist, 'recent'> {
  const { recent, leap, idle, wide } = part.phrase(t)
  const pose = mind.at(part.side > 0 ? 1 : 0, t)
  const wrist = { ...pose, recent, leap, idle, wide }
  // The recorded forearms were narrower than ours. Turn the hand a little towards the forearm.
  wrist.yaw += 0.05
  const origin = wrist.position
  const q = new Quaternion().setFromEuler(new Euler(wrist.pitch, wrist.yaw, wrist.roll, 'YXZ'))
  const pads = place(pose.tips, origin, q)
  const shift = new Vector3()
  let total = HOLD
  for (const n of recent) {
    const dt = Math.max(n.down - t, t - n.leave, 0)
    const w = smoother(1 - dt / 0.26)
    const i = n.finger - 1
    const y = surface(n.dark, n.touchZ, depression(n, t)) + digits[i].radius
    shift.x += w * (n.x * part.side - pads[i].x)
    shift.y += w * (y - pads[i].y)
    shift.z += w * (n.touchZ - pads[i].z)
    total += w
  }
  origin.addScaledVector(shift, 1 / total)
  origin.y = Math.max(30, origin.y)
  // A little finger that holds a far key does not stretch alone: the hand turns and moves
  // towards it. A short note before a leap leaves no time for that.
  let stretch = 0
  for (const n of recent) {
    if (n.finger !== 5) continue
    const dt = Math.max(n.down - t, t - n.leave, 0)
    const knuckle = digits[4].joints[0].clone().applyQuaternion(q).add(origin)
    const angle = Math.atan2(n.x * part.side - knuckle.x, Math.max(20, knuckle.z - n.touchZ))
    const held = 0.45 + 0.55 * ease((n.leave - n.down - 0.1) / 0.25)
    stretch = Math.max(stretch, (angle + wrist.yaw - 0.42) * smoother(1 - dt / 0.26) * held)
  }
  stretch = Math.min(0.7, stretch)
  wrist.yaw -= 0.4 * stretch
  origin.x += 26 * stretch
  origin.z += 30 * Math.max(0, stretch)
  q.setFromEuler(new Euler(wrist.pitch, wrist.yaw, wrist.roll, 'YXZ'))
  const anchors = []
  for (const n of recent) {
    const dt = Math.max(n.down - t, t - n.leave, 0)
    if (dt > 0.26) continue
    const i = n.finger - 1
    const root = digits[i].joints[0].clone().applyQuaternion(q)
    const point = new Vector3(
      n.x * part.side,
      surface(n.dark, n.touchZ, depression(n, t)) + digits[i].radius,
      n.touchZ,
    ).sub(root)
    const far = digits[i].reach * (i === 0 ? 0.95 : 0.939) + dt * (143 + 4250 * dt)
    const near = digits[i].reach * (i === 0 ? 0.684 : i === 4 ? PINKY_OPEN : 0.49) - dt * 180
    anchors.push({ point, far, near, weight: smoother(1 - dt / 0.26) })
  }
  const v = new Vector3()
  for (let round = 0; round < 6; round++) {
    for (let k = 0; k < anchors.length; k++) {
      const { point, far, near, weight } = anchors[round % 2 ? k : anchors.length - 1 - k]
      v.subVectors(point, origin)
      const n = v.length()
      if (n < 0.01) continue
      if (n > far) {
        v.y *= 0.385
        origin.addScaledVector(v, (weight * (n - far)) / n)
        origin.y = Math.max(36.5, origin.y)
      } else if (n < near) {
        // Relieve a cramped knuckle gently back in +Z (never deeper into the keys) and mildly in Y.
        v.y *= 0.28
        if (v.z > 0) v.z = -v.z * 0.5
        origin.addScaledVector(v, (weight * 0.75 * (n - near)) / n)
        origin.y = Math.max(36.5, origin.y)
      }
    }
  }
  return wrist
}

/**
 * Press each key where the learned pose has the pad. A pad on a white key stays between the
 * front edge and the fallboard, and a finger that points to the side stays in front of the
 * black keys, because its last joint would cross the adjacent one.
 */
function settle(part: Part, mind: Mind, notes: Iterable<Strike>) {
  const hand = part.side > 0 ? 1 : 0
  for (const n of notes) {
    const i = n.finger - 1
    let depth = 0,
      sideways = 0
    // The pad does not slide on a held key. Use the wrist at the attack and at the release.
    for (const t of [n.time, Math.min(n.release, n.time + 0.5)]) {
      const pose = mind.at(hand, t)
      const q = rotation(pose)
      const pad = place(pose.tips, pose.position, q)[i]
      const knuckle = digits[i].joints[0].clone().applyQuaternion(q).add(pose.position)
      depth -= pad.z / 2
      sideways += Math.abs(n.x * part.side - knuckle.x) / 2
    }
    if (n.dark) n.touchZ = -limit(depth, 66, 118)
    else if (i === 0) part.place(n, limit(depth, 10, 42))
    else part.place(n, limit(depth, 14, mix(100, 46, ease((sideways - 14) / 18))))
  }
}

/** Contacts closer together than this count as one, in seconds. */
const CHORD = 0.012
/** The time that the hand needs to stop over a key, in seconds. */
const HURRY = 0.11
/** How far from its place the hand may be at a contact in a fast group, in millimetres. */
const LATE = 18
/** The time around a note in which the hand is at its keys, in seconds. */
const VISIT = 0.1
/** The time over which a figure has its middle, in seconds. */
const FIGURE = 0.3
/** The largest turn of the hand in a figure, in radians, and the turn for each millimetre. */
const TURN = 0.25
const TURN_RATE = 0.0025
/** The distance from the wrist to the point that keeps its place in a turn, in millimetres. */
const PIVOT = 130
/** A start and an end without a jolt, and an even speed between them. */
const pace = (u: number) => mix(u, ease(u), 0.6)

/** The even speed of the hand in a leap, in millimetres per second. */
const LEAP = 1100
/** The longest way between two notes of one position of the hand, in millimetres. */
const SAME = 60
/** The same for a player who holds the keys. No pedal helps, so the hand opens as far as it can. */
const HELD = 108
/** The shortest time in which a key goes down, in seconds. */
const STRIKE = 0.02

/**
 * Let go of a key early enough to reach the next one after a leap. The sound keeps its length,
 * and each key still reaches the bottom.
 */
function release(part: Part) {
  const { all } = part
  const same = (a: Strike, b: Strike) => {
    const ordered = (b.x - a.x) * part.side * (b.finger - a.finger) > 0
    return Math.abs(b.center - a.center) < (part.stay && ordered ? HELD : SAME)
  }
  const late = new Map<Strike, number>()
  for (let i = 0; i < all.length; i++) {
    const n = all[i]
    let j = i + 1
    while (j < all.length && all[j].down <= n.down + CHORD) j++
    // Notes within reach that start well before the end of this one belong to the same position.
    while (
      j < all.length &&
      all[j].down < n.leave - 0.03 &&
      same(n, all[j])
    )
      j++
    if (j === all.length) continue
    const next = all[j].down
    let way = 0
    const first = j
    for (; j < all.length && all[j].down <= next + CHORD; j++)
      way = Math.max(way, Math.abs(all[j].center - n.center))
    const time = Math.max(0, way - 35) / LEAP
    const soonest = Math.max(n.time + 0.005, n.down + (next - n.down) * 0.4)
    n.leave = Math.min(n.leave, Math.max(soonest, next - time))
    // When that leaves too little time, the hand strikes the next key faster.
    for (let k = first; k < j; k++) {
      const land = Math.min(all[k].time - STRIKE, n.leave + time)
      if (land > (late.get(all[k]) ?? all[k].down)) late.set(all[k], land)
    }
  }
  for (const [n, down] of late) n.down = down
}

/** A time in which a hand holds no key. It rises off the keys and comes down on the next ones. */
interface Flight {
  from: number
  to: number
  /** The rise of the wrist at the top, in millimetres. */
  height: number
}

/** The shortest time without a key in which the hand leaves the keys, in seconds. */
const HOP = 0.05
/** Hands that land closer together than this move as one, in seconds. */
const TOGETHER = 0.06
/** The share of a lift that goes through the body to the other hand. */
const BODY = 0.16

function flights(part: Part): Flight[] {
  const result: Flight[] = []
  let last: Strike | undefined
  for (const n of [...part.all].sort((a, b) => a.down - b.down)) {
    if (last && n.down - last.leave > HOP) {
      const gap = n.down - last.leave
      const height = Math.min(18, 5 + 60 * gap) + Math.min(12, Math.abs(n.center - last.center) * 0.06)
      result.push({ from: last.leave, to: n.down, height })
    }
    if (!last || n.leave > last.leave) last = n
  }
  return result
}

/** Give one height to flights of both hands that land on the same beat. */
function join(left: Flight[], right: Flight[]) {
  let j = 0
  for (const a of left) {
    while (j < right.length && right[j].to < a.to - TOGETHER) j++
    const b = right[j]
    if (b && b.to <= a.to + TOGETHER) a.height = b.height = (a.height + b.height) / 2
  }
}

/** The rise of the wrist at `t`. It floats up, falls faster, and gives way a little on landing. */
function lift(list: Flight[], t: number) {
  let low = 0,
    high = list.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (list[middle].from > t) high = middle
    else low = middle + 1
  }
  if (!low) return 0
  const flight = list[low - 1]
  const { from, to, height } = flight
  const span = to - from
  if (t < to) {
    const up = smoother(limit((t - from) / Math.min(0.32, span * 0.6)))
    const down = smoother(limit((to - t) / Math.min(0.24, span * 0.5)))
    return height * up * down
  }
  const since = (t - to) / 0.2
  return since < 1 ? -0.14 * height * Math.sin(Math.PI * since) * (1 - since) : 0
}

// A short symmetrical filter preserves the timing of a stroke. Cache at
// a fixed rate so seeking and recording use the same curve as playback.
class Path {
  private knots = new Map<number, Guide>()
  readonly part: Part
  private readonly mind: Mind
  /** The times at which a finger comes on a key or leaves it. */
  private readonly contacts: number[] = []
  private readonly shifts = new Map<number, Vector3>()
  constructor(part: Part, mind: Mind) {
    this.part = part
    this.mind = mind
    const times = part.all.flatMap((n) => [n.down, n.leave]).sort((a, b) => a - b)
    for (const t of times) {
      if (!this.contacts.length || t - this.contacts.at(-1)! > CHORD) this.contacts.push(t)
    }
  }
  private knot(frame: number) {
    let result = this.knots.get(frame)
    if (!result) {
      if (this.knots.size >= 96) this.knots.delete(this.knots.keys().next().value!)
      result = steer(this.part, this.mind, frame / 40)
      this.knots.set(frame, result)
    }
    return result
  }
  /** The way from the learned path to a place where the sounding keys are in range. */
  private aside(k: number) {
    let result = this.shifts.get(k)
    if (result === undefined) {
      const t = this.contacts[k]
      const guide = this.follow(t)
      const q = rotation(guide)
      const tips = guide.tips.map((pos): Tip => ({ pos, pin: 0, touch: false }))
      for (const n of this.part.all) {
        if (n.down > t + CHORD) break
        if (n.leave < t - 1e-4) continue
        const pos = new Vector3(n.x * this.part.side, 0, n.touchZ)
        tips[n.finger - 1] = { pos, pin: 1, touch: true }
      }
      const origin = guide.position.clone()
      sidle(
        origin,
        digits.map((d) => d.joints[0].clone().applyQuaternion(q)),
        tips,
      )
      result = origin.sub(guide.position)
      this.shifts.set(k, result)
    }
    return result
  }
  /** In a fast group the hand stays between the keys. It cannot stop over each of them. */
  private between(k: number) {
    const own = this.aside(k)
    const sum = own.clone()
    let total = 1
    for (let j = Math.max(0, k - 5); j < Math.min(this.contacts.length, k + 6); j++) {
      if (j === k) continue
      const weight = Math.exp(-(((this.contacts[j] - this.contacts[k]) / HURRY) ** 2))
      if (weight < 0.02) continue
      sum.addScaledVector(this.aside(j), weight)
      total += weight
    }
    return sum.divideScalar(total).sub(own).clampLength(0, LATE).add(own)
  }
  /** The path of the hand. It uses the whole time between two contacts to come over the next keys. */
  at(t: number): Guide {
    const result = this.follow(t)
    const next = this.contacts.findIndex((c) => c > t)
    const last = next < 0 ? this.contacts.length - 1 : next - 1
    if (last >= 0) {
      const from = this.between(last)
      const to = next < 0 ? zero : this.between(next)
      const span = next < 0 ? 1 : this.contacts[next] - this.contacts[last]
      result.position.add(from.lerp(to, pace(limit((t - this.contacts[last]) / span))))
    } else if (next === 0) {
      const near = smoother(limit(1 - (this.contacts[0] - t)))
      result.position.addScaledVector(this.between(0), near)
    }
    return result
  }
  private follow(t: number): Guide {
    const i = Math.floor(t * 40)
    const u = t * 40 - i,
      s = 1 - u
    const spline = [s ** 3, 3 * u ** 3 - 6 * u * u + 4, 3 * s ** 3 - 6 * s * s + 4, u ** 3]
    const result: Guide = {
      position: new Vector3(),
      pitch: 0,
      yaw: 0,
      roll: 0,
      leap: 0,
      idle: 0,
      wide: 0,
      tips: digits.map(() => new Vector3()),
    }
    for (let j = 0; j < 8; j++) {
      let weight = 0
      for (let k = Math.max(0, j - 4); k <= Math.min(3, j); k++)
        weight += (spline[k] * [1, 4, 6, 4, 1][j - k]) / 96
      const p = this.knot(i + j - 3)
      result.position.addScaledVector(p.position, weight)
      result.pitch += p.pitch * weight
      result.yaw += p.yaw * weight
      result.roll += p.roll * weight
      result.leap += p.leap * weight
      result.idle += p.idle * weight
      result.wide += p.wide * weight
      p.tips.forEach((tip, f) => result.tips[f].addScaledVector(tip, weight))
    }
    this.turn(result, t)
    return result
  }
  /** In a wide figure the hand turns to the outer keys and back, so the wrist has a shorter way. */
  private turn(guide: Guide, t: number) {
    const { all } = this.part
    let near = 0
    let far = 0
    let nears = 1e-6
    let fars = 1e-6
    for (let i = after(all, t - 1); i < all.length && all[i].time < t + 1; i++) {
      const away = (all[i].time - t) ** 2
      const a = Math.exp(-away / (2 * VISIT ** 2))
      const b = Math.exp(-away / (2 * FIGURE ** 2))
      near += a * all[i].center
      far += b * all[i].center
      nears += a
      fars += b
    }
    // Without a note close by there is nothing to turn to.
    const way = (near / nears - far / fars) * limit(nears)
    const angle = -TURN * Math.tanh((way * TURN_RATE) / TURN)
    const old = guide.position.clone()
    guide.yaw += angle
    guide.position.x += PIVOT * Math.sin(angle)
    for (const tip of guide.tips) tip.sub(old).applyAxisAngle(upAxis, angle).add(guide.position)
  }
}

/** The time that `Touches` plans at once, in seconds. */
const BLOCK = 2
/** The deepest place on a white key, between the black ones. */
const DEEPEST = 100

/**
 * Where each finger presses its key. This needs the learned pose at each note, which can still be
 * on its way for later parts of the piece. Thus the notes are planned shortly before they sound.
 */
class Touches {
  private readonly part: Part
  private readonly mind: Mind
  /** A copy that keeps the first plan, so the order of the blocks does not change the result. */
  private readonly draft: Part
  private readonly scout: Path
  private readonly blocks = new Map<number, number[]>()
  private readonly drafted = new Set<number>()
  private readonly planned = new Set<number>()
  private readonly done = new Set<number>()
  constructor(part: Part, draft: Part, mind: Mind) {
    this.part = part
    this.draft = draft
    this.mind = mind
    this.scout = new Path(draft, mind)
    part.all.forEach((n, i) => {
      const last = Math.floor((Math.max(n.leave, n.release) + 0.5) / BLOCK)
      for (let k = Math.floor(n.down / BLOCK); k <= last; k++) {
        const list = this.blocks.get(k)
        if (list) list.push(i)
        else this.blocks.set(k, [i])
      }
    })
  }
  /** Plan the notes around `t`. */
  at(t: number) {
    for (let k = Math.floor((t - 1) / BLOCK); k <= Math.floor((t + 1) / BLOCK); k++) this.plan(k)
  }
  private plan(block: number) {
    if (this.done.has(block)) return
    this.done.add(block)
    for (let k = block - 1; k <= block + 1; k++) {
      const fresh = (this.blocks.get(k) ?? []).filter((i) => !this.drafted.has(i))
      for (const i of fresh) this.drafted.add(i)
      settle(this.draft, this.mind, fresh.map((i) => this.draft.all[i]))
    }
    for (const i of this.blocks.get(block) ?? []) {
      if (this.planned.has(i)) continue
      this.planned.add(i)
      const n = this.part.all[i]
      const { x, touchZ } = this.draft.all[i]
      n.x = x
      n.touchZ = touchZ
      if (n.dark || n.finger === 1) continue
      const guide = this.scout.at((n.down + Math.min(n.leave, n.down + 0.15)) / 2)
      const root = digits[n.finger - 1].joints[0].clone().applyQuaternion(rotation(guide))
      const depth = AHEAD - guide.position.z - root.z
      if (depth > -touchZ + 4) this.part.place(n, Math.min(DEEPEST, depth))
    }
  }
}

/** How far the bend of a finger follows its own direction, against the axis of the hand. */
const HINGE = 0.85
/** The shortest free thumb, for its length. A thumb in the air does not fold. */
const THUMB_LONG = 0.93
/** How far a thumb that plays close to the hand arches upright. */
const THUMB_ARCH = 0.75
const PINKY_LEAN = 0.06
const RING_LEAN = 0.02
/** The widest angle between two neighbours of which one is free, in radians. */
const GAPS = [
  [1, 2, 0.2],
  [2, 3, 0.17],
  [3, 4, 0.56],
] as const
/** How far each finger follows a neighbour: follower, leader, share. */
const TENDONS = [
  [4, 3, 0.5],
  [3, 4, 0.35],
  [3, 2, 0.3],
  [2, 3, 0.25],
] as const

/**
 * The outer fingers share tendons, so a free one goes along with its neighbour. Without this
 * the little finger stays still in the air while the ring finger plays.
 */
function couple(tips: Tip[], rest: Vector3[]) {
  const moved = tips.map((tip, i) => tip.pos.clone().sub(rest[i]).clampLength(0, 22))
  for (const [i, j, share] of TENDONS) {
    const tip = tips[i]
    if (tip.touch) continue
    const free = (1 - tip.pin) * share
    tip.pos.x += moved[j].x * free * 0.6
    tip.pos.y += moved[j].y * free
    tip.pos.z += moved[j].z * free
  }
}

/** How far each long finger opens to the thumb side and to the outside of the hand, in radians. */
const OPENING = [
  [0, 0],
  [-0.42, 0.2],
  [-0.24, 0.24],
  [-0.14, 0.4],
  [-0.05, 0.75],
] as const
/** The widest angle of an idle thumb from the axis of the hand, in radians. */
const THUMB_OPEN = 0.8
/** The distance of an idle pad from its knuckle, as a share of the length of the finger. */
const CURL = [0.9, 0.78, 0.78, 0.78, 0.8]
/** A finger reaches out of its natural range for a key only this close to the contact, in seconds. */
const STRETCH_TIME = 0.07
/** The same for a key that the hand has already left behind. */
const FLEE = 0.025
/** How far a free pad stays ahead of its knuckle at least, for the length of the finger. */
const FOLD = 0.45

/**
 * Keep the fingers in the air within the range of their joints, and near their neighbours. In a
 * leap the hand closes: no finger stays behind over the old key or runs ahead to the next one.
 * A finger that plays stays on its key, and the others go along with it.
 */
function gather(tips: Tip[], origin: Vector3, roots: Vector3[]) {
  const free = tips.map((tip, i) => {
    if (tip.touch) return 0
    const x = tip.pos.x - origin.x - roots[i].x
    return smoother(limit((tip.away ?? 1) / letGo(Math.abs(x))))
  })
  const axis = Math.atan2(roots[2].x, -roots[2].z)
  const angle = (i: number) => {
    const { pos } = tips[i]
    return Math.atan2(pos.x - origin.x - roots[i].x, origin.z + roots[i].z - pos.z)
  }
  const turn = (i: number, by: number) => {
    const { pos } = tips[i]
    const x = pos.x - origin.x - roots[i].x,
      z = pos.z - origin.z - roots[i].z
    pos.x += x * (Math.cos(by) - 1) - z * Math.sin(by)
    pos.z += x * Math.sin(by) + z * (Math.cos(by) - 1)
  }
  for (let i = 1; i < 5; i++) {
    if (!free[i]) continue
    // A pad below its knuckle would fold the finger to the side.
    const place = tips[i].pos
    const ahead =
      (place.x - origin.x - roots[i].x) * Math.sin(axis) -
      (place.z - origin.z - roots[i].z) * Math.cos(axis)
    const short = Math.max(0, digits[i].reach * FOLD - ahead) * free[i]
    place.x += short * Math.sin(axis)
    place.z -= short * Math.cos(axis)
    const now = angle(i) - axis
    const over = limit(now, OPENING[i][0], OPENING[i][1]) - now
    if (!over) continue
    turn(i, over * free[i])
    // A pad that was far to the side must not come to lie far ahead, where it would pull the hand.
    const { pos } = tips[i]
    const x = pos.x - origin.x - roots[i].x,
      z = pos.z - origin.z - roots[i].z
    const cut = Math.min(1, (digits[i].reach * 0.8) / Math.hypot(x, z)) - 1
    pos.x += x * cut * free[i]
    pos.z += z * cut * free[i]
  }
  for (let i = 0; i < 5; i++) {
    if (!free[i]) continue
    // An idle thumb lies near the hand.
    if (i === 0) {
      turn(0, Math.max(0, axis - THUMB_OPEN - angle(0)) * 0.8 * free[0])
      const { pos } = tips[0]
      const x = pos.x - origin.x - roots[0].x,
        y = pos.y - origin.y - roots[0].y,
        z = pos.z - origin.z - roots[0].z
      const flat = Math.max(1, Math.hypot(x, z))
      const long = Math.sqrt(Math.max(1, (digits[0].reach * THUMB_LONG) ** 2 - y * y))
      const more = limit(long / flat - 1, 0, 0.3) * free[0] ** 2
      // Nor does it stay behind over the old key when the hand moves on.
      const less = Math.min(0, long / flat - 1) * 0.8 * free[0]
      pos.x += x * (more + less)
      pos.z += z * (more + less)
      continue
    }
    // Idle fingers curl. They do not lie straight over the keys.
    const { pos } = tips[i]
    const x = pos.x - origin.x - roots[i].x,
      z = pos.z - origin.z - roots[i].z
    const over = 1 - (digits[i].reach * CURL[i]) / Math.max(1, Math.hypot(x, z))
    if (over <= 0) continue
    pos.x -= x * over * 0.8 * free[i]
    pos.z -= z * over * 0.8 * free[i]
  }
  for (let round = 0; round < 4; round++) {
    for (const [i, j, open] of GAPS) {
      const over = angle(j) - angle(i) - open
      if (over <= 0) continue
      // The little finger reaches far out alone. It does not pull the ring finger along.
      const inner = j === 4 ? 0 : free[i]
      const share = Math.max(1, inner + free[j])
      turn(i, (over * inner) / share)
      turn(j, (-over * free[j]) / share)
    }
  }
}

// Guide the free fingers around a held one. Tip separation alone misses a
// collision with the middle joint when the wrist shifts across the keys.
function trace(i: number, tip: Tip, points: Vector3[], q: Quaternion) {
  const d = digits[i]
  traceDir.subVectors(tip.pos, points[0])
  const distance = traceDir.length()
  if (distance < 0.001) traceDir.set(0, -1, 0)
  else traceDir.divideScalar(distance)
  const flatTip =
    i === 0
      ? 0
      : ease((distance / d.reach - 0.88) / 0.09) * (i === 4 ? Math.max(0.35, tip.pin) : tip.pin)
  if (i === 0) {
    traceUp.copy(thumbHint)
    // A free thumb bends in a plane that stands nearly upright, so its joints flex towards
    // the keys. Tilting that plane back towards the player swings the metacarpal out to the
    // side, and the thumb then points across the keys however the pad is placed.
    const curl = ease((1 - tip.pin) * 3.22)
    traceUp.x += curl * 0.45
    // A thumb that plays close to the hand arches over the key. Bent in the plane of the hint, its
    // end would hook to the side.
    const near = tip.pin * ease((0.97 - distance / d.reach) / 0.12)
    traceUpright.set(0, 1, 0).addScaledVector(traceDir, -traceDir.y)
    if (near > 0 && traceUpright.lengthSq() > 0.01)
      traceUp.normalize().lerp(traceUpright.normalize(), THUMB_ARCH * near)
  } else {
    // Align flexion with the wrist sagittal plane perpendicular to the knuckle axis when reaching forward,
    // preventing abducted fingers from jutting PIP joints sideways into neighbors.
    traceRightAxis.set(1, 0, 0).applyQuaternion(q)
    const sagUp = traceUp.crossVectors(traceRightAxis, traceDir)
    if (sagUp.lengthSq() > 0.01 && sagUp.y > 0.25) {
      sagUp.normalize()
    } else {
      const lat = limit(traceDir.dot(traceRightAxis) * 0.18, -0.08, 0.08)
      traceUp.set(lat, 1, -1.35).applyQuaternion(q)
      traceUp.addScaledVector(traceDir, -traceUp.dot(traceDir)).normalize()
    }
    // The middle and end joints of a finger are hinges. A finger that points to the side bends
    // along its own direction, so it looks straight from above.
    traceUpright.set(0, 1, 0).addScaledVector(traceDir, -traceDir.y)
    const flat = traceUpright.length()
    if (flat > 0.05)
      traceUp.lerp(traceUpright.divideScalar(flat), HINGE * ease((flat - 0.2) / 0.4)).normalize()
    // Curled fingers converge towards the middle of the palm. Lean the plane of the outer two
    // outwards, so the middle joint stands out a little and the tip comes back in.
    if (i > 2) {
      traceUp.addScaledVector(traceRightAxis, i === 4 ? PINKY_LEAN : RING_LEAN)
      traceUp.addScaledVector(traceDir, -traceUp.dot(traceDir)).normalize()
    }
  }
  if (i === 0) traceUp.addScaledVector(traceDir, -traceUp.dot(traceDir)).normalize()
  const bend = flex(d.length, distance, i === 0, flatTip)
  for (let j = 0; j < 3; j++) {
    points[j + 1]
      .copy(points[j])
      .addScaledVector(traceDir, Math.cos(bend[j]) * d.length[j])
      .addScaledVector(traceUp, Math.sin(bend[j]) * d.length[j])
  }
}

function avoid(tips: Tip[], joints: Vector3[][], q: Quaternion, wide = 0) {
  const offsets = digits.map(() => new Vector3())
  const a = new Vector3(),
    b = new Vector3(),
    delta = new Vector3(),
    best = new Vector3()
  const freedom = tips.map((p) => (p.touch || p.pin >= 0.999 ? 0 : ease((1 - p.pin) * 5.6)))
  for (let round = 0; round < 4; round++) {
    let changed = false
    for (let i = 0; i < 5; i++) {
      offsets[i].set(0, 0, 0)
      trace(i, tips[i], joints[i], q)
    }
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 5; j++) {
        const total = freedom[i] + freedom[j]
        if (total < 0.001) continue
        let largest = 0
        for (let s = 2; s <= 6; s++) {
          const u = s >> 1
          a.copy(joints[i][u])
          if (s % 2) a.lerp(joints[i][u + 1], 0.5)
          const ra = (i === 0 ? 10.1 : 8.7) - (s - 2) * 0.36
          for (let r = 2; r <= 6; r++) {
            const v = r >> 1
            b.copy(joints[j][v])
            if (r % 2) b.lerp(joints[j][v + 1], 0.5)
            delta.subVectors(b, a)
            const radius = ra + (j === 4 ? 7.5 : 8.68) - (r - 2) * 0.35
            const dsq = delta.lengthSq()
            if (dsq > radius * radius) continue
            const len = Math.sqrt(dsq)
            if (radius - len <= largest) continue
            largest = radius - len
            if (len < 0.01) delta.set(1, 0, 0)
            best.copy(delta).normalize()
            if (i >= 1 && best.x < 0.32) {
              best.x = 0.32
              best.normalize()
            }
          }
        }
        if (largest < 0.01) continue
        const strength = Math.min(5, largest * 0.79) / Math.max(1, total)
        offsets[i].addScaledVector(best, -strength * freedom[i])
        offsets[j].addScaledVector(best, strength * freedom[j])
        changed = true
      }
    }
    if (!changed) break
    for (let i = 0; i < 5; i++) {
      const p = tips[i].pos,
        o = offsets[i]
      if (o.lengthSq() < 0.0001) continue
      const ground = mix(digits[i].radius + 1, 21.8, ease((-p.z - 41) / 17))
      if (o.y < 0) o.y = Math.max(o.y, Math.min(0, ground - p.y))
      if (o.z < 0 && p.y < ground + 2) o.z *= ease((p.z + 57) / 16)
      p.add(o)
    }
    enforceNonCrossing(tips, wide, 2)
  }
  for (let i = 0; i < 5; i++) trace(i, tips[i], joints[i], q)
}

function rotation(w: Pick<Guide, 'pitch' | 'yaw' | 'roll'>, out = new Quaternion()) {
  return out.setFromEuler(rotEuler.set(w.pitch, w.yaw, w.roll, 'YXZ'))
}

/** How far a pad on a key lies ahead of its knuckle at least, in millimetres. */
const AHEAD = 40
/** The longest way that the hand goes back for this. */
const BACK = 30

/** Bring the hand over keys that lie to the side of the range of their fingers. */
function sidle(origin: Vector3, roots: Vector3[], tips: Tip[]) {
  const axis = Math.atan2(roots[2].x, -roots[2].z)
  for (let round = 0; round < 6; round++) {
    let move = 0
    let total = 0
    for (let i = 1; i < 5; i++) {
      const tip = tips[i]
      const weight = tip.touch ? 1 : tip.pin ** 6
      if (weight < 0.01) continue
      const x = tip.pos.x - origin.x - roots[i].x
      const ahead = Math.max(25, origin.z + roots[i].z - tip.pos.z)
      const low = ahead * Math.tan(Math.max(-1.1, axis + OPENING[i][0] - 0.05))
      const high = ahead * Math.tan(Math.min(1.1, axis + OPENING[i][1] + 0.05))
      const over = x - limit(x, low, high)
      if (over) move += over * weight
      total += weight
    }
    if (Math.abs(move) < 0.1) break
    origin.x += move / Math.max(1, total)
  }
  // A key behind the knuckle would fold its finger under the hand. Take the hand back.
  let back = 0
  for (let i = 1; i < 5; i++) {
    const tip = tips[i]
    if (tip.touch) back = Math.max(back, AHEAD - (origin.z + roots[i].z - tip.pos.z))
  }
  back = Math.min(BACK, back)
  // It must not lose the other keys that it holds.
  for (let i = 0; i < 5 && back > 0; i++) {
    if (!tips[i].touch) continue
    const x = tips[i].pos.x - origin.x - roots[i].x
    const y = digits[i].radius - origin.y - roots[i].y
    const room = (digits[i].reach * 0.88) ** 2 - x * x - y * y
    back = Math.min(back, Math.sqrt(Math.max(0, room)) - (origin.z + roots[i].z - tips[i].pos.z))
  }
  if (back > 0) origin.z += back
}

function reach(origin: Vector3, roots: Vector3[], tips: Tip[]) {
  // Project the active knuckles onto the reachable side of each contact.
  for (let round = 0; round < 8; round++) {
    for (let j = 0; j < 5; j++) {
      const i = round % 2 === 0 ? j : 4 - j
      const tip = tips[i]
      if (tip.pin < 0.45 || (round > 3 && !tip.touch)) continue
      reachDelta.subVectors(tip.pos, roots[i]).sub(origin)
      const n = reachDelta.length()
      const d = digits[i].reach
      if (n < 0.01) continue
      const near = i === 0 ? 0.684 : 0.49
      const over = n - limit(n, d * near, d * 0.993)
      if (Math.abs(over) > 0.0) {
        if (over < 0) {
          reachDelta.y *= 0.35
          // Never push a cramped wrist deeper into the keyboard (-Z); back it out (+Z) instead.
          if (reachDelta.z > 0) reachDelta.z = -reachDelta.z * 0.5
        }
        origin.addScaledVector(reachDelta, (tip.pin ** 8 * over) / n)
        origin.y = Math.max(origin.y, 33.2)
      }
    }
  }
}

function avoidHands(
  leftOrigin: Vector3,
  leftTips: Tip[],
  leftJoints: Vector3[][],
  leftRot: Quaternion,
  rightOrigin: Vector3,
  rightTips: Tip[],
  rightJoints: Vector3[][],
  rightRot: Quaternion,
) {
  // Skip when hands are far apart horizontally or in depth.
  const wristGap = rightOrigin.x + leftOrigin.x
  if (wristGap > 240) return
  if (Math.abs(leftOrigin.z - rightOrigin.z) > 190) return
  if (Math.abs(leftOrigin.y - rightOrigin.y) > 120) return

  const freeL = leftTips.map((p) => (p.touch || p.pin >= 0.999 ? 0 : ease((1 - p.pin) * 4.5)))
  const freeR = rightTips.map((p) => (p.touch || p.pin >= 0.999 ? 0 : ease((1 - p.pin) * 4.5)))
  const anyFree = freeL.some((v) => v > 0.001) || freeR.some((v) => v > 0.001)
  if (!anyFree) return

  const offL = digits.map(() => new Vector3())
  const offR = digits.map(() => new Vector3())
  const a = new Vector3()
  const b = new Vector3()
  const delta = new Vector3()
  const dir = new Vector3()
  const palmL = [new Vector3(), new Vector3()]
  const palmR = [new Vector3(), new Vector3()]
  const normalOrder = wristGap > 20

  for (let round = 0; round < 4; round++) {
    let changed = false
    for (let i = 0; i < 5; i++) {
      offL[i].set(0, 0, 0)
      offR[i].set(0, 0, 0)
      trace(i, leftTips[i], leftJoints[i], leftRot)
      trace(i, rightTips[i], rightJoints[i], rightRot)
    }
    // Palm / thenar anchor spheres in world coordinates (left X mirrored).
    palmL[0].copy(leftOrigin).lerp(leftJoints[0][0], 0.55)
    palmL[0].x = -palmL[0].x
    palmL[1].copy(leftOrigin).lerp(leftJoints[1][0], 0.55)
    palmL[1].x = -palmL[1].x
    palmR[0].copy(rightOrigin).lerp(rightJoints[0][0], 0.55)
    palmR[1].copy(rightOrigin).lerp(rightJoints[1][0], 0.55)

    // 1. Finger-to-finger spheres across the two hands.
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        const total = freeL[i] + freeR[j]
        if (total < 0.001) continue
        let largest = 0
        for (let s = 1; s <= 6; s++) {
          const u = s >> 1
          a.copy(leftJoints[i][u])
          if (s % 2) a.lerp(leftJoints[i][u + 1], 0.5)
          a.x = -a.x // world space
          const ra = (i === 0 ? 12.2 : 9.4) - (s - 1) * 0.35
          for (let r = 1; r <= 6; r++) {
            const v = r >> 1
            b.copy(rightJoints[j][v])
            if (r % 2) b.lerp(rightJoints[j][v + 1], 0.5)
            const rb = (j === 0 ? 12.2 : 9.4) - (r - 1) * 0.35
            delta.subVectors(b, a)
            const radius = ra + rb + 2.5
            const dsq = delta.lengthSq()
            if (dsq > radius * radius) continue
            const len = Math.sqrt(dsq)
            if (radius - len <= largest) continue
            largest = radius - len
            if (normalOrder) {
              // Always separate outward away from the midline (left -> -X world, right -> +X world)
              // even if free thumbs slightly crossed before avoidance ran.
              dir
                .set(
                  Math.max(0.75, delta.x / Math.max(len, 1)),
                  (delta.y / Math.max(len, 1)) * 0.45,
                  (delta.z / Math.max(len, 1)) * 0.25,
                )
                .normalize()
            } else {
              // Crossed wrists: separate vertically with gentle lateral relief.
              const signY = leftOrigin.y >= rightOrigin.y ? -1 : 1
              dir
                .set(
                  (delta.x / Math.max(len, 1)) * 0.25,
                  signY * 0.92,
                  (delta.z / Math.max(len, 1)) * 0.25,
                )
                .normalize()
            }
          }
        }
        if (largest < 0.05) continue
        const strength = Math.min(10, largest * 0.85) / Math.max(0.6, total)
        // Convert world push (-dir for left, +dir for right) into each hand's local frame.
        if (freeL[i] > 0.001) {
          const w = strength * freeL[i]
          offL[i].x += dir.x * w
          offL[i].y += Math.max(-dir.y * w, normalOrder ? 0.18 * w : -dir.y * w)
          offL[i].z += i === 0 ? Math.max(-dir.z * w, 0.22 * w) : -dir.z * w
        }
        if (freeR[j] > 0.001) {
          const w = strength * freeR[j]
          offR[j].x += dir.x * w
          offR[j].y += Math.max(dir.y * w, normalOrder ? 0.18 * w : dir.y * w)
          offR[j].z += j === 0 ? Math.max(dir.z * w, 0.22 * w) : dir.z * w
        }
        changed = true
      }
    }

    // 2. Free fingers against the other hand's medial palm / thenar eminence.
    for (let i = 0; i < 5; i++) {
      if (freeL[i] > 0.001) {
        for (let s = 2; s <= 6; s++) {
          const u = s >> 1
          a.copy(leftJoints[i][u])
          if (s % 2) a.lerp(leftJoints[i][u + 1], 0.5)
          a.x = -a.x
          for (const palm of palmR) {
            delta.subVectors(a, palm)
            const radius = (i === 0 ? 11.5 : 9.0) + 21.0
            const dsq = delta.lengthSq()
            if (dsq >= radius * radius) continue
            const len = Math.sqrt(dsq)
            const pen = Math.min(10, (radius - len) * 0.8) * freeL[i]
            dir
              .set(
                normalOrder ? -0.75 : (delta.x / Math.max(len, 1)) * 0.3,
                Math.max(0.55, delta.y / Math.max(len, 1)),
                Math.max(0.15, delta.z / Math.max(len, 1)),
              )
              .normalize()
            offL[i].x += -dir.x * pen
            offL[i].y += dir.y * pen
            offL[i].z += dir.z * pen
            changed = true
          }
        }
      }
      if (freeR[i] > 0.001) {
        for (let s = 2; s <= 6; s++) {
          const u = s >> 1
          b.copy(rightJoints[i][u])
          if (s % 2) b.lerp(rightJoints[i][u + 1], 0.5)
          for (const palm of palmL) {
            delta.subVectors(b, palm)
            const radius = (i === 0 ? 11.5 : 9.0) + 21.0
            const dsq = delta.lengthSq()
            if (dsq >= radius * radius) continue
            const len = Math.sqrt(dsq)
            const pen = Math.min(10, (radius - len) * 0.8) * freeR[i]
            dir
              .set(
                normalOrder ? 0.75 : (delta.x / Math.max(len, 1)) * 0.3,
                Math.max(0.55, delta.y / Math.max(len, 1)),
                Math.max(0.15, delta.z / Math.max(len, 1)),
              )
              .normalize()
            offR[i].x += dir.x * pen
            offR[i].y += dir.y * pen
            offR[i].z += dir.z * pen
            changed = true
          }
        }
      }
    }

    if (!changed) break
    for (let i = 0; i < 5; i++) {
      for (const [tip, o] of [
        [leftTips[i], offL[i]],
        [rightTips[i], offR[i]],
      ] as const) {
        if (o.lengthSq() < 0.0001) continue
        const p = tip.pos
        const ground = mix(digits[i].radius + 1, 21.8, ease((-p.z - 41) / 17))
        if (o.y < 0) o.y = Math.max(o.y, Math.min(0, ground - p.y))
        if (o.z < 0 && p.y < ground + 2) o.z *= ease((p.z + 57) / 16)
        p.add(o)
      }
    }
    enforceNonCrossing(leftTips, 0, 2)
    enforceNonCrossing(rightTips, 0, 2)
  }
}

interface Targets {
  origin: Vector3
  pads: Vector3[]
}

/** The largest share of its reach that a free finger keeps between knuckle and pad. */
const FREE_REACH = 0.975

function clampFreeReach(tips: Tip[], origin: Vector3, roots: Vector3[], wide: number) {
  for (let i = 1; i <= 3; ++i) {
    const tip = tips[i]
    if (tip.touch || tip.pin >= 0.25) continue
    const startX = origin.x + roots[i].x
    const startY = origin.y + roots[i].y
    const startZ = origin.z + roots[i].z
    const d = digits[i]
    const maxLat = d.reach * 0.78
    const dx = tip.pos.x - startX
    if (Math.abs(dx) > maxLat) {
      const targetX = startX + Math.sign(dx) * maxLat
      const minX = tips[i - 1].pos.x + 15.2
      const maxX = tips[i + 1].pos.x - 15.2
      if (minX <= maxX) tip.pos.x = limit(targetX, minX, maxX)
    }
    const maxLen = d.reach * FREE_REACH
    const curDx = tip.pos.x - startX
    const curDy = tip.pos.y - startY
    const curDz = tip.pos.z - startZ
    const curLen = Math.hypot(curDx, curDy, curDz)
    if (curLen > maxLen) {
      const blend = 1 - tip.pin / 0.25
      const targetLen = mix(curLen, maxLen, blend)
      const remainSq = Math.max(0.06 * targetLen * targetLen, targetLen * targetLen - curDx * curDx)
      const yzLen = Math.hypot(curDy, curDz)
      if (yzLen > 0.01) {
        const s = Math.min(1, Math.sqrt(remainSq) / yzLen)
        tip.pos.y = startY + curDy * s
        tip.pos.z = startZ + curDz * s
      }
      const total = Math.hypot(tip.pos.x - startX, tip.pos.y - startY, tip.pos.z - startZ)
      if (total > targetLen) {
        const u = targetLen / total
        tip.pos.x = startX + (tip.pos.x - startX) * u
        tip.pos.y = startY + (tip.pos.y - startY) * u
        tip.pos.z = startZ + (tip.pos.z - startZ) * u
      }
    }
  }
  enforceNonCrossing(tips, wide, 1)
}

function intentPair(
  t: number,
  leftPart: Part,
  leftWrist: Guide,
  rightPart: Part,
  rightWrist: Guide,
): [Targets, Targets] {
  const build = (part: Part, wrist: Guide) => {
    const q = rotation(wrist)
    const origin = wrist.position.clone()
    const pads = place(wrist.tips, origin, q)
    const tips = digits.map((_, i) => goal(t, part, i, wrist, pads[i]))
    couple(tips, pads)
    const roots = digits.map((d) => d.joints[0].clone().applyQuaternion(q))
    const joints = digits.map((d) => d.joints.map(() => new Vector3()))
    const before = origin.clone()
    gather(tips, origin, roots)
    reach(origin, roots, tips)
    const shift = before.subVectors(origin, before)
    for (let i = 0; i < 5; i++) {
      const tip = tips[i]
      if (tip.touch) continue
      tip.pos.addScaledVector(shift, 1 - tip.pin)
      // A free pad stays above the keys.
      const floor = mix(digits[i].radius + 3, 24, ease((-tip.pos.z - 43) / 12))
      tip.pos.y = Math.max(tip.pos.y, mix(tip.pos.y, floor, ease((1 - tip.pin) * 5)))
    }
    gather(tips, origin, roots)
    enforceNonCrossing(tips, wrist.wide, 3)
    clampFreeReach(tips, origin, roots, wrist.wide)
    for (let i = 0; i < 5; i++) joints[i][0].copy(origin).add(roots[i])
    avoid(tips, joints, q, wrist.wide)
    return { origin, tips, joints, rot: q }
  }

  const l = build(leftPart, leftWrist)
  const r = build(rightPart, rightWrist)
  avoidHands(l.origin, l.tips, l.joints, l.rot, r.origin, r.tips, r.joints, r.rot)
  return [
    { origin: l.origin, pads: l.tips.map((p) => p.pos) },
    { origin: r.origin, pads: r.tips.map((p) => p.pos) },
  ]
}

// A fixed sampling grid makes a seek, a slow replay and an export agree.
// Filter the proposed positions before solving the joints. Never average
// a bone matrix or a key contact with a neighbouring frame.
class Gesture {
  private cache = new Map<number, Targets[]>()
  private readonly evaluate: (t: number) => Targets[]
  constructor(evaluate: (t: number) => Targets[]) {
    this.evaluate = evaluate
  }
  at(t: number) {
    const center = t * 50
    const first = Math.floor(center) - 5
    const result = [0, 1].map(() => ({
      origin: new Vector3(),
      pads: digits.map(() => new Vector3()),
    }))
    let total = 0
    for (let i = first; i < first + 12; i++) {
      let pose = this.cache.get(i)
      if (!pose) {
        pose = this.evaluate(i / 50)
        if (this.cache.size >= 96) this.cache.delete(this.cache.keys().next().value!)
        this.cache.set(i, pose)
      }
      const weight = Math.exp(-(((i - center) / 1.99) ** 2))
      total += weight
      for (let k = 0; k < 2; k++) {
        const sample = pose[k]
        const out = result[k]
        out.origin.addScaledVector(sample.origin, weight)
        for (let f = 0; f < 5; f++) out.pads[f].addScaledVector(sample.pads[f], weight)
      }
    }
    for (const out of result) {
      out.origin.divideScalar(total)
      for (const p of out.pads) p.divideScalar(total)
    }
    return result
  }
}

/** The side bend of the wrist, in radians: free up to `EASY`, then ever stiffer up to `STIFF`. */
const EASY = 0.12
const STIFF = 0.36
function comfort(bend: number) {
  const over = Math.abs(bend) - EASY
  if (over <= 0) return bend
  const room = STIFF - EASY
  return Math.sign(bend) * (EASY + room * Math.tanh(over / room))
}

/** How far the wrist rises before the loudest attack, and how far it sinks after it, in mm. */
const RISE = 13
const SINK = 6

/**
 * The weight of the arm. A loud attack falls from higher and sinks deeper into the keys, a soft
 * one comes from close by. In a fast passage there is no time for it, and the fingers do the work.
 */
class Weight {
  /** The time, the room before, the room after and the force of each attack. */
  private readonly attacks: [number, number, number, number][] = []
  constructor(notes: Strike[]) {
    const sorted = [...notes].sort((a, b) => a.time - b.time)
    for (const n of sorted) {
      const force = smoother(limit((n.velocity - 0.16) / 0.5))
      const last = this.attacks.at(-1)
      // The notes of a chord make one attack.
      if (last && n.time - last[0] < 0.06) last[3] = Math.max(last[3], force)
      else this.attacks.push([n.time, Infinity, Infinity, force])
    }
    for (let i = 1; i < this.attacks.length; i++) {
      const gap = this.attacks[i][0] - this.attacks[i - 1][0]
      this.attacks[i][1] = this.attacks[i - 1][2] = gap
    }
  }
  at(t: number) {
    let l = 0
    let r = this.attacks.length
    while (l < r) {
      const m = (l + r) >> 1
      if (this.attacks[m][0] > t) r = m
      else l = m + 1
    }
    let height = 0
    const next = this.attacks[l]
    if (next) {
      const time = Math.min(0.42, next[1] * 0.6)
      const x = (next[0] - t) / time
      if (x < 1) height += RISE * next[3] * ease((next[1] - 0.16) / 0.4) * Math.sin(Math.PI * x) ** 2
    }
    const last = this.attacks[l - 1]
    if (last) {
      const time = Math.min(0.36, last[2] * 0.4)
      const x = (t - last[0]) / time
      if (x < 1) height -= SINK * last[3] * ease((last[2] - 0.16) / 0.4) * Math.sin(Math.PI * x) ** 2
    }
    return height
  }
}
const weights = new WeakMap<Part, Weight>()
function weigh(part: Part, t: number) {
  let weight = weights.get(part)
  if (!weight) weights.set(part, (weight = new Weight(part.all)))
  return weight.at(t)
}

/** Wrist to elbow, in millimetres. */
const FOREARM = 266

export class HandPose {
  readonly bones = Array.from({ length: 17 }, () => new Matrix4())
  readonly pads = Array.from({ length: 5 }, () => new Vector3())
  readonly handJoints = digits.map((d) => d.joints.map(() => new Vector3()))
  readonly origin = new Vector3()
  readonly elbow = new Vector3()
  tips: Tip[] = []
  readonly rot = new Quaternion()
  readonly armRotation = new Quaternion()

  prepare(t: number, part: Part, wrist: Guide, path: Targets) {
    const q = rotation(wrist, this.rot)
    const origin = this.origin.copy(path.origin)
    const tips = (this.tips = digits.map((_, i) => goal(t, part, i, wrist, path.pads[i])))
    const height = weigh(part, t)
    origin.y += height
    for (const tip of tips) if (!tip.touch) tip.pos.y += height * (1 - tip.pin)
    const roots = digits.map((d) => d.joints[0].clone().applyQuaternion(q))
    gather(tips, origin, roots)
    for (let i = 0; i < 5; i++) {
      const tip = tips[i]
      if (tip.pin === 1) continue
      const free = ease((1 - tip.pin) * 9)
      const p = tip.pos
      if (tip.event && !tip.event.dark && i > 0) {
        // Lift clear of the raised keys before moving deeper into the action.
        const edge = Math.min(0, p.z - tip.event.touchZ)
        p.z -= edge * 0.48 * (1 - ease((p.y - 8) / 19)) * ease(tip.pin * 2.2)
      }
      const black = ease((-p.z - 42) / 14)
      const floor = mix(digits[i].radius + 1, 21.9, black)
      p.y = Math.max(p.y, mix(p.y, floor, free))
    }
    enforceNonCrossing(tips, wrist.wide, 3)
    reach(origin, roots, tips)
    gather(tips, origin, roots)
    for (let i = 0; i < 5; i++) this.handJoints[i][0].copy(origin).add(roots[i])
    avoid(tips, this.handJoints, q, wrist.wide)
    clampFreeReach(tips, origin, roots, wrist.wide)
    for (let i = 0; i < 5; i++) trace(i, tips[i], this.handJoints[i], q)
  }

  finalize(t: number, part: Part, lean: number, rest: number) {
    const q = this.rot
    const side = part.side
    const origin = this.origin
    const tips = this.tips
    boneMatrix(this.bones[0], zero, origin, q)
    for (let i = 0; i < digits.length; i++) {
      const d = digits[i]
      const points = this.handJoints[i]
      const tip = tips[i]
      const weight = tip.event ? ease((tip.pin - 0.73) / 0.27) : 0
      const goalY = tip.pos.y
      const count = weight > 0 ? 3 : 1
      for (let pass = 0; pass < count; pass++) {
        trace(i, tip, points, q)
        finalRot.copy(q)
        for (let j = 0; j < 3; j++) {
          finalPath.subVectors(points[j + 1], points[j]).normalize()
          finalLocal.copy(d.dirs[j]).applyQuaternion(finalRot)
          finalRot.premultiply(finalStep.setFromUnitVectors(finalLocal, finalPath)).normalize()
          boneMatrix(this.bones[1 + i * 3 + j], d.joints[j], points[j], finalRot)
        }
        if (pass < count - 1) {
          const height = support(i, this.bones[i * 3 + 3], tip.event!, t)
          tip.pos.y = goalY + (height - d.radius - 0.074) * weight
        }
      }
      this.pads[i].copy(points[3])
    }
    // Overlap vertical lap descent smoothly with horizontal pull-back once clear of key fronts.
    if (rest > 0.38) {
      const amount = (origin.y + 86) * smoother((rest - 0.38) / 0.62)
      origin.y -= amount
      for (const points of this.handJoints) for (const p of points) p.y -= amount
      for (const p of this.pads) p.y -= amount
      for (const tip of tips) tip.pos.y -= amount
      for (let i = 0; i < 16; i++) this.bones[i].elements[13] -= amount
    }
    // The forearm comes in from outside. Near the middle of the keyboard the elbow sits about
    // 100 mm wider than the wrist, so the forearm runs out at 15 to 22 degrees and the
    // wrist bends to keep the hand square to the keys. As the hand reaches out, the elbow falls
    // in line behind it. The elbow hangs a little below the level of the keys.
    const outside = limit(132 - 0.3 * origin.x + 0.4 * lean * side, -40, 140)
    // A wrist bends little to the side. When the hand turns further, the forearm goes along.
    const knuckle = this.handJoints[2][0]
    const hand = Math.atan2(knuckle.x - origin.x, origin.z - knuckle.z)
    const bend = hand + Math.asin(outside / FOREARM)
    const elbowX = origin.x + FOREARM * Math.sin(comfort(bend) - hand)
    const elbowY = 10 + (origin.y - 53) * 0.37 + 4.1 * Math.sin(t * 1.52 + side)
    const dx = origin.x - elbowX
    const dy = origin.y - elbowY
    this.elbow.set(
      elbowX,
      elbowY,
      origin.z + Math.sqrt(Math.max(8600, FOREARM * FOREARM - dx * dx - dy * dy)),
    )
    finalArmDir.subVectors(this.elbow, origin).normalize()
    this.armRotation.setFromUnitVectors(armAxis, finalArmDir)
    boneMatrix(this.bones[16], zero, origin, this.armRotation)
  }

  solve(t: number, part: Part, wrist: Guide, path: Targets, lean: number, rest: number) {
    this.prepare(t, part, wrist, path)
    this.finalize(t, part, lean, rest)
  }
}

/** The longest time in which the hand gives up the offset that a key gave it, in seconds. */
const CARRY = 0.25

/**
 * A key in use holds the hand away from its smooth path. This class carries that offset through
 * the time without a key. Otherwise the hand would jump back at the moment it lets go.
 */
class Carry {
  private readonly offset: (t: number) => Vector3
  /** The times from the first key to the last one that the hand holds without a break. */
  private readonly holds: [number, number][] = []
  private readonly edges = new Map<number, Vector3>()
  constructor(part: Part, offset: (t: number) => Vector3) {
    this.offset = offset
    const notes = [...part.all].sort((a, b) => a.down - b.down)
    for (const n of notes) {
      const last = this.holds.at(-1)
      if (last && n.down <= last[1]) last[1] = Math.max(last[1], n.leave)
      else this.holds.push([n.down, n.leave])
    }
  }
  private edge(t: number) {
    let result = this.edges.get(t)
    if (!result) {
      if (this.edges.size >= 32) this.edges.delete(this.edges.keys().next().value!)
      result = this.offset(t)
      this.edges.set(t, result)
    }
    return result
  }
  at(t: number) {
    let l = 0
    let r = this.holds.length
    while (l < r) {
      const m = (l + r) >> 1
      if (this.holds[m][0] > t) r = m
      else l = m + 1
    }
    const last = this.holds[l - 1]
    const next = this.holds[l]
    if (last && t <= last[1]) return this.offset(t)
    const gap = last && next ? next[0] - last[1] : Infinity
    const time = Math.min(CARRY, gap)
    const result = new Vector3()
    if (last && t - last[1] < time)
      result.addScaledVector(this.edge(last[1]), 1 - pace((t - last[1]) / time))
    if (next && next[0] - t < time)
      result.addScaledVector(this.edge(next[0]), 1 - pace((next[0] - t) / time))
    return result
  }
}

function withdraw(hand: Guide, rest: number) {
  if (rest <= 0) return
  const p = hand.position
  const s = smoother(rest)
  p.x = mix(p.x, 133, s)
  p.z = mix(p.z, 355, smoother(limit(rest * 1.22)))
  p.y = mix(p.y, 58, s) + 14 * Math.sin(rest * Math.PI)
  hand.pitch = mix(hand.pitch, -0.086, s)
  hand.yaw = mix(hand.yaw, 0.153, s)
  hand.roll = mix(hand.roll, -0.132, s)
  hand.leap *= 1 - s
}

export interface HandSnapshot {
  origin: Vector3
  elbow: Vector3
  rot: Quaternion
  boneRots: Quaternion[]
}

export interface PoseSnapshot {
  lean: number
  left: HandSnapshot
  right: HandSnapshot
}

function createHandSnapshot(): HandSnapshot {
  return {
    origin: new Vector3(),
    elbow: new Vector3(),
    rot: new Quaternion(),
    boneRots: Array.from({ length: 17 }, () => new Quaternion()),
  }
}

export function createPoseSnapshot(): PoseSnapshot {
  return {
    lean: 0,
    left: createHandSnapshot(),
    right: createHandSnapshot(),
  }
}

function captureHandInto(hand: HandPose, target: HandSnapshot) {
  target.origin.copy(hand.origin)
  target.elbow.copy(hand.elbow)
  target.rot.copy(hand.rot)
  for (let i = 0; i < hand.bones.length; i++) {
    target.boneRots[i].setFromRotationMatrix(hand.bones[i])
  }
}

function copyHandSnapshot(source: HandSnapshot, target: HandSnapshot) {
  target.origin.copy(source.origin)
  target.elbow.copy(source.elbow)
  target.rot.copy(source.rot)
  for (let i = 0; i < source.boneRots.length; i++) {
    target.boneRots[i].copy(source.boneRots[i])
  }
}

export function clonePoseSnapshot(source: PoseSnapshot): PoseSnapshot {
  const copy = createPoseSnapshot()
  copy.lean = source.lean
  copyHandSnapshot(source.left, copy.left)
  copyHandSnapshot(source.right, copy.right)
  return copy
}

function captureHand(hand: HandPose): HandSnapshot {
  const snapshot = createHandSnapshot()
  captureHandInto(hand, snapshot)
  return snapshot
}

const blendQuat = new Quaternion()
const blendDir = new Vector3()
const blendArmDir = new Vector3()

function blendHandPose(hand: HandPose, from: HandSnapshot, alpha: number) {
  const s = ease(alpha)
  const dist = from.origin.distanceTo(hand.origin)
  // Lift hands gently when gliding across keys so fingers clear the black keys naturally.
  const onKeys = from.origin.z < 240 || hand.origin.z < 240
  const lift = onKeys ? Math.min(24, dist * 0.085) * Math.sin(s * Math.PI) : 0

  hand.origin.lerpVectors(from.origin, hand.origin, s)
  hand.origin.y += lift
  hand.elbow.lerpVectors(from.elbow, hand.elbow, s)
  hand.elbow.y += lift * 0.45
  // `slerpQuaternions` writes its first input to the target. The target must not be an input.
  hand.rot.slerp(from.rot, 1 - s).normalize()
  boneMatrix(hand.bones[0], zero, hand.origin, hand.rot)

  for (let i = 0; i < digits.length; i++) {
    const d = digits[i]
    const points = hand.handJoints[i]
    points[0].copy(d.joints[0]).applyQuaternion(hand.rot).add(hand.origin)
    for (let j = 0; j < 3; j++) {
      const idx = 1 + i * 3 + j
      blendQuat.setFromRotationMatrix(hand.bones[idx])
      blendQuat.slerp(from.boneRots[idx], 1 - s).normalize()
      boneMatrix(hand.bones[idx], d.joints[j], points[j], blendQuat)
      blendDir.copy(d.dirs[j]).applyQuaternion(blendQuat).multiplyScalar(d.length[j])
      points[j + 1].copy(points[j]).add(blendDir)
    }
    hand.pads[i].copy(points[3])
  }

  blendArmDir.subVectors(hand.elbow, hand.origin).normalize()
  hand.armRotation.setFromUnitVectors(armAxis, blendArmDir)
  boneMatrix(hand.bones[16], zero, hand.origin, hand.armRotation)
}

export class Performer {
  readonly left = new HandPose()
  readonly right = new HandPose()
  readonly parts: [Part, Part]
  private readonly paths: Path[]
  private readonly gesture: Gesture
  private readonly carries: Carry[]
  private readonly probe = new HandPose()
  private readonly flights: Flight[][]
  private readonly touches: Touches[]
  private readonly sway = new Map<number, number>()
  lean = 0
  /**
   * `onKeys` starts the hands at the first notes, for a new score while the hands play.
   * `thoughts` come from `think` for the same notes. Without them, this constructor is slow.
   * `stay` keeps both hands over the keys, however long the next note takes.
   */
  constructor(notes: Strike[], onKeys = false, thoughts?: Thoughts, stay = false) {
    this.parts = [new Part(notes, 'left', onKeys), new Part(notes, 'right', onKeys)]
    for (const part of this.parts) part.stay = stay
    const mind = new Mind(this.parts, thoughts)
    this.touches = this.parts.map((part, k) => {
      const draft = new Part(notes.map((n) => ({ ...n })), k ? 'right' : 'left', onKeys)
      release(part)
      release(draft)
      return new Touches(part, draft, mind)
    })
    this.paths = this.parts.map((p) => new Path(p, mind))
    this.flights = this.parts.map(flights)
    join(this.flights[0], this.flights[1])
    this.gesture = new Gesture((t) => {
      const { l, r } = this.guides(t)
      return intentPair(t, this.parts[0], l, this.parts[1], r)
    })
    this.carries = this.parts.map(
      (part, k) =>
        new Carry(part, (t) => {
          const { l, r } = this.guides(t)
          const path = this.gesture.at(t)[k]
          const origin = path.origin.clone()
          this.probe.prepare(t, part, k ? r : l, path)
          return this.probe.origin.clone().sub(origin)
        }),
    )
  }
  private guides(t: number) {
    const [a, b] = this.parts
    for (const touches of this.touches) touches.at(t)
    const l = this.paths[0].at(t),
      r = this.paths[1].at(t)
    const toLap = [a.rest(t), b.rest(t)]
    const rise = this.flights.map((list) => lift(list, t))
    for (const [k, wrist] of [l, r].entries()) {
      const up = rise[k] + BODY * Math.max(0, rise[1 - k] - rise[k])
      wrist.position.y += up
      // The wrist leads and the fingers hang from it.
      wrist.pitch -= 0.003 * up
      wrist.leap += 1.6 * Math.max(0, rise[k])
    }
    withdraw(l, toLap[0])
    withdraw(r, toLap[1])

    // Keep both hands clear whenever both are above the lap (including during approach/withdrawal).
    const onKeys = (1 - ease((toLap[0] - 0.45) / 0.35)) * (1 - ease((toLap[1] - 0.45) / 0.35))
    const zNear = 1 - ease((Math.abs(l.position.z - r.position.z) - 85) / 95)
    const distance = l.position.x + r.position.x
    if (onKeys > 0.001 && zNear > 0.001 && distance < 138) {
      const lEng = (1 - l.idle) * (1 - toLap[0])
      const rEng = (1 - r.idle) * (1 - toLap[1])
      // Weight lateral yielding toward whichever hand is less engaged on the keys.
      const lShare = 0.5 + 0.32 * Math.tanh((rEng - lEng) * 2.5)
      const rShare = 1 - lShare
      const push = limit((138 - distance) * onKeys * zNear, 0, 72)
      l.position.x += push * lShare
      r.position.x += push * rShare
      l.yaw -= push * lShare * 0.0024
      r.yaw -= push * rShare * 0.0024

      // When hands still overlap or cross closely, arch the less-engaged hand smoothly over
      // the active hand's actual height (with a slight pull-back if unengaged) so thumbs and palms never clip.
      const crossDepth = ease((118 - distance) / 68) * onKeys * zNear
      if (crossDepth > 0.001) {
        const bias = rEng - lEng + 0.18 + limit((l.position.y - r.position.y) * 0.012, -0.12, 0.12)
        const lOver = 0.5 + 0.5 * Math.tanh(bias * 4.5)
        const rOver = 1 - lOver
        const needL = Math.max(0, r.position.y + 44 - l.position.y) * crossDepth
        const needR = Math.max(0, l.position.y + 44 - r.position.y) * crossDepth
        l.position.y += needL * lOver
        r.position.y += needR * rOver
        l.position.z += crossDepth * 26 * lOver * (1 - lEng)
        r.position.z += crossDepth * 26 * rOver * (1 - rEng)
      }
    }
    return { l, r, toLap }
  }
  at(t: number) {
    const [a, b] = this.parts
    const { l, r, toLap } = this.guides(t)
    const path = this.gesture.at(t)
    // Average the phrase so that short wrist movements leave the shoulders stable.
    let body = 0,
      weight = 0
    const phase = t * 6 + 0.56
    for (let k = Math.floor(phase) - 5; k <= Math.floor(phase) + 6; k++) {
      let position = this.sway.get(k)
      if (position === undefined) {
        if (this.sway.size >= 50) this.sway.delete(this.sway.keys().next().value!)
        const x = (part: Part) => mix(part.phrase(k / 6).position.x, 133, part.rest(k / 6))
        position = limit((x(b) - x(a)) * 0.32, -154, 154)
        this.sway.set(k, position)
      }
      const w = Math.exp(-(((k - phase) / 2.07) ** 2))
      body += position * w
      weight += w
    }
    this.lean = body / weight + 5 * Math.sin(t * 1.43)
    for (const [k, target] of path.entries()) {
      const offset = this.carries[k].at(t)
      target.origin.add(offset)
      for (const pad of target.pads) pad.add(offset)
    }
    this.left.prepare(t, a, l, path[0])
    this.right.prepare(t, b, r, path[1])
    avoidHands(
      this.left.origin,
      this.left.tips,
      this.left.handJoints,
      this.left.rot,
      this.right.origin,
      this.right.tips,
      this.right.handJoints,
      this.right.rot,
    )
    this.left.finalize(t, a, this.lean, toLap[0])
    this.right.finalize(t, b, this.lean, toLap[1])
  }
  snapshot(): PoseSnapshot {
    return {
      lean: this.lean,
      left: captureHand(this.left),
      right: captureHand(this.right),
    }
  }
  captureInto(target: PoseSnapshot) {
    target.lean = this.lean
    captureHandInto(this.left, target.left)
    captureHandInto(this.right, target.right)
  }
  blendFrom(from: PoseSnapshot, alpha: number) {
    if (alpha >= 1) return
    const clamped = limit(alpha)
    this.lean = mix(from.lean, this.lean, ease(clamped))
    blendHandPose(this.left, from.left, clamped)
    blendHandPose(this.right, from.right, clamped)
  }
}

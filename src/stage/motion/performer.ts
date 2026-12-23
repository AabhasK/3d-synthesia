import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import skeleton from '../../../engine/packages/motion/src/data/rig.json'
import pads from '../../../engine/packages/motion/src/data/pads.json'
import {
  after,
  depression,
  ease,
  home,
  KEY_TRAVEL,
  limit,
  mix,
  Part,
  smoother,
  surface,
} from './action'
import type { Strike } from './action'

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
}

type Wrist = ReturnType<Part['phrase']>
// A resting pad hovers about 8 mm above the white keys (pad radius plus the gap).
const fingerY = [15.6, 15.8, 16.1, 15.9, 14.9]
const fingerZ = [-110, -158, -171, -161, -133]
const WEB_FRACTIONS = [0, 0.36, 0.59, 0.82, 1.0]

function goal(t: number, part: Part, i: number, wrist: Guide, base: Quaternion): Tip {
  const notes = part.fingers[i]
  const index = after(notes, t)
  const prev = notes[index - 1],
    next = notes[index]
  const homeX = i >= 1 && i <= 3 ? home[i] * (1 + 0.18 * wrist.wide) : home[i]
  const neutral = new Vector3(homeX, 0, fingerZ[i]).applyQuaternion(base).add(wrist.position)
  neutral.y =
    fingerY[i] +
    wrist.idle * 3 +
    wrist.leap +
    limit(wrist.position.y - 51, -3, 4) +
    1.25 * Math.sin(t * 3.3 + i * 0.82)
  const a = prev ? t - prev.leave : Infinity
  const b = next ? next.down - t : Infinity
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
    const p = exact(prev).lerp(exact(next), ease(phase))
    if (prev.pitch === next.pitch) {
      // Release the old key anchor proportionally when other fingers carry the wrist away between repeated pitches.
      const driftFromKnuckle = Math.abs(neutral.x - prev.x * part.side)
      const pullAway = ease((driftFromKnuckle - 32) / 30) * lift
      p.y += Math.min(5, (a + b) * 26) * lift * lift
      p.lerp(neutral, pullAway * 0.85)
      return { pos: p, pin: 1 - 0.88 * pullAway, event: a < b ? prev : next, touch: false }
    }
    const leap = Math.min(11, Math.abs(prev.x - next.x) * 0.083)
    const pass =
      i === 0 && (prev.dark || next.dark) ? ease((Math.abs(prev.x - next.x) - 24) / 46) : 0
    p.z += pass * (prev.dark && next.dark ? 33 : 18) * lift
    p.y += lift * (Math.min(11, (a + b) * 85) + leap + 0.31 * wrist.leap) * (1 - pass * 0.74)
    return { pos: p, pin: 1 - 0.22 * lift, event: a < b ? prev : next, touch: false }
  }
  const left = a < (a + b) * 0.42
  const n = left ? prev : next
  if (!n) return { pos: neutral, pin: 0, touch: false }
  const targetPos = exact(n)
  const distance = Math.abs(neutral.x - n.x * part.side)
  const farFade = ease((distance - 50) / 80)
  const windowSec = Math.min(
    (a + b) * (left ? 0.42 : 0.58),
    left ? mix(0.165, 0.062, farFade) : mix(0.205, 0.095, farFade),
  )
  const time = (left ? a : b) / Math.max(0.02, windowSec)
  const weight = 1 - ease(time)
  if (weight <= 0) return { pos: neutral, pin: 0, touch: false }
  if (weight <= 0.001) return { pos: neutral, pin: 0, touch: false }
  const p = neutral.lerp(targetPos, weight)
  p.y += (4.9 + Math.min(13, distance * 0.12)) * Math.sin(Math.PI * limit(time))
  return { pos: p, pin: weight, event: n, touch: false }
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

function openHand(tips: Tip[], wide = 0) {
  // Only the thumb can pass below another finger. Spread free fingers around pinned anchors
  // without ever perturbing tips anchored at a keystroke (touch or pin === 1).
  enforceNonCrossing(tips, wide, 3)

  const pulls = [0, 0, 0, 0, 0]
  for (let k = 0; k < 3; ++k) {
    pulls.fill(0)
    for (let i = 1; i < 4; ++i) {
      const a = tips[i],
        b = tips[i + 1]
      // A relaxed hand fans its fingers: neighbouring pads rest 30 to 34 mm apart. A tighter
      // web pulled the resting fingers parallel.
      const maxWeb = i === 3 ? mix(36, 46, wide) : mix(37, 48, wide)
      const excess = b.pos.x - a.pos.x - maxWeb
      if (excess <= 0) continue
      const freeA = a.touch || a.pin >= 0.999 ? 0 : (1 - a.pin) ** 1.35,
        freeB = b.touch || b.pin >= 0.999 ? 0 : (1 - b.pin) ** 1.35
      if (freeA + freeB < 1e-4) continue
      const wA = i === 3 ? freeA * 1.35 : freeA
      const pull = (0.65 * excess) / Math.max(0.25, wA + freeB)
      pulls[i] += pull * wA
      pulls[i + 1] -= pull * freeB
    }
    for (let i = 0; i <= 4; ++i) tips[i].pos.x += pulls[i]
    enforceNonCrossing(tips, wide, 1)
  }

  // Sympathetic 4-5 juncturae tendinum coupling when middle (f3) and pinky (f5) span wide while ring (f4) is free.
  if (!tips[3].touch && tips[3].pin < 0.72) {
    const span35 = tips[4].pos.x - tips[2].pos.x
    if (span35 > 30) {
      const target4X = mix(tips[2].pos.x, tips[4].pos.x, 0.57)
      tips[3].pos.x = mix(tips[3].pos.x, target4X, (1 - tips[3].pin) * 0.62)
      const coupleYZ = (1 - tips[3].pin) * Math.max(tips[4].pin, 0.25) * 0.22
      if (coupleYZ > 0.005) {
        const refY = mix(tips[2].pos.y, tips[4].pos.y, 0.57)
        const refZ = mix(tips[2].pos.z, tips[4].pos.z, 0.57)
        tips[3].pos.y = Math.max(digits[3].radius + 2, mix(tips[3].pos.y, refY, coupleYZ))
        tips[3].pos.z = mix(tips[3].pos.z, refZ, coupleYZ)
      }
      enforceNonCrossing(tips, wide, 2)
    }
  }

  // Oppose the thumb in depth. A lateral push changes sides as the wrist
  // passes an anchored index finger and can make a free thumb snap across it.
  const thumb = tips[0]
  if (!thumb.touch && thumb.pin < 0.999) {
    for (let i = 1; i <= 2; i++) {
      const other = tips[i]
      const dx = other.pos.x - thumb.pos.x
      const tuck = ease((47 - dx) / 50) * ease((1 - thumb.pin) * 1.18)
      thumb.pos.z += tuck * limit(other.pos.z + 29 - thumb.pos.z, 0, 57)
    }
  }
}

const thumbHint = new Vector3(-0.89, 0.82, -0.31)
const armAxis = new Vector3(0, 0, 1)
const zero = new Vector3()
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

type Guide = Pick<Wrist, 'position' | 'pitch' | 'yaw' | 'roll' | 'leap' | 'idle' | 'wide'>

/** How much further into the keys than the phrase plan the wrist sits, in mm. */
const REACH_IN = 15

// Account for both the time until contact and the time since release.
// Handles both far-reach pulling and near-cramp backing off smoothly inside the filtered
// wrist guide so live reach() only makes tiny micro-corrections at key contact.
function steer(part: Part, t: number): Guide {
  const wrist = part.phrase(t)
  const origin = wrist.position
  origin.z -= REACH_IN
  const q = new Quaternion().setFromEuler(new Euler(wrist.pitch, wrist.yaw, wrist.roll, 'YXZ'))
  const anchors = []
  for (const n of wrist.recent) {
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
    const near = digits[i].reach * (i === 0 ? 0.684 : 0.49) - dt * 180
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

/** The largest slope of the line from the knuckle to the pad: its height for each unit of length. */
const STEEP = 1.15
/** How far from the front edge a thumb may press a white key, in mm. The black keys start at 55.6. */
const THUMB_DEPTH = 40

/**
 * Move the pads on the white keys to a natural depth below the knuckles.
 *
 * The first plan puts each pad near the front edge. When the wrist is deep in the keys, the
 * knuckle is then above the pad or behind it, and the finger stands upright. This occurs with
 * a thumb or a long finger on a black key, and in a wide chord. A pianist plays such a white
 * key further in, between the black keys.
 */
function settle(part: Part) {
  const root = new Vector3()
  for (const n of part.all) {
    if (n.dark) continue
    const i = n.finger - 1
    const d = digits[i]
    // The pad does not slide on a held key. Use the wrist at the attack and at the release.
    const knuckle = new Vector3()
    for (const t of [n.time, n.release]) {
      const wrist = steer(part, t)
      root.copy(d.joints[0]).applyQuaternion(rotation(wrist)).add(wrist.position)
      knuckle.addScaledVector(root, 0.5)
    }
    // A finger that stretches to the side has less length for the depth.
    const height = knuckle.y - d.radius
    const used = height * height + (n.x * part.side - knuckle.x) ** 2
    const length = (share: number) => Math.sqrt(Math.max(0, (d.reach * share) ** 2 - used))
    if (i === 0) {
      // A thumb on the front edge of a key must splay when the wrist is deep. Let it reach
      // forwards instead, as far as the wide part of the white keys goes.
      part.place(n, limit(length(0.88) - knuckle.z, -n.touchZ, Math.max(-n.touchZ, THUMB_DEPTH)))
      continue
    }
    const upright = Math.sqrt(Math.max(0, (height / STEEP) ** 2 - (used - height * height)))
    const depth = Math.min(upright, length(0.93))
    // A finger that points to the side cannot go between the black keys: its last joint
    // would cross the adjacent black key. Keep its pad in front of them.
    const sideways = Math.abs(n.x * part.side - knuckle.x)
    const deepest = mix(112, 48, ease((sideways - 14) / 18))
    part.place(n, limit(depth - knuckle.z, -n.touchZ, Math.max(-n.touchZ, deepest)))
  }
}

// A short symmetrical filter preserves the timing of a stroke. Cache at
// a fixed rate so seeking and recording use the same curve as playback.
class Path {
  private knots = new Map<number, Guide>()
  readonly part: Part
  constructor(part: Part) {
    this.part = part
  }
  private knot(frame: number) {
    let result = this.knots.get(frame)
    if (!result) {
      if (this.knots.size >= 96) this.knots.delete(this.knots.keys().next().value!)
      result = steer(this.part, frame / 40)
      this.knots.set(frame, result)
    }
    return result
  }
  at(t: number): Guide {
    const i = Math.floor(t * 40)
    const u = t * 40 - i,
      s = 1 - u
    const spline = [s ** 3, 3 * u ** 3 - 6 * u * u + 4, 3 * s ** 3 - 6 * s * s + 4, u ** 3]
    const wide = this.knot(0).wide
    const result = {
      position: new Vector3(),
      pitch: 0,
      yaw: 0,
      roll: 0,
      leap: 0,
      idle: 0,
      wide: 0 * wide,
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
    }
    return result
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

function rotation(w: Guide, out = new Quaternion()) {
  return out.setFromEuler(rotEuler.set(w.pitch, w.yaw, w.roll, 'YXZ'))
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

/*
 * Where a resting pad sits beside its knuckle, in mm across the keys. A relaxed hand keeps the
 * index and middle fingers loosely together and the ring and little fingers together, with a
 * wider gap between the pairs, so the pads are about 26, 36 and 28 mm apart. The thumb points
 * forwards and out, about 35 degrees from the axis of the hand. The pads of the long fingers
 * lie 65 to 85 mm in front of the knuckles.
 */
const closedLat = [-44, -1, 2, 16, 24]
const openLat = [-54, -12, 4, 25, 34]
/** The share of its reach that a resting finger keeps between knuckle and pad. */
const restShare = [0.96, 0.965, 0.97, 0.965, 0.955]

function intentPair(
  t: number,
  leftPart: Part,
  leftWrist: Guide,
  rightPart: Part,
  rightWrist: Guide,
): [Targets, Targets] {
  const build = (part: Part, wrist: Guide) => {
    const q = rotation(wrist)
    const side = part.side
    const origin = wrist.position.clone()
    const tips = digits.map((_, i) => goal(t, part, i, wrist, q))
    const roots = digits.map((d) => d.joints[0].clone().applyQuaternion(q))
    const joints = digits.map((d) => d.joints.map(() => new Vector3()))
    reach(origin, roots, tips)
    const shift = origin.clone().sub(wrist.position)
    const activeIdx: number[] = []
    for (let k = 0; k < 5; ++k) {
      if (tips[k].touch || tips[k].pin >= 0.92) activeIdx.push(k)
    }
    for (let i = 0; i < 5; ++i) {
      const tip = tips[i]
      if (tip.touch || tip.pin <= 0 || tip.pin >= 0.92) continue
      let maxOutlierFade = 1
      for (const k of activeIdx) {
        const ak = tips[k]
        const overlap =
          tip.event &&
          ak.event &&
          Math.max(tip.event.down, ak.event.down) <=
            Math.min(tip.event.leave, ak.event.leave) + 0.015
        if (overlap) continue
        const sep = Math.abs(tip.pos.x - ak.pos.x)
        if (sep > 136) maxOutlierFade = Math.min(maxOutlierFade, 1 - ease((sep - 136) / 36))
      }
      tip.pin *= maxOutlierFade
    }

    const anchored = tips.map(
      (tip) =>
        tip.touch ||
        (tip.pin >= 0.42 &&
          (!tip.event || t <= tip.event.leave + 0.05) &&
          Math.abs(tip.pos.x - origin.x) <= 98),
    )
    let coActiveSpan = 0
    for (let l = 0; l < 4; ++l) {
      if (!anchored[l]) continue
      for (let r = l + 1; r <= 4; ++r) {
        if (!anchored[r]) continue
        const span = tips[r].pos.x - tips[l].pos.x
        if (span > 172) continue
        const el = tips[l].event
        const er = tips[r].event
        const overlap =
          (tips[l].touch && tips[r].touch) ||
          !el ||
          !er ||
          Math.max(el.down, er.down) <= Math.min(el.leave, er.leave) + 0.035
        if (overlap) coActiveSpan = Math.max(coActiveSpan, span)
      }
    }
    if (tips[4].pos.x - tips[0].pos.x <= 172 && tips[0].pin >= 0.35 && tips[4].pin >= 0.35) {
      coActiveSpan = Math.max(coActiveSpan, tips[4].pos.x - tips[0].pos.x)
    }
    const spanOpen = Math.max(wrist.wide, ease((coActiveSpan - 98) / 48))
    const starts = roots.map((r) => r.clone().add(origin))
    const baseX = starts.map(
      (s, i) => s.x + mix(closedLat[i], openLat[i], spanOpen) + wrist.yaw * fingerZ[i] * 0.35,
    )
    const anchorX = tips.map((tip, i) =>
      anchored[i]
        ? tip.pos.x
        : i === 0
          ? Math.min(tip.pos.x, baseX[0])
          : i === 4
            ? Math.max(tip.pos.x, baseX[4])
            : baseX[i],
    )
    const hasLeftBound = anchored[0] || spanOpen > 0.08
    const hasRightBound = anchored[4] || spanOpen > 0.08

    for (let i = 0; i < 5; ++i) {
      const tip = tips[i]
      if (tip.touch) continue
      tip.pos.addScaledVector(shift, 1 - tip.pin)
      let targetX = baseX[i]
      if (i >= 1 && i <= 3) {
        let leftIdx = -1
        for (let k = i - 1; k >= 0; --k) {
          if (anchored[k] || (k === 0 && hasLeftBound)) {
            leftIdx = k
            break
          }
        }
        let rightIdx = -1
        for (let k = i + 1; k <= 4; ++k) {
          if (anchored[k] || (k === 4 && hasRightBound)) {
            rightIdx = k
            break
          }
        }
        let slotX = baseX[i]
        if (
          leftIdx >= 0 &&
          rightIdx >= 0 &&
          anchorX[rightIdx] - anchorX[leftIdx] > (rightIdx - leftIdx) * 18 &&
          anchorX[rightIdx] - anchorX[leftIdx] <= 172
        ) {
          const frac =
            (WEB_FRACTIONS[i] - WEB_FRACTIONS[leftIdx]) /
            (WEB_FRACTIONS[rightIdx] - WEB_FRACTIONS[leftIdx])
          slotX = mix(anchorX[leftIdx], anchorX[rightIdx], frac)
        } else if (leftIdx >= 1) {
          slotX = Math.max(baseX[i], anchorX[leftIdx] + (i - leftIdx) * mix(18, 21.5, spanOpen))
        } else if (rightIdx >= 0 && rightIdx <= 3) {
          slotX = Math.min(baseX[i], anchorX[rightIdx] - (rightIdx - i) * mix(18, 21.5, spanOpen))
        }
        const halfReach = digits[i].reach * 0.55
        const clampedSlot = limit(
          limit(slotX, baseX[i] - 25, baseX[i] + 27),
          starts[i].x - halfReach,
          starts[i].x + halfReach,
        )
        targetX = mix(baseX[i], clampedSlot, 0.78)
      }
      tip.pos.x = mix(tip.pos.x, targetX, (1 - tip.pin) ** 1.08)
    }
    openHand(tips, spanOpen)
    for (let i = 0; i < 5; ++i) {
      const tip = tips[i]
      if (tip.touch) continue
      const start = starts[i]
      const high = ease((-tip.pos.z - 43) / 17)
      const ceiling = Math.max(23, start.y - (i === 0 ? 6 : 16))
      tip.pos.y = Math.min(tip.pos.y, ceiling)
      const floor = mix(digits[i].radius + 2, 22, high)
      tip.pos.y = Math.max(tip.pos.y, mix(tip.pos.y, floor, ease((1 - tip.pin) * 5)))
      const flankTouch =
        i >= 1 && i <= 3 ? 0.5 * ((tips[i - 1].touch ? 1 : 0) + (tips[i + 1].touch ? 1 : 0)) : 0
      const leapTuck = ease(wrist.leap / 18) * 0.022
      // Resting fingers stay long and only gently curved.
      const baseShare = restShare[i]
      const maxOpenShare = i === 4 ? 0.975 : FREE_REACH
      const extShare =
        i === 0
          ? baseShare
          : mix(baseShare - leapTuck, maxOpenShare, spanOpen * (1 - flankTouch * 0.65))
      const l = digits[i].reach * extShare
      const x = tip.pos.x - start.x
      const maxSpanY = Math.sqrt(Math.max(0.04 * l * l, l * l * 0.92 - x * x))
      if (Math.abs(tip.pos.y - start.y) > maxSpanY) {
        tip.pos.y = start.y - Math.min(start.y - tip.pos.y, maxSpanY)
      }
      const y = tip.pos.y - start.y
      const forward = Math.sqrt(Math.max(l * l - x * x - y * y, 0.015 * l * l))
      const relax = 1 - tip.pin
      tip.pos.z = mix(tip.pos.z, start.z - forward, ease(relax))
      // Over the black keys a resting pad keeps 6 to 9 mm above their tops.
      const clearance = 27 + 1.4 * Math.sin(t * 2.2 + side + i * 0.93) + 0.52 * wrist.leap
      if (tip.pos.z < -48)
        tip.pos.y = Math.max(
          tip.pos.y,
          mix(tip.pos.y, clearance, ease((-tip.pos.z - 48) / 10) * ease((1 - tip.pin) * 5)),
        )
    }
    const baseTipY = tips.map((tip) => tip.pos.y)
    const baseTipZ = tips.map((tip) => tip.pos.z)
    for (let i = 1; i <= 3; ++i) {
      const tip = tips[i]
      if (tip.touch || tip.pin >= 0.3) continue
      const w = 0.22 * (1 - tip.pin / 0.3)
      const high = ease((-tip.pos.z - 43) / 17)
      const floor = mix(digits[i].radius + 2, 22, high)
      tip.pos.y = Math.max(floor, mix(baseTipY[i], 0.5 * (baseTipY[i - 1] + baseTipY[i + 1]), w))
      tip.pos.z = mix(baseTipZ[i], 0.5 * (baseTipZ[i - 1] + baseTipZ[i + 1]), w)
    }
    openHand(tips, spanOpen)
    clampFreeReach(tips, origin, roots, spanOpen)
    for (let i = 0; i < 5; i++) joints[i][0].copy(origin).add(roots[i])
    avoid(tips, joints, q, spanOpen)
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
    const tips = (this.tips = digits.map((_, i) => goal(t, part, i, wrist, q)))
    const roots = digits.map((d) => d.joints[0].clone().applyQuaternion(q))
    for (let i = 0; i < 5; i++) {
      const tip = tips[i]
      if (tip.pin === 1) continue
      const free = ease((1 - tip.pin) * 9)
      const p = tip.pos.lerp(path.pads[i], free)
      if (tip.event && !tip.event.dark && i > 0) {
        // Lift clear of the raised keys before moving deeper into the action.
        const edge = Math.min(0, p.z - tip.event.touchZ)
        p.z -= edge * 0.48 * (1 - ease((p.y - 8) / 19)) * ease(tip.pin * 2.2)
      }
      const black = ease((-p.z - 42) / 14)
      const floor = mix(digits[i].radius + 1, 21.9, black)
      p.y = Math.max(p.y, mix(p.y, floor, free))
    }
    openHand(tips, wrist.wide)
    reach(origin, roots, tips)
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
    // 130 mm wider than the wrist, so the forearm meets the hand at 20 to 30 degrees and the
    // wrist bends to keep the hand square to the keys. As the hand reaches out, the elbow falls
    // in line behind it. The elbow hangs a little below the level of the keys.
    const elbowX = limit(146 + 0.615 * origin.x + 0.4 * lean * side, origin.x - 60, origin.x + 220)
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
  private readonly sway = new Map<number, number>()
  lean = 0
  /** `onKeys` starts the hands at the first notes, for a new score while the hands play. */
  constructor(notes: Strike[], onKeys = false) {
    this.parts = [new Part(notes, 'left', onKeys), new Part(notes, 'right', onKeys)]
    for (const part of this.parts) {
      settle(part)
      // The plan holds depths before the shift into the keys. Give them back without it, so
      // the shift is applied once.
      part.calibrate((t) => {
        const p = steer(part, t).position
        p.z += REACH_IN
        return p
      })
    }
    this.paths = this.parts.map((p) => new Path(p))
    this.gesture = new Gesture((t) => {
      const { l, r } = this.guides(t)
      return intentPair(t, this.parts[0], l, this.parts[1], r)
    })
  }
  private guides(t: number) {
    const [a, b] = this.parts
    const l = this.paths[0].at(t),
      r = this.paths[1].at(t)
    const toLap = [a.rest(t), b.rest(t)]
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

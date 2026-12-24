import { BufferAttribute, BufferGeometry } from 'three'
import { ease } from '@openpiano/motion'

/** A cross-section of the arm in the bind pose: centre and half extents, in millimetres. */
export interface Section {
  x: number
  y: number
  w: number
  h: number
}

export interface HandShape {
  readonly geometry: BufferGeometry
  /** The largest bind-pose z, where the mesh opens to the forearm. The wrist joint is at z = 0. */
  readonly wristEnd: number
  /** The section at bind-pose z = `d`. Past `wristEnd` it describes a tapered forearm. */
  section(d: number, out: Section): Section
}

/** The performer's arm bone. It carries the forearm rigidly. */
export const ARM_BONE = 16
const STEP = 4
const FIRST = -64
/** The last part of the mesh rolls inwards. The forearm takes over before it, in millimetres. */
const RIM = 14
/** Bind-pose z where the skin starts to follow the forearm, and where it follows it fully. */
const WRIST_BEND = [-46, 42] as const
/** aSkin.x above this is nail. */
const NAIL = 115

const mix = (a: number, b: number, t: number) => a + (b - a) * t

async function unpack(url: string) {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw Error('Could not load the hand mesh.')
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

function parse(data: ArrayBuffer) {
  const [count, size] = new Uint32Array(data, 0, 2)
  const mesh = new BufferGeometry()
  mesh.setAttribute('position', new BufferAttribute(new Float32Array(data, 8, count * 3), 3))
  mesh.setAttribute(
    'normal',
    new BufferAttribute(new Float32Array(data, 8 + 12 * count, count * 3), 3),
  )
  mesh.setAttribute(
    'aJoint',
    new BufferAttribute(new Uint8Array(data, 8 + 24 * count, count * 4), 4),
  )
  mesh.setAttribute(
    'aWeight',
    new BufferAttribute(new Float32Array(data, 8 + 28 * count, count * 4), 4),
  )
  mesh.setAttribute(
    'aSkin',
    new BufferAttribute(new Uint8Array(data, 8 + 44 * count, count * 4), 4, true),
  )
  mesh.setIndex(new BufferAttribute(new Uint16Array(data, 8 + 48 * count, size), 1))
  return mesh
}

function distance2(pos: Float32Array, v: number, centres: Float32Array, c: number) {
  const dx = pos[3 * v] - centres[3 * c]
  const dy = pos[3 * v + 1] - centres[3 * c + 1]
  const dz = pos[3 * v + 2] - centres[3 * c + 2]
  return dx * dx + dy * dy + dz * dz
}

// Group the nail vertices into the five nails, by k-means from spread-out seeds.
function nailGroups(pos: Float32Array, nails: number[]) {
  const k = 5
  const centres = new Float32Array(k * 3)
  const group = new Uint8Array(nails.length)
  const near = new Float32Array(nails.length).fill(Infinity)
  let pick = nails[0]
  for (let c = 0; c < k; c++) {
    centres.set(pos.subarray(3 * pick, 3 * pick + 3), 3 * c)
    let far = -1
    for (let m = 0; m < nails.length; m++) {
      near[m] = Math.min(near[m], distance2(pos, nails[m], centres, c))
      if (near[m] > far) {
        far = near[m]
        pick = nails[m]
      }
    }
  }
  const sum = new Float32Array(k * 4)
  for (let pass = 0; pass < 8; pass++) {
    sum.fill(0)
    for (let m = 0; m < nails.length; m++) {
      let best = 0
      let bestDistance = Infinity
      for (let c = 0; c < k; c++) {
        const d = distance2(pos, nails[m], centres, c)
        if (d < bestDistance) {
          bestDistance = d
          best = c
        }
      }
      group[m] = best
      for (let i = 0; i < 3; i++) sum[4 * best + i] += pos[3 * nails[m] + i]
      sum[4 * best + 3]++
    }
    for (let c = 0; c < k; c++) {
      const n = sum[4 * c + 3]
      if (n > 0) for (let i = 0; i < 3; i++) centres[3 * c + i] = sum[4 * c + i] / n
    }
  }
  return group
}

// aTip.x is 1 at the nails and fades over 24 mm. It marks the redder fingertips and the thin
// parts that glow when back lit. aTip.y runs from the base of each nail (0) to its free edge (1).
function addTips(mesh: BufferGeometry) {
  const pos = mesh.getAttribute('position').array as Float32Array
  const skin = mesh.getAttribute('aSkin').array as Uint8Array
  const count = pos.length / 3
  const tip = new Float32Array(count * 2)
  const nails: number[] = []
  for (let i = 0; i < count; i++) if (skin[4 * i] > NAIL) nails.push(i)
  if (nails.length >= 5) {
    // Each fingertip is the part of its nail furthest from the wrist joint.
    const group = nailGroups(pos, nails)
    const low = new Float32Array(5).fill(Infinity)
    const high = new Float32Array(5).fill(-Infinity)
    const reach = (v: number) => Math.hypot(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2])
    for (let m = 0; m < nails.length; m++) {
      const r = reach(nails[m])
      low[group[m]] = Math.min(low[group[m]], r)
      high[group[m]] = Math.max(high[group[m]], r)
    }
    for (let m = 0; m < nails.length; m++) {
      const g = group[m]
      tip[2 * nails[m] + 1] = (reach(nails[m]) - low[g]) / Math.max(0.001, high[g] - low[g])
    }
    const stride = Math.ceil(nails.length / 320)
    const sample: number[] = []
    for (let m = 0; m < nails.length; m += stride) {
      const v = nails[m]
      sample.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2])
    }
    for (let i = 0; i < count; i++) {
      const x = pos[3 * i]
      const y = pos[3 * i + 1]
      const z = pos[3 * i + 2]
      let best = Infinity
      for (let s = 0; s < sample.length; s += 3) {
        const dx = x - sample[s]
        const dy = y - sample[s + 1]
        const dz = z - sample[s + 2]
        best = Math.min(best, dx * dx + dy * dy + dz * dz)
      }
      tip[2 * i] = 1 - ease(Math.sqrt(best) / 24)
    }
  }
  mesh.setAttribute('aTip', new BufferAttribute(tip, 2))
}

/** Leave out the triangles that reach past bind-pose z = `end`. */
function trim(mesh: BufferGeometry, end: number) {
  const pos = mesh.getAttribute('position').array as Float32Array
  const index = mesh.getIndex()!.array
  const kept: number[] = []
  for (let i = 0; i < index.length; i += 3) {
    const corners = [index[i], index[i + 1], index[i + 2]]
    if (corners.every((v) => pos[3 * v + 2] <= end)) kept.push(...corners)
  }
  mesh.setIndex(new BufferAttribute(new Uint16Array(kept), 1))
}

/**
 * Spread the bend of the wrist over the carpus and the lower forearm. The mesh bends within 35 mm,
 * which pinches the skin on the inside of the bend.
 */
function relaxWrist(mesh: BufferGeometry) {
  const pos = mesh.getAttribute('position').array as Float32Array
  const joint = mesh.getAttribute('aJoint').array as Uint8Array
  const weight = mesh.getAttribute('aWeight').array as Float32Array
  for (let i = 0; i < pos.length / 3; i++) {
    const z = pos[3 * i + 2]
    if (z < WRIST_BEND[0]) continue
    const arm = ease((z - WRIST_BEND[0]) / (WRIST_BEND[1] - WRIST_BEND[0]))
    let slot = -1
    let least = 0
    let others = 0
    for (let c = 0; c < 4; c++) {
      if (joint[4 * i + c] === ARM_BONE && weight[4 * i + c] > 0) slot = c
      else others += weight[4 * i + c]
      if (weight[4 * i + c] < weight[4 * i + least]) least = c
    }
    if (slot < 0) {
      slot = least
      others -= weight[4 * i + slot]
      joint[4 * i + slot] = ARM_BONE
    }
    if (others < 1e-4) {
      // Only the arm holds this vertex. Give the rest to the palm.
      const c = (slot + 1) % 4
      joint[4 * i + c] = 0
      weight[4 * i + c] = others = 1
    }
    for (let c = 0; c < 4; c++) weight[4 * i + c] *= (1 - arm) / others
    weight[4 * i + slot] = arm
  }
}

function include(box: Float32Array, o: number, x: number, y: number) {
  box[o] = Math.min(box[o], x)
  box[o + 1] = Math.max(box[o + 1], x)
  box[o + 2] = Math.min(box[o + 2], y)
  box[o + 3] = Math.max(box[o + 3], y)
}

// Bounding boxes of the bind pose in slices along z, so that cuffs can fit the hand.
function measure(pos: Float32Array, wristEnd: number) {
  const n = Math.ceil((wristEnd - FIRST) / STEP) + 1
  const box = new Float32Array(n * 4 + 4)
  for (let b = 0; b <= n; b++) box.set([Infinity, -Infinity, Infinity, -Infinity], 4 * b)
  const ringBox = 4 * n
  for (let i = 0; i < pos.length; i += 3) {
    const z = pos[i + 2]
    if (z < FIRST - STEP / 2) continue
    include(box, 4 * Math.min(n - 1, Math.round((z - FIRST) / STEP)), pos[i], pos[i + 1])
    if (z > wristEnd - 6 && z < wristEnd + 2) include(box, ringBox, pos[i], pos[i + 1])
  }
  const filled = (b: number) => box[4 * b] <= box[4 * b + 1]
  const sections = new Float32Array(n * 4)
  const write = (into: Float32Array, at: number, b: number) => {
    into[at] = (box[4 * b] + box[4 * b + 1]) / 2
    into[at + 1] = (box[4 * b + 2] + box[4 * b + 3]) / 2
    into[at + 2] = (box[4 * b + 1] - box[4 * b]) / 2
    into[at + 3] = (box[4 * b + 3] - box[4 * b + 2]) / 2
  }
  let first = -1
  for (let b = 0; b < n; b++) {
    if (filled(b)) {
      write(sections, 4 * b, b)
      if (first < 0) first = b
    } else if (first >= 0) sections.copyWithin(4 * b, 4 * (b - 1), 4 * b)
  }
  if (first < 0) for (let b = 0; b < n; b++) sections.set([0, 0, 28, 20], 4 * b)
  for (let b = 0; b < first; b++) sections.copyWithin(4 * b, 4 * first, 4 * first + 4)
  const smooth = sections.slice()
  for (let b = 1; b < n - 1; b++) {
    for (let k = 0; k < 4; k++) {
      const i = 4 * b + k
      smooth[i] = (sections[i - 4] + 2 * sections[i] + sections[i + 4]) / 4
    }
  }
  const ring = new Float32Array(4)
  if (filled(n)) write(ring, 0, n)
  else ring.set(smooth.subarray(4 * (n - 1), 4 * n))
  return { n, sections: smooth, ring }
}

export async function loadHandShape(): Promise<HandShape> {
  const geometry = parse(await unpack(import.meta.env.BASE_URL + 'stage/hand.dat'))
  addTips(geometry)
  relaxWrist(geometry)
  const pos = geometry.getAttribute('position').array as Float32Array
  let wristEnd = -Infinity
  for (let i = 2; i < pos.length; i += 3) wristEnd = Math.max(wristEnd, pos[i])
  wristEnd -= RIM
  trim(geometry, wristEnd + 1)
  const { n, sections, ring } = measure(pos, wristEnd)
  return {
    geometry,
    wristEnd,
    section(d, out) {
      if (d > wristEnd) {
        // Just above the wrist the forearm is a flat oval. The muscles of the upper half fill it
        // out towards the elbow, much more in depth than in width.
        const flat = ease((d - wristEnd) / 40)
        const e = ease((d - wristEnd - 15) / 190)
        out.x = ring[0] * (1 - e)
        out.y = ring[1] + 0.12 * ring[3] * e
        out.w = ring[2] * (1 + 0.18 * e)
        out.h = ring[3] * (1 - 0.06 * flat + 0.62 * e)
        return out
      }
      const f = Math.min(n - 1, Math.max(0, (d - FIRST) / STEP))
      const i = Math.floor(f)
      const j = Math.min(i + 1, n - 1)
      const s = f - i
      const end = ease((d - wristEnd + 8) / 8)
      out.x = mix(mix(sections[4 * i], sections[4 * j], s), ring[0], end)
      out.y = mix(mix(sections[4 * i + 1], sections[4 * j + 1], s), ring[1], end)
      out.w = mix(mix(sections[4 * i + 2], sections[4 * j + 2], s), ring[2], end)
      out.h = mix(mix(sections[4 * i + 3], sections[4 * j + 3], s), ring[3], end)
      return out
    },
  }
}

/**
 * Normals of a tube grid with `rows` rings of `around + 1` vertices. The last vertex of each ring
 * repeats the first, so the texture coordinates do not wrap inside a triangle.
 */
export function gridNormals(p: Float32Array, n: Float32Array, rows: number, around: number) {
  const ring = around + 1
  for (let r = 0; r < rows; r++) {
    const row = r * ring
    const up = Math.min(r + 1, rows - 1) * ring
    const down = Math.max(r - 1, 0) * ring
    for (let j = 0; j <= around; j++) {
      const next = 3 * (row + (j === around ? 1 : j + 1))
      const prev = 3 * (row + (j === 0 ? around - 1 : j - 1))
      const ax = p[next] - p[prev]
      const ay = p[next + 1] - p[prev + 1]
      const az = p[next + 2] - p[prev + 2]
      const hi = 3 * (up + j)
      const lo = 3 * (down + j)
      const bx = p[hi] - p[lo]
      const by = p[hi + 1] - p[lo + 1]
      const bz = p[hi + 2] - p[lo + 2]
      const nx = ay * bz - az * by
      const ny = az * bx - ax * bz
      const nz = ax * by - ay * bx
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
      const o = 3 * (row + j)
      n[o] = nx / l
      n[o + 1] = ny / l
      n[o + 2] = nz / l
    }
  }
}

/** Bins around the rim of the hand mesh. */
const RIM_BINS = 96

/**
 * The open rim of the hand mesh as a radius per angle, in units of the rim's ellipse, with the
 * vertex that gives each bin its normal, bone weights and skin marks.
 */
function rimProfile(shape: HandShape, rim: Section) {
  const sp = shape.geometry.getAttribute('position').array as Float32Array
  const rho = new Float32Array(RIM_BINS).fill(-1)
  const source = new Int32Array(RIM_BINS).fill(-1)
  for (let i = 0; i < sp.length / 3; i++) {
    if (Math.abs(sp[3 * i + 2] - shape.wristEnd) > 4) continue
    const u = (sp[3 * i] - rim.x) / Math.max(1, rim.w)
    const v = (sp[3 * i + 1] - rim.y) / Math.max(1, rim.h)
    const a = Math.atan2(v, u)
    const b = Math.round(((a < 0 ? a + 2 * Math.PI : a) / (2 * Math.PI)) * RIM_BINS) % RIM_BINS
    const r = Math.hypot(u, v)
    if (r > rho[b]) {
      rho[b] = r
      source[b] = i
    }
  }
  if (source.every((s) => s < 0)) return null
  // Empty bins take the radius between their filled neighbours and the nearer one's vertex.
  const filled = rho.slice()
  for (let b = 0; b < RIM_BINS; b++) {
    if (filled[b] >= 0) continue
    let lo = 1
    let hi = 1
    while (filled[(b - lo + RIM_BINS) % RIM_BINS] < 0) lo++
    while (filled[(b + hi) % RIM_BINS] < 0) hi++
    const l = (b - lo + RIM_BINS) % RIM_BINS
    const h = (b + hi) % RIM_BINS
    rho[b] = mix(filled[l], filled[h], lo / (lo + hi))
    source[b] = lo <= hi ? source[l] : source[h]
  }
  const smooth = new Float32Array(RIM_BINS)
  for (let b = 0; b < RIM_BINS; b++) {
    smooth[b] = (rho[(b + RIM_BINS - 1) % RIM_BINS] + 2 * rho[b] + rho[(b + 1) % RIM_BINS]) / 4
  }
  return { rho: smooth, source }
}

/**
 * A tapered forearm in the bind pose. Its first full ring lies on the open rim of the hand mesh,
 * and over the next 45 mm it eases from the rim's shape, normals, bone weights and skin marks to
 * its own, so the join has no step in position, shading or colour.
 */
export function forearmGeometry(shape: HandShape) {
  const rows = 34
  const around = 40
  const ring = around + 1
  const count = rows * ring
  const blendLength = 45
  const start = shape.wristEnd - 10
  const end = 252
  const src = shape.geometry
  const sn = src.getAttribute('normal').array as Float32Array
  const sj = src.getAttribute('aJoint').array as Uint8Array
  const sw = src.getAttribute('aWeight').array as Float32Array
  const ss = src.getAttribute('aSkin').array as Uint8Array
  const rim = shape.section(shape.wristEnd, { x: 0, y: 0, w: 1, h: 1 })
  const profile = rimProfile(shape, rim)
  const rimNormal = new Float32Array(count * 3)
  const rimWeight = new Float32Array(rows)

  const position = new Float32Array(count * 3)
  const normal = new Float32Array(count * 3)
  const joint = new Uint8Array(count * 4)
  const weight = new Float32Array(count * 4)
  const skin = new Uint8Array(count * 4)
  const section = { x: 0, y: 0, w: 0, h: 0 }
  const joints = [0, 0, 0, 0]
  const weights = [0, 0, 0, 0]
  for (let r = 0; r < rows; r++) {
    // Row 0 tucks just inside the hand. Row 1 lies on its rim.
    const d = r === 0 ? start : mix(shape.wristEnd, end, ((r - 1) / (rows - 2)) ** 1.5)
    shape.section(d, section)
    const k = r === 0 ? 0.93 : 1
    const blend = r === 0 ? 0 : ease((d - shape.wristEnd) / blendLength)
    rimWeight[r] = 1 - blend
    for (let j = 0; j <= around; j++) {
      const a = ((j % around) / around) * 2 * Math.PI
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const v = r * ring + j
      let source = -1
      let radius = 1
      if (profile) {
        const f = (a / (2 * Math.PI)) * RIM_BINS
        const b0 = Math.floor(f) % RIM_BINS
        const b1 = (b0 + 1) % RIM_BINS
        const s = f - Math.floor(f)
        radius = mix(mix(profile.rho[b0], profile.rho[b1], s), 1, blend)
        source = profile.source[s < 0.5 ? b0 : b1]
      }
      position[3 * v] = section.x + ca * section.w * k * radius
      position[3 * v + 1] = section.y + sa * section.h * k * radius
      position[3 * v + 2] = d
      const dorsal = ease((sa + 0.2) / 0.8) * 255
      if (source < 0 || blend >= 1) {
        joint[4 * v] = ARM_BONE
        weight[4 * v] = 1
        skin[4 * v + 3] = dorsal
        continue
      }
      rimNormal.set(sn.subarray(3 * source, 3 * source + 3), 3 * v)
      let total = 0
      let slot = -1
      for (let c = 0; c < 4; c++) {
        joints[c] = sj[4 * source + c]
        weights[c] = sw[4 * source + c] * (1 - blend)
        if (joints[c] === ARM_BONE) slot = c
      }
      if (slot < 0) {
        slot = 0
        for (let c = 1; c < 4; c++) if (weights[c] < weights[slot]) slot = c
        joints[slot] = ARM_BONE
        weights[slot] = 0
      }
      weights[slot] += blend
      for (let c = 0; c < 4; c++) total += weights[c]
      for (let c = 0; c < 4; c++) {
        joint[4 * v + c] = joints[c]
        weight[4 * v + c] = weights[c] / Math.max(0.0001, total)
      }
      skin[4 * v + 1] = ss[4 * source + 1] * (1 - blend)
      skin[4 * v + 2] = ss[4 * source + 2] * (1 - blend)
      skin[4 * v + 3] = mix(ss[4 * source + 3], dorsal, blend)
    }
  }
  gridNormals(position, normal, rows, around)
  // Near the rim the shading follows the hand's own normals, then hands over to the tube's.
  for (let r = 0; r < rows; r++) {
    const w = rimWeight[r]
    if (w <= 0 || !profile) continue
    for (let j = 0; j <= around; j++) {
      const o = 3 * (r * ring + j)
      const x = mix(normal[o], rimNormal[o], w)
      const y = mix(normal[o + 1], rimNormal[o + 1], w)
      const z = mix(normal[o + 2], rimNormal[o + 2], w)
      const l = Math.hypot(x, y, z) || 1
      normal[o] = x / l
      normal[o + 1] = y / l
      normal[o + 2] = z / l
    }
  }
  const index: number[] = []
  for (let r = 0; r < rows - 1; r++) {
    for (let j = 0; j < around; j++) {
      const a = r * ring + j
      const c = a + ring
      index.push(a, a + 1, c, a + 1, c + 1, c)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('normal', new BufferAttribute(normal, 3))
  geometry.setAttribute('aJoint', new BufferAttribute(joint, 4))
  geometry.setAttribute('aWeight', new BufferAttribute(weight, 4))
  geometry.setAttribute('aSkin', new BufferAttribute(skin, 4, true))
  geometry.setAttribute('aTip', new BufferAttribute(new Float32Array(count * 2), 2))
  geometry.setIndex(index)
  return geometry
}

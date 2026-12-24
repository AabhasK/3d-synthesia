import {
  BoxGeometry,
  BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  Group,
  LinearFilter,
  Mesh,
  MeshDepthMaterial,
  MeshPhysicalMaterial,
  NearestFilter,
  RGBADepthPacking,
  RGBAFormat,
  ShaderChunk,
  ShapeUtils,
  UnsignedByteType,
  Vector2,
  Vector3,
} from 'three'
import type { IUniform } from 'three'
import type { KeyGlow, Piano } from './parts'

/** The angle that a key turns at full depression, in radians. */
export const KEY_TRAVEL = 0.0454

const KEYS = 88
const STEP = 23.5
const HALF = 26 * STEP
const GAP = 0.94
const BLACK_WIDTH = 12.3
const HEAD = 55.63
const REAR = 150.85
const NOTCH = HEAD - 1.05
const BLACK_OFFSET: Partial<Record<number, number>> = {
  1: -1.65,
  3: 1.65,
  6: -2.35,
  8: 0,
  10: 2.35,
}
const PIVOT_Y = 0
const PIVOT_Z = -222
const WHITE_DROP = 20
const WHITE_BEVEL = 0.55
const BLACK_BEVEL = 1.15
const CROWN = 0.16
const BLACK_BOTTOM = -20
const ARC = 3
const BLACK_ARC = 5
/** White-key slots across the keyboard, for the light that the notes throw on the lip. */
const SLOTS = 52
/** Bytes hold the lip light divided by this. */
const LIP_SCALE = 2
const DEG = Math.PI / 180
/** Inner faces of the cheek blocks. */
const CHEEK = 614
const CHEEK_WIDTH = 36
const SLIP_FRONT = 36.5

/** Depth from the front, height and half width along the side profile of a sharp. */
const NOSE: readonly (readonly [number, number, number])[] = [
  [HEAD, 0, BLACK_WIDTH / 2],
  [HEAD + 1.92, 4.55, 5.76],
  [HEAD + 3.75, 8.91, 5.4],
  [HEAD + 4.18, 9.82, 5.32],
  [HEAD + 4.83, 10.8, 5.25],
  [HEAD + 5.92, 11.78, 5.14],
  [HEAD + 6.89, 12.32, 5.08],
  [HEAD + 7.65, 12.5, 5.04],
  [HEAD + 8.48, 12.55, 5.03],
  [HEAD + 10, 12.55, 5.03],
  [REAR, 12.55, 5.03],
]

interface KeyInfo {
  black: boolean
  x: number
  /** The limits of the front of the key. */
  l: number
  r: number
  /** The limits of the stem between the sharps. */
  a: number
  b: number
  /** The nearest naturals below and above, for the glow that spills over; -1 for none. */
  below: number
  above: number
}

/** The shift of the white key edge at a seam, in mm. Hand-fitted keys never leave equal gaps. */
function fit(seam: number) {
  const wave = Math.sin(seam * 12.9898) * 43758.5453
  return (wave - Math.floor(wave) - 0.5) * 0.36
}

/** The rule of `art/instrument/keyboard.py`, which also wrote `keys.json`. */
function layout(): KeyInfo[] {
  const keys: KeyInfo[] = []
  let white = 0
  for (let i = 0; i < KEYS; i++) {
    const offset = BLACK_OFFSET[(21 + i) % 12]
    const seam = white * STEP - HALF
    if (offset !== undefined) {
      const x = seam + offset
      const l = x - BLACK_WIDTH / 2
      const r = x + BLACK_WIDTH / 2
      keys.push({ black: true, x, l, r, a: l, b: r, below: -1, above: -1 })
    } else {
      const l = seam + GAP / 2 + fit(white)
      const r = seam + STEP - GAP / 2 - fit(white + 0.5)
      keys.push({ black: false, x: seam + STEP / 2, l, r, a: l, b: r, below: -1, above: -1 })
      white++
    }
  }
  let last = -1
  for (let i = 0; i < KEYS; i++) {
    const key = keys[i]
    if (key.black) continue
    if (i > 0 && keys[i - 1].black) key.a = keys[i - 1].r + 0.49
    if (i < KEYS - 1 && keys[i + 1].black) key.b = keys[i + 1].l - 0.49
    if (last >= 0) {
      key.below = last
      keys[last].above = i
    }
    last = i
  }
  return keys
}

interface Builder {
  key: number
  centre: number
  below: number
  above: number
  /** The sides of the key at its front and at its stem: l, r, a, b. */
  span: readonly [number, number, number, number]
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number): number
  copy(i: number, nx: number, ny: number, nz: number): number
  /** Winds the triangle so that it faces along its vertex normals. */
  tri(a: number, b: number, c: number): void
  quad(a: number, b: number, c: number, d: number): void
  build(): BufferGeometry
}

function builder(): Builder {
  const p: number[] = []
  const n: number[] = []
  const k: number[] = []
  const near: number[] = []
  const spans: number[] = []
  const index: number[] = []
  const g: Builder = {
    key: -1,
    centre: 0,
    below: -1,
    above: -1,
    span: [0, 0, 0, 0],
    vertex(x, y, z, nx, ny, nz) {
      const len = Math.hypot(nx, ny, nz) || 1
      p.push(x, y, z)
      n.push(nx / len, ny / len, nz / len)
      k.push(g.key, g.centre)
      near.push(g.below, g.above)
      spans.push(...g.span)
      return p.length / 3 - 1
    },
    copy(i, nx, ny, nz) {
      return g.vertex(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], nx, ny, nz)
    },
    tri(a, b, c) {
      const ux = p[b * 3] - p[a * 3]
      const uy = p[b * 3 + 1] - p[a * 3 + 1]
      const uz = p[b * 3 + 2] - p[a * 3 + 2]
      const vx = p[c * 3] - p[a * 3]
      const vy = p[c * 3 + 1] - p[a * 3 + 1]
      const vz = p[c * 3 + 2] - p[a * 3 + 2]
      const sx = n[a * 3] + n[b * 3] + n[c * 3]
      const sy = n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1]
      const sz = n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2]
      const fx = uy * vz - uz * vy
      const fy = uz * vx - ux * vz
      const fz = ux * vy - uy * vx
      if (fx * sx + fy * sy + fz * sz < 0) index.push(a, c, b)
      else index.push(a, b, c)
    },
    quad(a, b, c, d) {
      g.tri(a, b, c)
      g.tri(a, c, d)
    },
    build() {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new Float32BufferAttribute(p, 3))
      geometry.setAttribute('normal', new Float32BufferAttribute(n, 3))
      geometry.setAttribute('aKey', new Float32BufferAttribute(k, 2))
      geometry.setAttribute('aNear', new Float32BufferAttribute(near, 2))
      geometry.setAttribute('aSpan', new Float32BufferAttribute(spans, 4))
      geometry.setIndex(index)
      geometry.computeBoundingSphere()
      return geometry
    },
  }
  return g
}

/** A natural with the notches for its sharps, rounded along the top edge. */
function whiteKey(g: Builder, l: number, r: number, a: number, b: number) {
  const xs = [l, r]
  const zs = [0, 0]
  if (r - b > 1e-6) {
    xs.push(r, b)
    zs.push(-NOTCH, -NOTCH)
  }
  xs.push(b, a)
  zs.push(-REAR, -REAR)
  if (a - l > 1e-6) {
    xs.push(a, l)
    zs.push(-NOTCH, -NOTCH)
  }
  const m = xs.length
  let area = 0
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m
    area += xs[i] * zs[j] - xs[j] * zs[i]
  }
  const s = Math.sign(area)
  // Outward normals of the edges, and the sum of the two at each corner. All corners are square.
  const ex: number[] = []
  const ez: number[] = []
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m
    const dx = xs[j] - xs[i]
    const dz = zs[j] - zs[i]
    const len = Math.hypot(dx, dz)
    ex.push((s * dz) / len)
    ez.push((-s * dx) / len)
  }
  const cx: number[] = []
  const cz: number[] = []
  for (let i = 0; i < m; i++) {
    const h = (i + m - 1) % m
    cx.push(ex[h] + ex[i])
    cz.push(ez[h] + ez[i])
  }
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m
    let lastI = -1
    let lastJ = -1
    for (let step = 0; step <= ARC + 1; step++) {
      let d = 0
      let y = -WHITE_DROP
      let up = 0
      let out = 1
      if (step <= ARC) {
        const phi = (step / ARC) * (Math.PI / 2)
        d = WHITE_BEVEL * (1 - Math.sin(phi))
        y = -WHITE_BEVEL * (1 - Math.cos(phi))
        up = Math.cos(phi)
        out = Math.sin(phi)
      }
      const vi = g.vertex(xs[i] - d * cx[i], y, zs[i] - d * cz[i], ex[i] * out, up, ez[i] * out)
      const vj = g.vertex(xs[j] - d * cx[j], y, zs[j] - d * cz[j], ex[i] * out, up, ez[i] * out)
      if (step > 0) g.quad(lastI, lastJ, vj, vi)
      lastI = vi
      lastJ = vj
    }
  }
  const contour = xs.map(
    (x, i) => new Vector2(x - WHITE_BEVEL * cx[i], zs[i] - WHITE_BEVEL * cz[i]),
  )
  const top = contour.map((v) => g.vertex(v.x, 0, v.y, 0, 1, 0))
  for (const [p, q, t] of ShapeUtils.triangulateShape(contour, [])) g.tri(top[p], top[q], top[t])
  // The shadow pass draws back faces, so the key must be closed to cast a clean shadow.
  const base = xs.map((x, i) => new Vector2(x, zs[i]))
  const bottom = base.map((v) => g.vertex(v.x, -WHITE_DROP, v.y, 0, -1, 0))
  for (const [p, q, t] of ShapeUtils.triangulateShape(base, [])) {
    g.tri(bottom[p], bottom[q], bottom[t])
  }
}

/** A sharp swept along its side profile, with rounded long edges and a sloped nose. */
function blackKey(g: Builder, x: number) {
  const m = NOSE.length
  const edgeY: number[] = []
  const edgeZ: number[] = []
  for (let j = 0; j < m - 1; j++) {
    const tz = -(NOSE[j + 1][0] - NOSE[j][0])
    const ty = NOSE[j + 1][1] - NOSE[j][1]
    const len = Math.hypot(tz, ty)
    edgeZ.push(ty / len)
    edgeY.push(-tz / len)
  }
  let previous: number[] = []
  let front: number[] = []
  for (let j = 0; j < m; j++) {
    const [depth, y, h] = NOSE[j]
    const z = -depth
    // Average the normals over the nose so the shoulder reads as one rounded surface.
    const lo = Math.max(0, j - 1)
    const hi = Math.min(m - 2, j)
    let ny = edgeY[lo] + edgeY[hi]
    let nz = edgeZ[lo] + edgeZ[hi]
    const len = Math.hypot(ny, nz)
    ny /= len
    nz /= len
    const row: number[] = [g.vertex(x - h, BLACK_BOTTOM, z, -1, 0, 0)]
    // Keep the centre at the original playing height. The crown slopes into a
    // circular shoulder whose tangent matches the parabola at the join.
    const flat = h - BLACK_BEVEL
    const slope = (2 * CROWN) / flat
    const phi0 = Math.atan(slope)
    const radius = BLACK_BEVEL / (1 - Math.sin(phi0))
    for (let side = -1; side <= 1; side += 2) {
      const steps = BLACK_ARC + 3
      for (let k = side < 0 ? 0 : 1; k <= steps; k++) {
        const j = side < 0 ? steps - k : k
        const u = Math.min(j / 3, 1)
        const phi =
          j <= 3 ? Math.atan(u * slope) : phi0 + ((j - 3) / BLACK_ARC) * (Math.PI / 2 - phi0)
        const across = j <= 3 ? flat * u : h - radius * (1 - Math.sin(phi))
        const drop = j <= 3 ? CROWN * u * u : CROWN + radius * (Math.cos(phi0) - Math.cos(phi))
        const c = Math.cos(phi)
        row.push(
          g.vertex(
            x + side * across,
            y - drop * ny,
            z - drop * nz,
            side * Math.sin(phi),
            c * ny,
            c * nz,
          ),
        )
      }
    }
    row.push(g.vertex(x + h, BLACK_BOTTOM, z, 1, 0, 0))
    if (j === 0) front = row
    for (let k = 0; j > 0 && k + 1 < row.length; k++) {
      g.quad(previous[k], previous[k + 1], row[k + 1], row[k])
    }
    if (j > 0) {
      const last = row.length - 1
      g.quad(
        g.copy(previous[0], 0, -1, 0),
        g.copy(previous[last], 0, -1, 0),
        g.copy(row[last], 0, -1, 0),
        g.copy(row[0], 0, -1, 0),
      )
    }
    previous = row
  }
  const face = front.map((i) => g.copy(i, 0, 0, 1))
  const centre = g.vertex(x, BLACK_BOTTOM / 2, -HEAD, 0, 0, 1)
  for (let k = 0; k < face.length; k++) g.tri(centre, face[k], face[(k + 1) % face.length])
  // Close the rear and the bottom too, for the back faces that the shadow pass draws.
  const rear = previous.map((i) => g.copy(i, 0, 0, -1))
  const back = g.vertex(x, BLACK_BOTTOM / 2, -REAR, 0, 0, -1)
  for (let k = 0; k < rear.length; k++) g.tri(back, rear[k], rear[(k + 1) % rear.length])
}

/** A lacquered end block. The front is low beside the naturals, then the
 * upper face climbs to the height of the rail behind the sharps. */
function cheekBlock() {
  const rear = -176
  const bottom = -60
  const rise = 13
  const radius = 2.8
  const half = new Vector3(CHEEK_WIDTH / 2, 31, (SLIP_FRONT - rear) / 2)
  const inner = half.clone().addScalar(-radius)
  const lower = inner.clone().negate()
  const geometry = new BoxGeometry(2 * half.x, 2 * half.y, 2 * half.z, 9, 9, 9)
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const p = new Vector3()
  const n = new Vector3()
  // Redistribute each face grid onto four bevel intervals at either end.
  function inset(v: number, h: number) {
    const u = Math.round((v / h + 1) * 4.5)
    return (u < 5 ? -1 : 1) * (h - (radius * Math.min(u, 9 - u)) / 4)
  }
  for (let i = 0; i < position.count; i++) {
    p.set(
      inset(position.getX(i), half.x),
      inset(position.getY(i), half.y),
      inset(position.getZ(i), half.z),
    )
    n.copy(p)
    p.clamp(lower, inner)
    n.sub(p).normalize()
    p.addScaledVector(n, radius)
    const z = p.z + (SLIP_FRONT + rear) / 2
    const t = Math.min(1, Math.max(0, (-z - 10) / 150))
    const lift = rise * t * t * (3 - 2 * t)
    const fraction = 0.5 + p.y / (2 * half.y)
    const ny = n.y / (1 + lift / (2 * half.y))
    n.set(n.x, ny, n.z + (ny * fraction * rise * 6 * t * (1 - t)) / 150).normalize()
    normal.setXYZ(i, n.x, n.y, n.z)
    position.setXYZ(i, p.x, bottom + fraction * (2 * half.y + lift), z)
  }
  geometry.computeBoundingSphere()
  return geometry
}

/** A strip along x through a profile of [z, y, normal z, normal y] points. */
function sweep(g: Builder, profile: readonly number[], x0: number, x1: number) {
  let lastA = -1
  let lastB = -1
  for (let i = 0; i < profile.length; i += 4) {
    const [z, y, nz, ny] = [profile[i], profile[i + 1], profile[i + 2], profile[i + 3]]
    const a = g.vertex(x0, y, z, 0, ny, nz)
    const b = g.vertex(x1, y, z, 0, ny, nz)
    if (i > 0) g.quad(lastA, lastB, b, a)
    lastA = a
    lastB = b
  }
}

function arc(cz: number, cy: number, r: number, from: number, to: number, steps: number) {
  const out: number[] = []
  for (let i = 0; i <= steps; i++) {
    const angle = (from + ((to - from) * i) / steps) * DEG
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    out.push(cz + r * c, cy + r * s, c, s)
  }
  return out
}

/** A flat face from one point to another, facing towards the hint (z, y). */
function line(z0: number, y0: number, z1: number, y1: number, hz: number, hy: number) {
  let nz = y1 - y0
  let ny = z0 - z1
  if (nz * hz + ny * hy < 0) {
    nz = -nz
    ny = -ny
  }
  return [z0, y0, nz, ny, z1, y1, nz, ny]
}

const TURN_HEAD = /* glsl */ `
uniform sampler2D uKeys;
uniform float uTravel;
uniform vec2 uPivot;
attribute vec2 aKey;
vec2 keyTurn() {
  float angle = uTravel * texelFetch(uKeys, ivec2(int(aKey.x + .5), 0), 0).a;
  return vec2(cos(angle), sin(angle));
}
`
// Turning about +x lowers the front, which lies towards +z from the pivot.
const TURN_NORMAL = /* glsl */ `
#include <beginnormal_vertex>
{
  vec2 turn = keyTurn();
  objectNormal.yz = vec2(objectNormal.y * turn.x - objectNormal.z * turn.y,
    objectNormal.y * turn.y + objectNormal.z * turn.x);
}
`
const TURN_VERTEX = /* glsl */ `
#include <begin_vertex>
{
  vec2 turn = keyTurn();
  vec2 rel = transformed.yz - uPivot;
  transformed.yz = uPivot + vec2(rel.x * turn.x - rel.y * turn.y, rel.x * turn.y + rel.y * turn.x);
}
`
// The hue of a glow at a strength that saturates, so held and struck keys both read as solid.
const KEY_GLOW = /* glsl */ `
vec3 keyGlow(vec3 g) {
  float peak = max(max(g.r, g.g), g.b);
  return g / max(peak, 1e-4) * (1. - exp(-5. * peak));
}
`
const GLOW_HEAD = /* glsl */ `
uniform float uHalf;
uniform float uSpill;
attribute vec2 aNear;
attribute vec4 aSpan;
varying vec3 vGlow;
varying vec3 vSpill;
varying vec4 vSpan;
varying float vX;
varying float vDepth;
varying float vEdge;
${KEY_GLOW}
vec3 nearGlow(float index) {
  return index > -.5 ? keyGlow(texelFetch(uKeys, ivec2(int(index + .5), 0), 0).rgb) : vec3(0.);
}
`
// A sounding natural spills onto the nearest naturals only, fading out across one key width.
// The rest normal tells the bevels apart: they are the only faces that lean partly sideways.
const GLOW_VERTEX = /* glsl */ `
{
  vGlow = texelFetch(uKeys, ivec2(int(aKey.x + .5), 0), 0).rgb;
  float side = clamp((position.x - aKey.y) / uHalf, -1., 1.);
  float toAbove = smoothstep(-1., 1., side);
  float toBelow = 1. - toAbove;
  vSpill = uSpill * (nearGlow(aNear.x) * toBelow * toBelow
    + nearGlow(aNear.y) * toAbove * toAbove);
  vSpan = aSpan;
  vX = position.x;
  vDepth = -position.z;
  vEdge = abs(normal.x);
}
`
const GLOW_FRAGMENT_HEAD = /* glsl */ `
uniform float uGlowGain;
uniform float uTint;
uniform float uWhiten;
uniform float uFront;
uniform vec2 uFall;
uniform vec3 uEdge;
uniform vec2 uOcclusion;
varying vec3 vGlow;
varying vec3 vSpill;
varying vec4 vSpan;
varying float vX;
varying float vDepth;
varying float vEdge;
${KEY_GLOW}
// The light of the notes reaches the key under it and fades out over the next key, whatever its
// own range. Only the distance along x counts, so the whole length of the key is lit.
float keyReach(vec3 toLight) {
  float over = max(abs(dot(toLight, viewMatrix[0].xyz)) - 6., 0.) / 21.;
  return exp(-over * over);
}
// The glow enters a key from the strike line behind it and dies out towards the front.
float glowReach() {
  return smoothstep(uFall.x, uFall.y, vDepth);
}
`
// A sounding key takes on the hue of its glow near the back, so a white key turns pale there.
const GLOW_COLOR = /* glsl */ `
#include <color_fragment>
{
  float peak = max(max(vGlow.r, vGlow.g), vGlow.b);
  vec3 hue = vGlow / max(peak, 1e-4);
  diffuseColor.rgb *= mix(vec3(1.), hue, clamp(peak * 4., 0., 1.) * uTint * glowReach());
}
`
// Whitening moves the hue towards its peak where the glow is strongest, so the back of a white
// key reads white-hot. The glow also fades in from both sides of the key, so it has no hard edge.
const GLOW_EMISSION = /* glsl */ `
#include <emissivemap_fragment>
{
  float reach = glowReach();
  reach *= reach;
  vec2 sides = vDepth > ${NOTCH.toFixed(2)} ? vSpan.zw : vSpan.xy;
  float inset = min(vX - sides.x, sides.y - vX);
  float soft = mix(.3, 1., smoothstep(0., 5., inset));
  vec3 glow = keyGlow(vGlow) + vSpill;
  glow = mix(glow, max(max(glow.r, glow.g), glow.b) * vec3(1., .84, .56), uWhiten * reach);
  totalEmissiveRadiance += glow * mix(uFront, 1., reach) * soft * uGlowGain;
  float bevel = smoothstep(.12, .45, vEdge) * (1. - smoothstep(.75, .98, vEdge));
  totalEmissiveRadiance += uEdge * bevel;
}
`
/*
 * Ambient occlusion of the key tops, from the position on the key. Behind the front of the sharps
 * a natural sits in a channel between two of them, and the last 30 mm sit under the fallboard. The
 * shadow map cannot show either: both occluders block a wide part of the sky, not one light.
 */
const OCCLUSION = /* glsl */ `
#include <aomap_fragment>
{
  float occlusion = (1. - uOcclusion.x * smoothstep(40., 80., vDepth))
    * (1. - uOcclusion.y * smoothstep(118., 140., vDepth));
  reflectedLight.directDiffuse *= occlusion;
  reflectedLight.indirectDiffuse *= occlusion;
  reflectedLight.directSpecular *= occlusion;
  reflectedLight.indirectSpecular *= occlusion;
}
`
const POINT_INFO = 'getPointLightInfo( pointLight, geometryPosition, directLight );'
const POINT_REACH = '\ndirectLight.color *= keyReach(pointLight.position - geometryPosition);'

interface Shader {
  vertexShader: string
  fragmentShader: string
  uniforms: Record<string, IUniform>
}

type Shared = Record<'uKeys' | 'uTravel' | 'uPivot', IUniform>

interface KeyLook {
  /** Emission at full glow, and the share of it that runs to white. */
  gain: number
  whiten: number
  /** The share of the glow that tints the albedo. */
  tint: number
  /** Emission at the front, and the depths in mm over which it rises to full towards the back. */
  front: number
  fall: readonly [number, number]
  /** A soft light along the rounded top edges, linear. */
  edge: readonly [number, number, number]
  /** The glow of a neighbour at the near edge. */
  spill: number
  /** Half the width of the key at its front. */
  half: number
  /** Occlusion by the sharps either side and by the fallboard. */
  occlusion: readonly [number, number]
}

function glowing(material: MeshPhysicalMaterial, shared: Shared, look: KeyLook) {
  const own = {
    uGlowGain: { value: look.gain },
    uWhiten: { value: look.whiten },
    uTint: { value: look.tint },
    uFront: { value: look.front },
    uFall: { value: new Vector2(look.fall[0], look.fall[1]) },
    uEdge: { value: new Vector3(...look.edge) },
    uSpill: { value: look.spill },
    uHalf: { value: look.half },
    uOcclusion: { value: new Vector2(look.occlusion[0], look.occlusion[1]) },
  }
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, shared, own)
    const lights = ShaderChunk.lights_fragment_begin.replace(
      POINT_INFO,
      () => POINT_INFO + POINT_REACH,
    )
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + TURN_HEAD + GLOW_HEAD)
      .replace('#include <beginnormal_vertex>', TURN_NORMAL)
      .replace('#include <begin_vertex>', TURN_VERTEX + GLOW_VERTEX)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLOW_FRAGMENT_HEAD)
      .replace('#include <color_fragment>', GLOW_COLOR)
      .replace('#include <emissivemap_fragment>', GLOW_EMISSION)
      .replace('#include <lights_fragment_begin>', () => lights)
      .replace('#include <aomap_fragment>', OCCLUSION)
  }
  return material
}

const SHEEN_VERTEX_HEAD = /* glsl */ `
varying float vSheenX;
`
const SHEEN_FRAGMENT_HEAD = /* glsl */ `
uniform vec3 uSheenColor;
uniform vec3 uSheenDir;
uniform vec2 uSheenPower;
uniform float uSheenVary;
varying float vSheenX;
`
/*
 * There is no environment map, so the broad soft light of the room that a glossy edge mirrors is
 * added here: a sharp and a wide lobe about one direction, with a level that drifts along x.
 */
const SHEEN_FRAGMENT = /* glsl */ `
#include <emissivemap_fragment>
{
  vec3 toEye = isOrthographic ? vec3(0., 0., 1.) : normalize(vViewPosition);
  vec3 mirrored = reflect(-toEye, normal);
  float facing = max(dot(mirrored, normalize((viewMatrix * vec4(uSheenDir, 0.)).xyz)), 0.);
  float lobe = pow(facing, uSheenPower.x) + .25 * pow(facing, uSheenPower.y);
  float x = vSheenX;
  float drift = .5 + .5 * sin(x * .0093 + 1.7 * sin(x * .0041 + .6));
  totalEmissiveRadiance += uSheenColor * lobe * (1. - uSheenVary * drift);
}
`

function sheen(
  material: MeshPhysicalMaterial,
  color: readonly [number, number, number],
  direction: readonly [number, number, number],
  sharp: number,
  wide: number,
  vary: number,
  extend?: (shader: Shader) => void,
) {
  const uniforms = {
    uSheenColor: { value: new Vector3(...color) },
    uSheenDir: { value: new Vector3(...direction).normalize() },
    uSheenPower: { value: new Vector2(sharp, wide) },
    uSheenVary: { value: vary },
  }
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + SHEEN_VERTEX_HEAD)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSheenX = position.x;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + SHEEN_FRAGMENT_HEAD)
      .replace('#include <emissivemap_fragment>', SHEEN_FRAGMENT)
    extend?.(shader)
  }
  // Programs are shared by the text of `onBeforeCompile`, which is the same for every sheen.
  material.customProgramCacheKey = () => 'sheen:' + (extend?.toString() ?? '')
  return material
}

const LIP_HEAD = /* glsl */ `
uniform sampler2D uLipGlow;
uniform float uLipCap;
uniform float uLipGain;
`
/*
 * The bead is a mirror, so from low at the side it mirrors the key light as one hot line. Its
 * specular is capped at a dim level, and the cap rises with the light of the notes near each
 * point, so the bead only flares up where keys sound.
 */
const LIP_LIGHT = /* glsl */ `
#include <lights_fragment_end>
{
  float u = (vSheenX + ${HALF.toFixed(2)}) / ${(SLOTS * STEP).toFixed(2)};
  vec3 near = texture(uLipGlow, vec2(u, .5)).rgb * ${LIP_SCALE.toFixed(1)};
  vec3 cap = vec3(uLipCap) + near * 3.;
  reflectedLight.directSpecular = min(reflectedLight.directSpecular, cap);
  reflectedLight.indirectSpecular = min(reflectedLight.indirectSpecular, cap);
  totalEmissiveRadiance += near * uLipGain;
}
`

/*
 * The mirrored ray meets the panel in the plane z = -1200. The panel has a soft inner end and a
 * crisp outer end, and there is one on each side.
 */
/*
 * The polished case mirrors a soft panel that stands beside the key light, on the side the light
 * comes from. A light from straight above leaves only a trace of it.
 */
const SOFTBOX = /* glsl */ `
float lean() {
  #if NUM_SPOT_LIGHTS > 0
    return dot(spotLights[0].direction, viewMatrix[0].xyz);
  #else
    return 0.;
  #endif
}
vec3 softbox(float x) {
  #if NUM_SPOT_LIGHTS > 0
    float k = lean();
    float near = smoothstep(80., 480., x * sign(k));
    float seen = abs(k) / (k * k + .06) * (1. - .75 * smoothstep(.45, .65, abs(k)));
    return spotLights[0].color * (.0016 + .033 * seen * (.03 + .97 * near));
  #else
    return vec3(0.);
  #endif
}
`
const SLIP_PANEL = /* glsl */ `
#include <lights_fragment_end>
{
  // Only a light that leans far over reaches the slip in front of the keys.
  totalEmissiveRadiance += softbox(vSlip.x) * .4 * smoothstep(.28, .36, abs(lean()));
  vec3 ray = reflect(normalize(vSlip - cameraPosition), vec3(0., 1., 0.));
  if (ray.z < -.05) {
    vec3 hit = vSlip + ray * ((-1200. - vSlip.z) / ray.z);
    float along = smoothstep(1500., 3300., abs(hit.x)) * (1. - smoothstep(3800., 4050., abs(hit.x)));
    float up = smoothstep(500., 760., hit.y) * (1. - smoothstep(1500., 1800., hit.y));
    #if NUM_SPOT_LIGHTS > 0
      vec3 room = spotLights[0].color / max(1e-3, max(spotLights[0].color.r, spotLights[0].color.b));
    #else
      vec3 room = vec3(1.);
    #endif
    // Only the flat top mirrors it; the front of the slip faces the player.
    float top = 1. - smoothstep(31., 35., vSlip.z);
    totalEmissiveRadiance += room * vec3(.045, .052, .067) * along * up * top;
  }
}
`

/** The shadow pass must turn the keys too. */
function turningDepth(shared: Shared) {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking })
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, shared)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + TURN_HEAD)
      .replace('#include <begin_vertex>', TURN_VERTEX)
  }
  return material
}

export function createPiano(): Piano {
  const keys = layout()
  // Per key: glow in rgb and depression in a.
  const data = new Float32Array(KEYS * 4)
  const keyTexture = new DataTexture(data, KEYS, 1, RGBAFormat, FloatType)
  keyTexture.minFilter = NearestFilter
  keyTexture.magFilter = NearestFilter
  keyTexture.needsUpdate = true
  const shared: Shared = {
    uKeys: { value: keyTexture },
    uTravel: { value: KEY_TRAVEL },
    uPivot: { value: new Vector2(PIVOT_Y, PIVOT_Z) },
  }

  // The light of the notes along the lip, one texel per white-key slot, filtered between them.
  const lipData = new Uint8Array(SLOTS * 4)
  const lipRaw = new Float32Array(SLOTS * 3)
  const lipTexture = new DataTexture(lipData, SLOTS, 1, RGBAFormat, UnsignedByteType)
  lipTexture.minFilter = LinearFilter
  lipTexture.magFilter = LinearFilter
  lipTexture.needsUpdate = true
  const slotOf = new Uint8Array(KEYS)
  keys.forEach((key, i) => {
    slotOf[i] = Math.min(SLOTS - 1, Math.max(0, Math.floor((key.x + HALF) / STEP)))
  })

  const whites = builder()
  const blacks = builder()
  keys.forEach((key, i) => {
    const g = key.black ? blacks : whites
    g.key = i
    g.centre = key.x
    g.below = key.below
    g.above = key.above
    g.span = [key.l, key.r, key.a, key.b]
    if (key.black) blackKey(g, key.x)
    else whiteKey(g, key.l, key.r, key.a, key.b)
  })

  // The glow runs white-hot under the strike line and is gone by the middle of the key.
  const ivory = glowing(
    new MeshPhysicalMaterial({
      color: 0xe0deda,
      roughness: 0.5,
      clearcoat: 0.12,
      clearcoatRoughness: 0.4,
      specularIntensity: 0.4,
    }),
    shared,
    {
      gain: 2.3,
      whiten: 0.55,
      tint: 0.6,
      front: 0.1,
      fall: [-10, 150],
      edge: [0, 0, 0],
      spill: 0.26,
      half: STEP / 2,
      occlusion: [0.22, 0.72],
    },
  )
  // A sounding sharp stays dark: only its back, close to the flare on the lip, catches warm light.
  const ebony = glowing(
    new MeshPhysicalMaterial({
      roughness: 0.39,
      specularIntensity: 0.48,
      clearcoat: 0.21,
      clearcoatRoughness: 0.32,
    }),
    shared,
    {
      gain: 0.9,
      whiten: 0,
      tint: 0,
      front: 0.4,
      fall: [60, REAR],
      edge: [0.003, 0.0032, 0.004],
      spill: 0,
      half: BLACK_WIDTH / 2,
      occlusion: [0, 0.35],
    },
  )
  // Linear albedo for tops of sRGB (24, 21, 25) to (28, 25, 30) under the concert light.
  ebony.color.setRGB(0.032, 0.026, 0.027)
  const depth = turningDepth(shared)

  const lacquer = new MeshPhysicalMaterial({
    color: 0x070708,
    roughness: 0.31,
    specularIntensity: 0.34,
    clearcoat: 0.26,
    clearcoatRoughness: 0.27,
  })
  // No diffuse and no specular lobe: only the soft panel beside the key light shows in the case.
  const matte = new MeshPhysicalMaterial({
    color: 0x000000,
    roughness: 1,
    specularIntensity: 0,
  })
  matte.onBeforeCompile = (shader: Shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlip;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlip = position;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlip;')
        .replace('#include <lights_pars_begin>', '#include <lights_pars_begin>\n' + SOFTBOX)
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // The lid behind the edge of the rail stays black, so the notes fall in front of nothing.
        totalEmissiveRadiance += softbox(vSlip.x) * smoothstep(-168., -164., vSlip.z);`,
      )
  }
  const lipUniforms = {
    uLipGlow: { value: lipTexture },
    uLipCap: { value: 0.085 },
    uLipGain: { value: 0.9 },
  }
  const lipMaterial = sheen(
    new MeshPhysicalMaterial({
      color: 0x91939c,
      metalness: 1,
      roughness: 0.22,
      // A faint base so the edge still reads where nothing reflects in it.
      emissive: 0x16161a,
    }),
    [0.24, 0.25, 0.29],
    [0, 1, 0.25],
    72,
    13,
    0.48,
    (shader) => {
      Object.assign(shader.uniforms, lipUniforms)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + LIP_HEAD)
        .replace('#include <lights_fragment_end>', LIP_LIGHT)
    },
  )
  // The keyslip is polished and mirrors a soft panel that stands far behind the piano, so it stays
  // black from above and shows a long cool streak from low at the side. It has no specular lobe of
  // its own: the key light above would turn its broad top grey.
  const slipMaterial = sheen(
    new MeshPhysicalMaterial({
      color: 0x030304,
      roughness: 1,
      specularIntensity: 0,
    }),
    [0.009, 0.011, 0.016],
    [0, 0.35, -1],
    3,
    2,
    0.3,
    (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSlip;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlip = position;')
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSlip;')
        .replace('#include <lights_pars_begin>', '#include <lights_pars_begin>\n' + SOFTBOX)
        .replace('#include <lights_fragment_end>', SLIP_PANEL)
    },
  )
  const feltMaterial = new MeshPhysicalMaterial({
    color: 0x120304,
    roughness: 1,
    specularIntensity: 0,
  })
  // A thin dim bead on the slip, a little in front of the keys.
  const lineMaterial = new MeshPhysicalMaterial({
    color: 0x000000,
    roughness: 0.45,
    specularIntensity: 0.25,
    emissive: 0x0c0c0e,
  })

  // The fallboard leans back from the ends of the keys up to the lip, where the notes land.
  const body = builder()
  // A strip of dark red felt lies along the backs of the white keys.
  const felt = builder()
  sweep(felt, line(-151.9, -8, -156.65, 2.5, 1, 0), -CHEEK, CHEEK)
  // Only the crest of the rolled brass rail catches light. Its highest
  // point stays at the strike line (z = -161, y = 14).
  const lip = builder()
  const crest = arc(-161, 12.85, 1.15, 0, 180, 16)
  sweep(lip, crest, -CHEEK, CHEEK)
  sweep(body, line(-156.65, 2.5, -159.85, 12.85, 1, 0), -CHEEK, CHEEK)
  sweep(body, line(-162.15, 12.85, -176, 10.8, 0, 1), -CHEEK, CHEEK)
  sweep(body, line(-176, 10.8, -330, 10.8, 0, 1), -CHEEK, CHEEK)

  // Set the slip between the cheeks. A fine quirk separates its back
  // roundover from the wider flat face and a larger radius rolls down the front.
  const slipEdge = builder()
  const slip = builder()
  const slipLine = builder()
  sweep(body, line(1.4, -28, 1.4, -9.7, -1, 0), -CHEEK, CHEEK)
  sweep(slipEdge, arc(2.6, -9.7, 1.2, 180, 90, 6), -CHEEK, CHEEK)
  sweep(slip, line(2.6, -8.5, 6, -8.5, 0, 1), -CHEEK, CHEEK)
  sweep(
    slipLine,
    arc(6.55, -8.5, 0.55, 180, 360, 8).map((v, i) => (i % 4 > 1 ? -v : v)),
    -CHEEK,
    CHEEK,
  )
  sweep(slip, line(7.1, -8.5, SLIP_FRONT - 3, -8.5, 0, 1), -CHEEK, CHEEK)
  sweep(slip, arc(SLIP_FRONT - 3, -11.5, 3, 90, 0, 10), -CHEEK, CHEEK)
  sweep(slip, line(SLIP_FRONT, -11.5, SLIP_FRONT, -60, 1, 0), -CHEEK, CHEEK)
  const cheekGeometry = cheekBlock()

  const object = new Group()
  object.name = 'piano'
  const geometries = [
    whites.build(),
    blacks.build(),
    body.build(),
    lip.build(),
    cheekGeometry,
    slipEdge.build(),
    slip.build(),
    slipLine.build(),
    felt.build(),
  ]
  const parts = [
    new Mesh(geometries[0], ivory),
    new Mesh(geometries[1], ebony),
    new Mesh(geometries[2], matte),
    new Mesh(geometries[3], lipMaterial),
    new Mesh(cheekGeometry, lacquer),
    new Mesh(cheekGeometry, lacquer),
    new Mesh(geometries[5], lacquer),
    new Mesh(geometries[6], slipMaterial),
    new Mesh(geometries[7], lineMaterial),
    new Mesh(geometries[8], feltMaterial),
  ]
  parts[0].customDepthMaterial = depth
  parts[1].customDepthMaterial = depth
  parts[4].position.x = -CHEEK - CHEEK_WIDTH / 2
  parts[5].position.x = CHEEK + CHEEK_WIDTH / 2
  for (const part of parts) {
    part.castShadow = true
    part.receiveShadow = true
    object.add(part)
  }

  return {
    object,
    update(travel: Float32Array, glow: KeyGlow) {
      for (let i = 0; i < KEYS; i++) {
        data[i * 4] = glow[i * 3] || 0
        data[i * 4 + 1] = glow[i * 3 + 1] || 0
        data[i * 4 + 2] = glow[i * 3 + 2] || 0
        data[i * 4 + 3] = Math.min(1.2, Math.max(0, travel[i * 2] || 0))
      }
      keyTexture.needsUpdate = true

      // Each slot takes the brightest key over it, and half of its neighbours, so the light on
      // the lip spreads about one key either way.
      lipRaw.fill(0)
      for (let i = 0; i < KEYS; i++) {
        const o = slotOf[i] * 3
        for (let c = 0; c < 3; c++) lipRaw[o + c] = Math.max(lipRaw[o + c], data[i * 4 + c])
      }
      for (let s = 0; s < SLOTS; s++) {
        for (let c = 0; c < 3; c++) {
          const below = s > 0 ? lipRaw[(s - 1) * 3 + c] : 0
          const above = s < SLOTS - 1 ? lipRaw[(s + 1) * 3 + c] : 0
          const v = Math.max(lipRaw[s * 3 + c], 0.5 * Math.max(below, above))
          lipData[s * 4 + c] = Math.min(255, Math.round((v / LIP_SCALE) * 255))
        }
        lipData[s * 4 + 3] = 255
      }
      lipTexture.needsUpdate = true
    },
    dispose() {
      for (const geometry of geometries) geometry.dispose()
      for (const material of [
        ivory,
        ebony,
        depth,
        lacquer,
        matte,
        lipMaterial,
        slipMaterial,
        lineMaterial,
        feltMaterial,
      ]) {
        material.dispose()
      }
      keyTexture.dispose()
      lipTexture.dispose()
    },
  }
}

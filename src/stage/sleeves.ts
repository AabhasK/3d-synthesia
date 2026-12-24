import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  RepeatWrapping,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  Vector2,
  Vector3,
} from 'three'
import type { IUniform, Material } from 'three'
import { ease, pulse } from '@openpiano/motion'
import type { Clothes } from '../contract'
import { gridNormals } from './hand-mesh'
import type { HandShape, Section } from './hand-mesh'

/** Value noise and derivative bump mapping, shared by the skin and cloth shaders. */
export const surfaceDetail = /* glsl */ `
float detailHash(vec3 p) {
  p = fract(p * .1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float detailNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3. - 2. * f);
  vec2 e = vec2(1., 0.);
  float x00 = mix(detailHash(i), detailHash(i + e.xyy), f.x);
  float x10 = mix(detailHash(i + e.yxy), detailHash(i + e.xxy), f.x);
  float x01 = mix(detailHash(i + e.yyx), detailHash(i + e.xyx), f.x);
  float x11 = mix(detailHash(i + e.yxx), detailHash(i + e.xxx), f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}
// Tilt n by the screen-space gradient of the height h (mm) over the surface at p (mm).
vec3 detailRelief(vec3 p, vec3 n, float h) {
  vec3 dx = dFdx(p);
  vec3 dy = dFdy(p);
  vec3 r1 = cross(dy, n);
  vec3 r2 = cross(n, dx);
  float det = dot(dx, r1);
  if (abs(det) < 1e-9) return n;
  vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * n - grad);
}
`

const clothPars = /* glsl */ `
varying vec3 vCloth;
varying float vClothZ;
uniform float uKind;
uniform float uUnits;
uniform float uPitch;
uniform float uSpan;
uniform float uHem;
uniform float uPlacket;
uniform float uSide;
uniform float uRadius;
float clothHeight;
${surfaceDetail}
float clothLine(float d, float width) {
  float f = max(fwidth(d), 1e-3);
  return 1. - smoothstep(width - f, width + f, abs(d));
}
`

// vCloth.x counts pattern repeats around the tube, vCloth.y is millimetres along it and vCloth.z
// is the depth of a fold. A button uses its local x and z, and its height in vCloth.z instead.
const clothPattern = /* glsl */ `
float clothShade = 1.;
clothHeight = 0.;
if (uKind < 2.5) {
  float ac = vCloth.x;
  float al = vCloth.y / uPitch;
  float fine = 1. - smoothstep(.2, .5, max(fwidth(ac), fwidth(al)));
  if (uKind < .5) {
    // Cotton: a fine twill with slubbed threads.
    float twill = sin(6.2832 * (ac + al));
    float slub = detailNoise(vec3(ac * .07, al * 1.6, 3.)) - .5;
    float fibre = detailNoise(vec3(ac * .8, al * .8, 9.)) - .5;
    clothHeight = (.012 * twill + .025 * fibre) * fine + .03 * slub;
    clothShade = .97 + .06 * slub + (.03 * twill + .06 * fibre) * fine;
    // Small creases live in the normal only, so the outline of the sleeve stays smooth. They run
    // on the bias like the long folds. A cuff is interfaced and stays flat.
    float crease = detailNoise(vec3((ac + al * .6) * .09, (al - ac * .3) * .03, 17.));
    float crinkle = detailNoise(vec3(ac * .22, al * .16, 23.)) - .5;
    clothHeight += (.9 * crease + .25 * crinkle) * (1. - .85 * uHem);
  } else {
    float rib = .5;
    float column = ac;
    if (uKind > 1.5) {
      float coarse = 1. - smoothstep(.15, .4, fwidth(ac));
      rib = mix(.5, smoothstep(-.45, .45, cos(6.2832 * ac)), coarse);
      column = ac * 2.;
    }
    // Stockinette: each stitch is a V of two legs.
    float cx = fract(column) - .5;
    float leg = 1. - smoothstep(.04, .2, abs(abs(cx) - .25));
    float loop = leg * sin(3.1416 * fract(al + abs(cx) * 1.1));
    float fuzz = detailNoise(vec3(column * 2.7, al * 2.7, 5.)) - .5;
    float knit = (.42 * (loop - .3) + .12 * fuzz) * fine;
    clothHeight = knit;
    // Yarn of several shades, and dark gaps between the stitches.
    float heather = detailNoise(vec3(column * 1.3, al * .45, 31.)) - .5;
    clothShade = .9 + (.62 * (loop - .3) + .16 * fuzz) * fine + .22 * heather;
    if (uKind > 1.5) {
      clothHeight = 1.1 * rib + knit * (.4 + .6 * rib);
      clothShade *= .5 + .58 * rib;
    }
  }
  clothShade *= 1. - .6 * vCloth.z;
  if (uHem > .5) {
    float edge = min(vCloth.y, uSpan - vCloth.y);
    float around = vCloth.x / uUnits * 6.2832;
    float stitch = fract(around * uRadius / 2.4);
    float dash = smoothstep(.15, .3, stitch) * (1. - smoothstep(.6, .75, stitch));
    // One row of topstitching, near the opening at the hand.
    float line = clothLine(edge - 4., .4);
    clothShade *= .85 + .15 * smoothstep(0., 1.5, edge);
    clothShade *= 1. - .14 * line + .1 * line * dash;
    clothHeight += .05 * line * (dash - .6);
    if (uPlacket > -9.) {
      float gap = atan(sin(around - uPlacket), cos(around - uPlacket)) * uRadius * uSide;
      float opening = clothLine(gap - 7.5, .5);
      float along = fract(vCloth.y / 2.4);
      float seam = clothLine(gap - 5., .3) * smoothstep(.15, .3, along);
      clothShade *= 1. - .4 * opening - .1 * seam;
      clothHeight -= .2 * opening;
    }
  }
} else {
  vec2 q = abs(vCloth.xy);
  float hole = length(q - 1.29);
  float top = smoothstep(.9, 1.1, vCloth.z);
  clothShade = 1. - .8 * top * (1. - smoothstep(.39, .69, hole));
}
diffuseColor.rgb *= clothShade;
`
const clothVertexPars = /* glsl */ `
attribute vec3 aCloth;
varying vec3 vCloth;
varying float vClothZ;
`
const clothVertex = /* glsl */ `
vCloth = aCloth;
vClothZ = (modelMatrix * vec4(transformed, 1.)).z;
`
const clothNormal = /* glsl */ `
normal = detailRelief(-vViewPosition, normal, clothHeight);
`
// The sleeve runs on out of frame towards the body, which the lights never reach. The fade is
// in world z and ignores the lights, so it is the same in every preset.
const clothFade = /* glsl */ `
outgoingLight *= 1. - smoothstep(260., 420., vClothZ);
`

type Profile = [w: number, h: number, x: number, y: number, cavity: number]
type Shape = (t: number, a: number) => Profile

const TAU = 2 * Math.PI
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** A tube swept along a curve. Its cross-sections are fixed at build time, so folds stay put. */
class Tube {
  readonly geometry = new BufferGeometry()
  /** Pattern repeats around the tube. */
  readonly units: number
  /** Mean radius in millimetres. */
  readonly radius: number
  private readonly rows: number
  private readonly around: number
  private readonly profile: Float32Array
  private readonly position: BufferAttribute
  private readonly normal: BufferAttribute
  private readonly times: Float32Array
  private readonly point = new Vector3()
  private readonly ahead = new Vector3()
  private readonly behind = new Vector3()
  private readonly tangent = new Vector3()
  private readonly lat = new Vector3()
  private readonly depth = new Vector3()

  constructor(
    rows: number,
    around: number,
    shape: Shape,
    period: number,
    span: number,
    grid?: Int16Array,
  ) {
    this.rows = rows
    this.around = around
    const ring = around + 1
    const count = rows * ring
    const profile = (this.profile = new Float32Array(count * 2))
    const cloth = new Float32Array(count * 3)
    this.times = new Float32Array(rows)
    const uv = new Float32Array(count * 2)
    let girth = 0
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1)
      this.times[r] = grid ? (grid[4 * r * ring + 2] - grid[2]) / (32 * span) : t
      for (let j = 0; j < around; j++) {
        const a = (j / around) * TAU
        const [w, h, x, y, cavity] = shape(t, a)
        const v = r * ring + j
        profile[2 * v] = x + Math.cos(a) * w
        profile[2 * v + 1] = y + Math.sin(a) * h
        cloth[3 * v + 1] = this.times[r] * span
        cloth[3 * v + 2] = cavity
        if (j > 0) {
          const du = profile[2 * v] - profile[2 * v - 2]
          girth += Math.hypot(du, profile[2 * v + 1] - profile[2 * v - 1])
        }
      }
      const first = r * ring
      const last = first + around
      profile[2 * last] = profile[2 * first]
      profile[2 * last + 1] = profile[2 * first + 1]
      cloth[3 * last + 1] = cloth[3 * first + 1]
      cloth[3 * last + 2] = cloth[3 * first + 2]
      girth += Math.hypot(
        profile[2 * last] - profile[2 * last - 2],
        profile[2 * last + 1] - profile[2 * last - 1],
      )
    }
    girth /= rows
    this.radius = girth / TAU
    // A whole number of repeats keeps the pattern continuous across the seam.
    this.units = Math.max(1, Math.round(girth / period))
    for (let r = 0; r < rows; r++) {
      for (let j = 0; j <= around; j++) {
        const v = r * ring + j
        cloth[3 * v] = (j / around) * this.units
        uv[2 * v] = (4 * j) / around
        uv[2 * v + 1] = this.times[r] * 7
      }
    }
    this.position = new BufferAttribute(new Float32Array(count * 3), 3)
    this.position.setUsage(DynamicDrawUsage)
    this.normal = new BufferAttribute(new Float32Array(count * 3), 3)
    this.normal.setUsage(DynamicDrawUsage)
    this.geometry.setAttribute('position', this.position)
    this.geometry.setAttribute('normal', this.normal)
    if (grid) this.geometry.setAttribute('uv', new BufferAttribute(uv, 2))
    this.geometry.setAttribute('aCloth', new BufferAttribute(cloth, 3))
    const index: number[] = []
    for (let r = 0; r < rows - 1; r++) {
      for (let j = 0; j < around; j++) {
        const a = r * ring + j
        const c = a + ring
        index.push(a, a + 1, c, a + 1, c + 1, c)
      }
    }
    this.geometry.setIndex(index)
  }

  vertex(row: number, column: number) {
    return row * (this.around + 1) + column
  }

  surface(curve: CatmullRomCurve3) {
    const pos = this.position.array as Float32Array
    const { profile, point, ahead, behind, tangent, lat, depth, rows, around } = this
    const ring = around + 1
    for (let r = 0; r < rows; r++) {
      const t = this.times[r]
      curve.getPoint(t, point)
      curve.getPoint(Math.min(1, t + 0.002), ahead)
      curve.getPoint(Math.max(0, t - 0.002), behind)
      tangent.subVectors(ahead, behind).normalize()
      lat.set(1, 0, 0).addScaledVector(tangent, -tangent.x)
      if (lat.lengthSq() < 1e-6) lat.set(0, 0, 1).addScaledVector(tangent, -tangent.z)
      lat.normalize()
      depth.crossVectors(tangent, lat)
      for (let j = 0; j <= around; j++) {
        const v = r * ring + j
        const u = profile[2 * v]
        const w = profile[2 * v + 1]
        pos[3 * v] = point.x + u * lat.x + w * depth.x
        pos[3 * v + 1] = point.y + u * lat.y + w * depth.y
        pos[3 * v + 2] = point.z + u * lat.z + w * depth.z
      }
    }
    gridNormals(pos, this.normal.array as Float32Array, rows, around)
    this.position.needsUpdate = true
    this.normal.needsUpdate = true
  }

  readVertex(v: number, position: Vector3, normal: Vector3) {
    position.fromBufferAttribute(this.position, v)
    normal.fromBufferAttribute(this.normal, v)
  }
}

interface Finish {
  color: Color
  roughness: number
  sheen: number
  sheenColor: Color
  sheenRoughness: number
}

const cotton: Finish = {
  color: new Color(0.57, 0.59, 0.615),
  roughness: 0.86,
  sheen: 0.12,
  sheenColor: new Color(0.56, 0.57, 0.59),
  sheenRoughness: 0.6,
}
const navy: Finish = {
  color: new Color(0.011, 0.018, 0.05),
  roughness: 0.78,
  sheen: 0.7,
  sheenColor: new Color(0.12, 0.15, 0.26),
  sheenRoughness: 0.5,
}
const wool: Finish = {
  color: new Color(0.062, 0.074, 0.105),
  roughness: 0.96,
  sheen: 0.6,
  sheenColor: new Color(0.13, 0.15, 0.2),
  sheenRoughness: 0.45,
}
// Sheen stays above 0 with a black colour so that the button shares the cloth program.
const pearl: Finish = {
  color: new Color(0.6, 0.6, 0.58),
  roughness: 0.3,
  sheen: 0.01,
  sheenColor: new Color(0, 0, 0),
  sheenRoughness: 0.5,
}

const WOVEN = 0
const KNIT = 1
const RIB = 2
const BUTTON = 3
/**
 * How far inside the opening of a sleeve the skin stops being drawn. Deep enough that the opening
 * never shows the cut, even with the wrist bent, and the hidden arm cannot poke through the cloth.
 */
const COVER_MARGIN = 24

interface Weave {
  kind: number
  units: number
  radius: number
  pitch: number
  span: number
  hem?: boolean
  placket?: number
  side?: number
}

// Every piece of every outfit compiles to the same program. Only uniforms differ, so changing
// clothes never waits for a shader.
function clothMaterial(finish: Finish, weave: Weave) {
  const material = new MeshPhysicalMaterial({ ...finish, metalness: 0, side: DoubleSide })
  const uniforms: Record<string, IUniform> = {
    uKind: { value: weave.kind },
    uUnits: { value: weave.units },
    uPitch: { value: weave.pitch },
    uSpan: { value: weave.span },
    uHem: { value: weave.hem ? 1 : 0 },
    uPlacket: { value: weave.placket ?? -10 },
    uSide: { value: weave.side ?? 1 },
    uRadius: { value: weave.radius },
  }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + clothVertexPars)
      .replace('#include <begin_vertex>', '#include <begin_vertex>' + clothVertex)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + clothPars)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + clothPattern)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>' + clothNormal)
      .replace('#include <opaque_fragment>', clothFade + '#include <opaque_fragment>')
  }
  material.customProgramCacheKey = () => 'openpiano-cloth'
  return material
}

function tubeMaterial(finish: Finish, kind: number, tube: Tube, pitch: number, span: number) {
  return clothMaterial(finish, { kind, units: tube.units, radius: tube.radius, pitch, span })
}

interface Rig {
  readonly wrist: Vector3
  readonly elbow: Vector3
  readonly shoulder: Vector3
  /** From the wrist towards the elbow. */
  readonly axis: Vector3
  posed: boolean
}

interface Outfit {
  readonly group: Group
  readonly update: () => void
  /** Bind-pose z past which the sleeve hides the arm. Skin beyond it is not drawn. */
  readonly cover: number
}

function addMesh(group: Group, geometry: BufferGeometry, material: Material) {
  const mesh = new Mesh(geometry, material)
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.frustumCulled = false
  group.add(mesh)
  return mesh
}

/** A piece straight along the forearm, `offsets[0]` to `offsets[3]` mm past the wrist. */
function straight(group: Group, rig: Rig, tube: Tube, material: Material, offsets: number[]) {
  addMesh(group, tube.geometry, material)
  const points = offsets.map(() => new Vector3())
  const curve = new CatmullRomCurve3(points)
  return () => {
    for (let k = 0; k < points.length; k++) {
      points[k].copy(rig.wrist).addScaledVector(rig.axis, offsets[k])
    }
    tube.surface(curve)
  }
}

/**
 * The sleeve from `start` mm past the wrist, over the elbow and on past the shoulder. It stays an
 * open tube; the far end lies beyond the fade and out of frame, so no end cap ever shows.
 */
function body(group: Group, rig: Rig, tube: Tube, material: Material, start: number, side: number) {
  addMesh(group, tube.geometry, material)
  const p = Array.from({ length: 7 }, () => new Vector3())
  const curve = new CatmullRomCurve3(p)
  const upper = new Vector3()
  return () => {
    const { wrist, elbow, shoulder: s, axis } = rig
    upper.subVectors(s, elbow).normalize()
    p[0].copy(wrist).addScaledVector(axis, start)
    p[1].lerpVectors(p[0], elbow, 0.4)
    p[2].lerpVectors(p[0], elbow, 0.72)
    p[3].lerpVectors(elbow, s, 0.13)
    p[3].x += 5 * side
    p[3].z += 6
    p[4].lerpVectors(elbow, s, 0.57)
    p[4].x += 6 * side
    p[4].z += 5
    p[5].copy(s).addScaledVector(upper, 30)
    p[5].x += 7 * side
    // Bend back towards the body, past the end of the fade at z = 420.
    p[6].copy(s).addScaledVector(upper, 120)
    p[6].z = Math.max(p[6].z + 30, 500)
    tube.surface(curve)
  }
}

/** Shapes that ask for the arm section once per ring. */
function perRow(fit: (d: number) => Section, d0: number, length: number) {
  let last = -1
  let section: Section = { x: 0, y: 0, w: 0, h: 0 }
  return (t: number) => {
    if (t !== last) {
      last = t
      section = fit(d0 + length * t)
    }
    return section
  }
}

function shirtFolds(floor: Section): Shape {
  // Inside the cuff the shirt lies close on the arm, under the cuff's lining.
  const snugW = floor.w + Math.abs(floor.x) + 2
  const snugH = floor.h + Math.abs(floor.y) + 2
  return (t, a) => {
    const cuff = ease((t - 0.009) * 17)
    const inner = pulse(t, 0.119, 0.043)
    // A few long folds that wind around the arm on the bias, each 300 to 400 mm long. Phases
    // that mix the angle with the length turn rings into diagonals.
    const fold = Math.sin(t * 9 + 2 * a + 0.8 * Math.sin(a)) + 0.45 * Math.sin(t * 6 - 3 * a + 1.3)
    const cloth = cuff * (2 + 0.8 * pulse(t, 0.51, 0.18) + 0.7 * inner) * fold
    // The upper arm stays a slim tube, so it leaves the frame without a dome at the shoulder.
    const radius =
      35 + cuff * 15 + 7 * ease(t * 2.07) + 5 * ease((t - 0.52) * 2.7) - inner * 1.6 + cloth
    const under = 1 - ease((t - 0.022) * 40)
    let w = mix(radius, snugW, under)
    let h = mix(radius * (0.92 + 0.16 * ease(t * 1.9)), snugH, under)
    // Inside the cuff the shirt must still clear the forearm.
    if (t < 0.1) {
      w = Math.max(w, snugW + 1 - under)
      h = Math.max(h, snugH + 1 - under)
    }
    return [w, h, 0, 0, clamp01(-cloth / 4) * 0.35]
  }
}

/**
 * A clean interfaced cylinder that flares a little towards the opening at the hand. It sits
 * 5 to 6 mm clear of the wrist at the opening, and its edge turns in by 1.5 mm.
 */
function buttonedCuff(fit: (d: number) => Section): Shape {
  const at = perRow(fit, 39, 60)
  const open = fit(39)
  const w0 = open.w + Math.abs(open.x) + 4.5
  const h0 = open.h + Math.abs(open.y) + 4.5
  return (t, a) => {
    // A short, crisp turn at each edge.
    const hem = 1 - ease(Math.min(t, 1 - t) * 60)
    const flare = (1 - t) ** 2
    const s = at(t)
    const lip = 1.2 * flare - 1.5 * hem + Math.cos(3 * a - 1.1) * 0.12
    const w = Math.max(w0 + lip, s.w + Math.abs(s.x) + 3.5)
    const h = Math.max(h0 + lip, w * 0.74, s.h + Math.abs(s.y) + 3.5)
    return [w, h, 0, 0, 0.15 * hem]
  }
}

/**
 * A loose sleeve body that starts at w0 × h0 around (x0, y0), `d0` mm past the wrist. It never
 * dips inside the forearm, which widens towards the elbow.
 */
function looseBody(
  w0: number,
  h0: number,
  x0: number,
  y0: number,
  knit: boolean,
  fit: (d: number) => Section,
  side: number,
  d0: number,
  span: number,
): Shape {
  const at = perRow(fit, d0, span)
  return (t, a) => {
    const open = ease(t * 9)
    const bloom = (knit ? 7 : 2) * ease((t - 0.02) * 12)
    const grow = 7 * ease(t * 2.2)
    const upper = 7 * ease((t - 0.45) * 2.7)
    const round = ease(t * 2)
    // Long, shallow folds on the bias. Knit falls in fewer, rounder ones than woven cotton.
    const fold = knit
      ? 1.3 * Math.sin(t * 17 + 2 * a + 0.6 * Math.sin(a)) + 0.5 * Math.sin(t * 11 - 2 * a + 0.7)
      : 1.5 *
        (Math.sin(t * 19 + 2 * a + 0.8 * Math.sin(a)) +
          0.6 * Math.sin(t * 12 - 3 * a + 1.3) +
          0.35 * Math.sin(t * 29 + a + 2.1))
    const cloth = fold * open
    const cx = x0 * (1 - round)
    const cy = y0 * (1 - round)
    let w = w0 + bloom + grow + upper + cloth
    let h = h0 + (w0 - h0) * round + bloom + grow + upper + cloth
    if (d0 + span * t < 270) {
      const s = at(t)
      w = Math.max(w, s.w + Math.abs(s.x * side - cx) + 2.5)
      h = Math.max(h, s.h + Math.abs(s.y - cy) + 2.5)
    }
    return [w, h, cx, cy, clamp01(-cloth / 4) * 0.35]
  }
}

/** A snug ribbed cuff from d0 to d0 + length, `c0` to `c1` mm clear of the arm. */
function ribbedCuff(
  fit: (d: number) => Section,
  side: number,
  d0: number,
  length: number,
  c0: number,
  c1: number,
): Shape {
  const at = perRow(fit, d0, length)
  return (t) => {
    const s = at(t)
    const c = c0 + (c1 - c0) * t + 0.8 * pulse(t, 0.025, 0.03) + 0.5 * pulse(t, 0.975, 0.03)
    return [s.w + c, s.h + c, s.x * side, s.y, 0.3 * (1 - ease(Math.min(t, 1 - t) * 40))]
  }
}

/** Three turns of a rolled sleeve, tight to the forearm at the lower edge. */
function rolledBand(fit: (d: number) => Section, side: number, d0: number, length: number): Shape {
  const at = perRow(fit, d0, length)
  return (t, a) => {
    const s = at(t)
    const turn = Math.sin(Math.PI * ((3 * t) % 1)) ** 0.6
    const tuck = ease(t * 12)
    const wobble = 1.1 * Math.sin(3 * a + 4 * t) + 0.7 * Math.cos(5 * a - 2 * t + 1)
    const lift = 1.5 + tuck * (4.5 + 4.5 * turn + wobble)
    return [s.w + lift, s.h + lift, s.x * side, s.y, 0.75 * (1 - turn) * tuck + 0.5 * (1 - tuck)]
  }
}

function makeButton(group: Group) {
  const profile = [
    [0, 0],
    [4.7, 0],
    [5.34, 0.38],
    [5.45, 1.29],
    [5.25, 1.83],
    [4.89, 2.02],
    [4.47, 2.01],
    [4.04, 1.85],
    [3.71, 1.43],
    [3.36, 1.24],
    [0, 1.19],
  ]
  const buttonGeometry = new LatheGeometry(
    profile.map(([r, y]) => new Vector2(r, y)),
    24,
  )
  const bp = buttonGeometry.getAttribute('position')
  const local = new Float32Array(bp.count * 3)
  for (let i = 0; i < bp.count; i++) local.set([bp.getX(i), bp.getZ(i), bp.getY(i)], 3 * i)
  buttonGeometry.setAttribute('aCloth', new BufferAttribute(local, 3))
  const button = addMesh(
    group,
    buttonGeometry,
    clothMaterial(pearl, { kind: BUTTON, units: 1, radius: 1, pitch: 1, span: 1 }),
  )
  return button
}

const bodyRows = 80
const bodyEdges = 48
const cuffRows = 17
const cuffEdges = 80
const bodySize = bodyRows * (bodyEdges + 1) * 4
const outfitSize = bodySize + cuffRows * (cuffEdges + 1) * 4

async function readCloth() {
  const read = async (name: string, size: number) => {
    const response = await fetch(import.meta.env.BASE_URL + 'sleeve/' + name)
    if (!response.ok) throw Error(name)
    const bytes = await response.arrayBuffer()
    if (bytes.byteLength !== size) throw Error(name)
    return bytes
  }
  const [mesh, pixels] = await Promise.all([
    read('garments.bin', 4 + 8 * outfitSize * 2),
    read('twill.rgb', 256 * 256 * 3),
  ])
  if (new DataView(mesh).getUint32(0) !== 0x534c5631) throw Error('Invalid sleeve data')
  const rgb = new Uint8Array(pixels)
  const rgba = new Uint8Array(256 * 256 * 4)
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i]
    rgba[j + 1] = rgb[i + 1]
    rgba[j + 2] = rgb[i + 2]
    rgba[j + 3] = 255
  }
  return { profiles: new Int16Array(mesh, 4), rgba }
}

let bake: ReturnType<typeof readCloth> | undefined

const limit = (x: number, most: number) => Math.max(-most, Math.min(most, x))

function tailored(
  rig: Rig,
  side: number,
  data: Int16Array,
  map: DataTexture,
  style: number,
): Outfit {
  const group = new Group()
  const knit = style >= 2
  const finish = knit ? wool : style === 0 ? cotton : navy
  const from = [39, 61, 24, -16][style]
  const span = [55, 55, 60, 76][style]
  const start = data[2] / 32
  const tube = new Tube(
    bodyRows,
    bodyEdges,
    (t, a) => {
      const i =
        4 * (Math.round(t * (bodyRows - 1)) * (bodyEdges + 1) + Math.round((a / TAU) * bodyEdges))
      return [0, 0, data[i] / 32, data[i + 1] / 32, data[i + 3] / 4096]
    },
    knit ? 5 : 1,
    520,
    data,
  )
  const fabric = tubeMaterial(finish, knit ? KNIT : WOVEN, tube, knit ? 4 : 1, 520)
  fabric.normalMap = map
  fabric.normalScale.setScalar(knit ? 0.32 : 0.68)
  const bend = body(group, rig, tube, fabric, start, side)

  // Keep the turned hem, button and lining rigid relative to the forearm.
  const band = new Group()
  group.add(band)
  const geometry = new BufferGeometry()
  const ring = cuffEdges + 1
  const xyz = new Float32Array((cuffRows + 2) * ring * 3)
  const pattern = new Float32Array(xyz.length)
  const indices: number[] = []
  const units = knit ? 32 : 242
  for (let r = 0; r < cuffRows; r++) {
    for (let j = 0; j < ring; j++) {
      const v = r * ring + j
      const i = bodySize + 4 * v
      for (let k = 0; k < 3; k++) xyz[3 * v + k] = data[i + k] / 32
      pattern[3 * v] = (units * j) / cuffEdges
      pattern[3 * v + 1] = xyz[3 * v + 2] - from
      pattern[3 * v + 2] = data[i + 3] / 4096
      if (r < cuffRows - 1 && j < cuffEdges)
        indices.push(v, v + 1, v + ring, v + 1, v + 1 + ring, v + ring)
    }
  }
  if (knit) {
    // An elastic cuff grips the wrist. It must not follow the hand out to the base of the thumb.
    for (let j = 0; j < ring; j++) {
      const rows = Array.from({ length: cuffRows }, (_, r) => 3 * (r * ring + j))
      const past = rows.filter((v) => xyz[v + 2] >= 10)
      if (!past.length) continue
      const near = past.reduce((v, w) => (xyz[w + 2] < xyz[v + 2] ? w : v))
      const wrist = Math.abs(xyz[near]) + 1
      for (const v of rows) {
        if (xyz[v + 2] < 10) xyz[v] = limit(xyz[v], wrist)
      }
    }
  }
  if (!knit) {
    // Close the two exposed cut ends of the overlapping band.
    const inside = [16, 15, 14, 14, 13, 13, 13, 12, 12, 11, 10]
    for (const j of [0, cuffEdges]) {
      for (let r = 0; r < 10; r++) {
        const face = Array.from(
          new Set([r, r + 1, inside[r + 1], inside[r]]),
          (row) => row * ring + j,
        )
        if (j) face.reverse()
        indices.push(face[0], face[1], face[2])
        if (face.length === 4) indices.push(face[0], face[2], face[3])
      }
    }
  }
  // A recessed lining runs into the skin before its cut plane. The mouth remains open.
  for (let j = 0; j < ring; j++) {
    const angle = (TAU * j) / cuffEdges
    const v = cuffRows * ring + j
    for (const i of [v, v + ring]) {
      const scale = i === v ? 1 : 0.48
      xyz[3 * i] = (knit ? 34 : 40) * scale * Math.cos(angle) - 2.8 * side
      xyz[3 * i + 1] = (knit ? 26 : 30) * scale * Math.sin(angle) + 1
      xyz[3 * i + 2] = from + (i === v ? 14 : 21)
      pattern.set([(j * units) / cuffEdges, 16, 1.59], 3 * i)
    }
    if (j < cuffEdges) indices.push(v, v + 1, v + ring, v + 1, v + 1 + ring, v + ring)
  }
  geometry.setIndex(indices)
  geometry.setAttribute('position', new BufferAttribute(xyz, 3))
  geometry.setAttribute('aCloth', new BufferAttribute(pattern, 3))
  geometry.computeVertexNormals()
  const column = 77
  const material = clothMaterial(finish, {
    kind: knit ? RIB : WOVEN,
    units,
    radius: 38,
    pitch: knit ? 4 : 1,
    span,
    hem: true,
    placket: knit ? undefined : (TAU * column) / cuffEdges,
    side: 1,
  })
  addMesh(band, geometry, material)
  if (!knit) {
    const button = makeButton(band)
    const v = 5 * ring + column
    button.position.fromArray(xyz, 3 * v)
    const n = new Vector3().fromBufferAttribute(geometry.getAttribute('normal'), v)
    button.position.addScaledVector(n, -0.3)
    button.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), n)
  }
  const basis = new Matrix4()
  const lat = new Vector3(),
    depth = new Vector3()
  return {
    group,
    cover: from + COVER_MARGIN,
    update() {
      const { axis } = rig
      lat.set(1, 0, 0).addScaledVector(axis, -axis.x)
      if (lat.lengthSq() < 1e-6) lat.set(0, 0, 1).addScaledVector(axis, -axis.z)
      lat.normalize()
      depth.crossVectors(axis, lat)
      band.position.copy(rig.wrist)
      band.quaternion.setFromRotationMatrix(basis.makeBasis(lat, depth, axis))
      bend()
    },
  }
}

function releaseGroup(group: Group) {
  group.traverse((node) => {
    if (node instanceof Mesh) {
      node.geometry.dispose()
      ;(node.material as Material).dispose()
    }
  })
}

export interface Sleeve {
  readonly object: Group
  /** Bind-pose z past which the current sleeve hides the arm, for the skin to discard. */
  readonly cover: number
  show(clothes: Clothes): void
  /** World positions with the left arm already mirrored back. */
  update(wrist: Vector3, elbow: Vector3, shoulder: Vector3): void
  dispose(): void
}

export function createSleeve(hand: HandShape, side: number): Sleeve {
  const object = new Group()
  const rig: Rig = {
    wrist: new Vector3(),
    elbow: new Vector3(),
    shoulder: new Vector3(),
    axis: new Vector3(0, 0, 1),
    posed: false,
  }
  const at = (d: number) => hand.section(d, { x: 0, y: 0, w: 0, h: 0 })
  // The widest section nearby, so a snug cuff clears bumps such as the base of the thumb.
  const fit = (d: number): Section => {
    const a = at(d - 6)
    const b = at(d)
    const c = at(d + 6)
    return { x: b.x, y: b.y, w: Math.max(a.w, b.w, c.w), h: Math.max(a.h, b.h, c.h) }
  }

  function whiteShirt(): Outfit {
    const group = new Group()
    // Rows 1.5 mm apart, so the turned edge is one row wide.
    const cuffTube = new Tube(41, 42, buttonedCuff(fit), 1, 60)
    // Angle 0 points to +x and a quarter turn points up. The button and the placket sit on the
    // outer side, 50 degrees below the middle, where no camera from above sees them.
    const column = side > 0 ? 36 : 27
    const placket = (column / 42) * TAU
    const cuffMaterial = clothMaterial(cotton, {
      kind: WOVEN,
      units: cuffTube.units,
      radius: cuffTube.radius,
      pitch: 1,
      span: 60,
      hem: true,
      placket,
      side,
    })
    const bodyTube = new Tube(72, 36, shirtFolds(fit(85)), 1, 560)
    const updates = [
      straight(group, rig, cuffTube, cuffMaterial, [39, 59, 79, 99]),
      body(group, rig, bodyTube, tubeMaterial(cotton, WOVEN, bodyTube, 1, 560), 85, side),
    ]
    const button = makeButton(group)
    const buttonVertex = cuffTube.vertex(20, column)
    const normal = new Vector3()
    const up = new Vector3(0, 1, 0)
    return {
      group,
      cover: 39 + COVER_MARGIN,
      update() {
        for (const update of updates) update()
        cuffTube.readVertex(buttonVertex, button.position, normal)
        button.position.addScaledVector(normal, -0.33)
        button.quaternion.setFromUnitVectors(up, normal)
      },
    }
  }

  function blueShirt(): Outfit {
    const group = new Group()
    const bandTube = new Tube(22, 40, rolledBand(fit, side, 150, 64), 1, 64)
    const start = at(196)
    const bodyTube = new Tube(
      64,
      36,
      looseBody(start.w + 4.5, start.h + 4.5, start.x * side, start.y, false, fit, side, 196, 470),
      1,
      470,
    )
    const updates = [
      straight(
        group,
        rig,
        bandTube,
        tubeMaterial(navy, WOVEN, bandTube, 1, 64),
        [150, 171, 192, 214],
      ),
      body(group, rig, bodyTube, tubeMaterial(navy, WOVEN, bodyTube, 1, 470), 196, side),
    ]
    return {
      group,
      cover: 150 + COVER_MARGIN,
      update() {
        for (const update of updates) update()
      },
    }
  }

  function sweater(from: number, length: number, clear: number, bodyStart: number): Outfit {
    const group = new Group()
    const ribTube = new Tube(22, 44, ribbedCuff(fit, side, from, length, clear, 4), 4.4, length)
    const start = fit(bodyStart)
    const bodyTube = new Tube(
      64,
      36,
      looseBody(
        start.w + 2.5,
        start.h + 2.5,
        start.x * side,
        start.y,
        true,
        fit,
        side,
        bodyStart,
        520,
      ),
      5,
      520,
    )
    const step = length / 3
    const updates = [
      straight(group, rig, ribTube, tubeMaterial(wool, RIB, ribTube, 4, length), [
        from,
        from + step,
        from + 2 * step,
        from + length,
      ]),
      body(group, rig, bodyTube, tubeMaterial(wool, KNIT, bodyTube, 4, 520), bodyStart, side),
    ]
    return {
      group,
      cover: from + COVER_MARGIN,
      update() {
        for (const update of updates) update()
      },
    }
  }

  const outfits: Record<Clothes, Outfit> = {
    'white-shirt': whiteShirt(),
    'blue-shirt': blueShirt(),
    sweater: sweater(24, 60, 4.5, 72),
    'long-sweater': sweater(-16, 76, 7, 50),
  }
  let selected: Clothes = 'white-shirt'
  let current: Outfit = outfits[selected]
  let disposed = false
  let texture: DataTexture | undefined
  bake ??= readCloth()
  void bake
    .then(({ profiles, rgba }) => {
      if (disposed) return
      const map = new DataTexture(rgba, 256, 256)
      map.wrapS = map.wrapT = RepeatWrapping
      map.generateMipmaps = true
      map.magFilter = LinearFilter
      map.minFilter = LinearMipmapLinearFilter
      map.needsUpdate = true
      const names: Clothes[] = ['white-shirt', 'blue-shirt', 'sweater', 'long-sweater']
      const built: Outfit[] = []
      try {
        for (const [index, name] of names.entries()) {
          const offset = ((side < 0 ? 0 : 4) + index) * outfitSize
          const item = tailored(
            rig,
            side,
            profiles.subarray(offset, offset + outfitSize),
            map,
            index,
          )
          built.push(item)
          item.group.visible = name === selected
          if (item.group.visible && rig.posed) item.update()
        }
      } catch (error) {
        map.dispose()
        for (const item of built) releaseGroup(item.group)
        throw error
      }
      texture = map
      for (const [i, name] of names.entries()) {
        object.remove(outfits[name].group)
        releaseGroup(outfits[name].group)
        outfits[name] = built[i]
        object.add(built[i].group)
      }
      current = outfits[selected]
    })
    .catch(() => {
      /* The fitted procedural garments stay in use offline. */
    })
  for (const outfit of Object.values(outfits)) {
    outfit.group.visible = outfit === current
    object.add(outfit.group)
  }

  return {
    object,
    get cover() {
      return current.cover
    },
    show(clothes) {
      const next = outfits[clothes]
      if (next === current) return
      current.group.visible = false
      selected = clothes
      current = next
      current.group.visible = true
      if (rig.posed) current.update()
    },
    update(wrist, elbow, shoulder) {
      rig.wrist.copy(wrist)
      rig.elbow.copy(elbow)
      rig.shoulder.copy(shoulder)
      rig.axis.subVectors(elbow, wrist).normalize()
      rig.posed = true
      current.update()
    },
    dispose() {
      disposed = true
      releaseGroup(object)
      texture?.dispose()
    },
  }
}

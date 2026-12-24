import {
  AdditiveBlending,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PointLight,
  ShaderMaterial,
} from 'three'
import keys from '@openpiano/motion/keys.json'
import type { PlayedNote } from '@openpiano/score'
import type { Palette } from '../contract'
import { FALL_SPEED, STRIKE_Y, STRIKE_Z } from './parts'
import type { Notes } from './parts'
import { untone } from './post'
import { createSparks } from './sparks'

const KEYS = 88
const LOWEST = 21
/** The most notes drawn at once. */
const MAX_NOTES = 4096
/** How far up the plane notes are drawn, in mm. */
const AHEAD = 1300 / FALL_SPEED
/** Notes that ended this long ago still matter: release, star rays and the seek limit. */
const BEHIND = 0.5
const GAP = 2
const MIN_LENGTH = 8
const RADIUS = 3.5
/** Heights of the palette stops above the hinge, in mm. */
const STOP_AT = [0, 85, 160, 235, 310]
const STOPS = STOP_AT.length
const BRIGHTNESS = 1.25
/** The gain of the inner light along the middle of a note; the stops are matched there. */
const CENTRE = 1.1

const ATTACK = 0.02
const RELEASE = 0.15
const HELD = 0.45
const STAR_TIME = 0.4
/** A jump in score time longer than this is a seek, and emits no bursts. */
const SEEK = 0.5
/** Sparks per second from a held key, at middle velocity. */
const TRICKLE = 55
const SPARK_POOL = 8000

const LIGHTS = 6
/** Candela per unit of glow. Units are mm, so the inverse square law needs large values. */
const LIGHT_GAIN = 17000
const LIGHT_RANGE = 320

const KEY_X = new Float32Array(KEYS)
const KEY_W = new Float32Array(KEYS)
for (const key of keys) {
  const i = key.pitch - LOWEST
  if (i < 0 || i >= KEYS) continue
  KEY_X[i] = key.x
  KEY_W[i] = key.black ? 15 : 20
}

/**
 * The colours the notes must show on screen, as sRGB after tone mapping, at the heights in
 * `STOP_AT`: left hand, then right hand.
 */
const PALETTES: Record<Palette, readonly number[]> = {
  dusk: [
    0xf4d892, 0xe19e5d, 0xd86163, 0xb1459a, 0x7546be,
    0xf59a52, 0xe96e4a, 0xe13b62, 0xc42c93, 0x9c2eb0,
  ],
  moonlight: [
    0x92c6e4, 0x6babd6, 0x5598cb, 0x498dc2, 0x4285bc,
    0xff8088, 0xf14f5c, 0xe53b49, 0xdd3240, 0xd52c3a,
  ],
  pearl: [
    0xb6c9d7, 0x9cb4ca, 0x8ba5bf, 0x819db9, 0x768fb0,
    0xe7cba9, 0xd3ac81, 0xc3986b, 0xbd9164, 0xb5895c,
  ],
  aurora: [
    0x8adccf, 0x4ec3af, 0x36b99b, 0x28af90, 0x22a588,
    0xb57ae6, 0xa567dc, 0x975bd4, 0x8c50cb, 0x844bc4,
  ],
  ember: [
    0xf4ab58, 0xea8a36, 0xdf7125, 0xd7671d, 0xce6517,
    0xff7884, 0xf73f54, 0xeb293f, 0xe62337, 0xde1e31,
  ],
}

/** The linear scene colour that comes out of the shader and the tone curve as `hex`. */
function stopColor(hex: number): Color {
  const c = new Color().setHex(hex)
  const peak = Math.max(c.r, c.g, c.b, 1e-4)
  return c.multiplyScalar(untone(peak) / peak / (BRIGHTNESS * CENTRE))
}

const PALETTE_COLORS = {} as Record<Palette, Color[]>
for (const name of Object.keys(PALETTES) as Palette[]) {
  PALETTE_COLORS[name] = PALETTES[name].map(stopColor)
}

const notesVertex = /* glsl */ `
uniform float uTilt;
attribute vec4 aRect;
attribute vec2 aInfo;
varying vec2 vPlane;
varying vec4 vRect;
varying vec2 vInfo;

void main() {
  float u = aRect.x + (position.x * 2.0 - 1.0) * (aRect.y + MARGIN);
  float v = max(mix(aRect.z - MARGIN, aRect.w + MARGIN, position.y), 0.0);
  vec3 dir = vec3(0.0, sin(uTilt), -cos(uTilt));
  vec3 p = vec3(u, STRIKE_Y, STRIKE_Z) + dir * v;
  vPlane = vec2(u, v);
  vRect = aRect;
  vInfo = aInfo;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

const notesFragment = /* glsl */ `
uniform vec3 uLeft[5];
uniform vec3 uRight[5];
varying vec2 vPlane;
varying vec4 vRect;
varying vec2 vInfo;

vec3 ramp(vec3 c[5], float v) {
  if (v < STOP_1) return mix(c[0], c[1], clamp(v / STOP_1, 0.0, 1.0));
  if (v < STOP_2) return mix(c[1], c[2], (v - STOP_1) / (STOP_2 - STOP_1));
  if (v < STOP_3) return mix(c[2], c[3], (v - STOP_2) / (STOP_3 - STOP_2));
  return mix(c[3], c[4], clamp((v - STOP_3) / (STOP_4 - STOP_3), 0.0, 1.0));
}

float roundBox(vec2 p, vec2 h, float r) {
  vec2 q = abs(p) - h + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  float v = vPlane.y;
  vec2 centre = vec2(vRect.x, 0.5 * (vRect.z + vRect.w));
  vec2 extent = vec2(vRect.y, 0.5 * (vRect.w - vRect.z));
  vec2 p = vPlane - centre;
  float d = roundBox(p, extent, min(RADIUS, min(extent.x, extent.y)));
  // Take the derivative before the discard, while every fragment of the quad is still alive.
  float aa = max(fwidth(d), 1e-3);
  if (v <= 0.0) discard;
  float body = 1.0 - smoothstep(-aa, aa, d);
  float halo = exp(-max(d, 0.0) / 1.2) * 0.1 * (1.0 - body);

  vec3 col = vInfo.x < 0.5 ? ramp(uLeft, v) : ramp(uRight, v);

  // Brighter along the middle, as if lit from inside. The stops are matched at the middle.
  float across = clamp(p.x / extent.x, -1.0, 1.0);
  float inner = (CENTRE - 0.28) + 0.28 * (1.0 - across * across);
  float hot = vInfo.y * exp(-v / 55.0);
  vec3 lit = col * BRIGHTNESS * inner + mix(col, vec3(1.0), 0.35) * hot * 1.4;
  vec3 outColor = lit * body + col * BRIGHTNESS * halo;
  // The lip cuts the note with a soft edge rather than a hard line.
  gl_FragColor = vec4(outColor * smoothstep(0.0, 0.8, v), 1.0);
}
`

const flareVertex = /* glsl */ `
uniform float uTilt;
attribute vec4 aFlare;
attribute vec3 aTint;
varying vec2 vQ;
varying vec2 vAxis;
varying vec4 vFlare;
varying vec3 vTint;

void main() {
  vec3 dir = vec3(0.0, sin(uTilt), -cos(uTilt));
  vec3 nrm = vec3(0.0, cos(uTilt), sin(uTilt));
  vec3 centre = vec3(aFlare.x, STRIKE_Y, STRIKE_Z) + dir * 0.8 + nrm * 1.5;
  vec4 view = modelViewMatrix * vec4(centre, 1.0);
  // Pull the sprite well towards the camera so the keys and the key slip in front of the lip do
  // not depth-cut the lower half of the halo, then shrink it by the same factor so its size on
  // screen does not change.
  float dist = max(length(view.xyz), 1.0);
  float pull = 1.0 - min(PULL, 0.5 * dist) / dist;
  view.xyz *= pull;
  vAxis = normalize((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xy + vec2(1e-5, 0.0));
  vQ = position.xy * SIZE;
  view.xy += vQ * pull;
  vFlare = aFlare;
  vTint = aTint;
  gl_Position = projectionMatrix * view;
}
`

const flareFragment = /* glsl */ `
varying vec2 vQ;
varying vec2 vAxis;
varying vec4 vFlare;
varying vec3 vTint;

void main() {
  // Sizes are in mm at the lip. Overhead, at 1440 px wide, 1 mm is about 1.2 px.
  vec2 q = vQ;
  vec2 a = vec2(dot(q, vAxis), dot(q, vec2(-vAxis.y, vAxis.x)));
  float level = vFlare.y;
  float star = vFlare.z;
  float seed = vFlare.w;
  float r = length(q);
  float edge = 1.0 - smoothstep(0.7 * SIZE, SIZE, r);

  // A small round core that runs past white, inside a soft round bloom and a wide faint halo.
  // The rolled rail stretches the core along itself and carries a thin streak to both sides.
  vec2 e = a / vec2(7.5, 2.6);
  float core = exp(-dot(e, e));
  float bloom = exp(-r * r / 70.0);
  float halo = exp(-r / 15.0);
  float streak = exp(-abs(a.x) / 16.0 - a.y * a.y / 1.6);

  // Lit dust: a wide haze above the rail in a deeper tone than the note, uneven like smoke.
  float dust = exp(-r / 21.0) * mix(0.22, 1.0, smoothstep(-14.0, 5.0, a.y))
    * (0.85 + 0.15 * sin(a.x * 0.11 + seed * 40.0) * sin(a.y * 0.07 + seed * 17.0));
  vec3 deep = pow(vTint / max(max(vTint.r, vTint.g), max(vTint.b, 1e-4)), vec3(1.5));

  // A few soft, long, faint rays all round, only after a new attack. The ray index wraps at the
  // seam of atan, so the rays have no break there; no branch, so fwidth stays defined.
  float rays = 0.0;
  {
    const float n = 6.0;
    float t = atan(a.y, a.x) / 6.2831853 * n + seed * 3.0;
    float k = floor(t + 0.5);
    float h = fract(sin(mod(k, n) * 78.233 + seed * 91.7) * 43758.5453);
    float across = abs(t - k) * 6.2831853 / n * r;
    // Widen rays that would be thinner than a pixel, and dim them to match.
    float w = max(0.5 + 0.11 * r, fwidth(across));
    float x = across / w;
    rays = exp(-x * x) * 0.16 * exp(-r / (18.0 + 40.0 * h)) * smoothstep(2.0, 8.0, r)
      * (0.3 + 0.7 * h);
  }

  // A held note keeps a dimmer spot; most of the white heat belongs to the attack.
  vec3 white = vec3(1.0, 0.97, 0.92);
  vec3 warm = mix(vTint, vec3(1.0, 0.55, 0.2), 0.45);
  vec3 col = deep * dust * level * 0.42
    + warm * (halo * 0.25 + bloom * 0.9) * level
    + mix(warm, white, 0.25) * rays * star
    + warm * streak * (level * 0.8 + star)
    + mix(warm, white, 0.35 + 0.65 * star) * core * (level * 2.4 + star * 6.0);
  gl_FragColor = vec4(col * edge, 1.0);
}
`

function smooth(x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  return x * x * (3 - 2 * x)
}

/** The glow of one note, `age` seconds after its attack. */
function envelope(age: number, length: number, velocity: number): number {
  if (age < 0) return 0
  const held = age < length ? age : length
  const flash = (0.35 + 1.3 * velocity) * Math.exp(-held / 0.09)
  const body = HELD + (1 - HELD) * Math.exp(-held / 0.8)
  let e = smooth(held / ATTACK) * (body + flash) * (0.55 + 0.45 * velocity)
  if (age > length) {
    const r = 1 - (age - length) / RELEASE
    if (r <= 0) return 0
    e *= r * r
  }
  return e
}

export function createNotes(): Notes {
  const object = new Group()
  object.name = 'notes'
  const glow = new Float32Array(KEYS * 3)

  const current = PALETTE_COLORS.dusk.map((c) => c.clone())
  const from = current.map((c) => c.clone())
  const to = current.map((c) => c.clone())
  const left = current.slice(0, STOPS)
  const right = current.slice(STOPS, 2 * STOPS)
  let fade = 1
  let fadeTime = 0

  const tilt = { value: 0 }
  const defines = {
    STRIKE_Y: STRIKE_Y.toFixed(3),
    STRIKE_Z: STRIKE_Z.toFixed(3),
    MARGIN: '6.0',
    RADIUS: RADIUS.toFixed(2),
    STOP_1: STOP_AT[1].toFixed(1),
    STOP_2: STOP_AT[2].toFixed(1),
    STOP_3: STOP_AT[3].toFixed(1),
    STOP_4: STOP_AT[4].toFixed(1),
    BRIGHTNESS: BRIGHTNESS.toFixed(3),
    CENTRE: CENTRE.toFixed(3),
    SIZE: '190.0',
    PULL: '140.0',
  }

  // The falling notes: one quad per note, the rounded shape is cut in the fragment shader.
  const noteGeometry = new InstancedBufferGeometry()
  noteGeometry.setAttribute(
    'position',
    new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3),
  )
  noteGeometry.setIndex([0, 1, 2, 0, 2, 3])
  const rect = new InstancedBufferAttribute(new Float32Array(MAX_NOTES * 4), 4)
  const info = new InstancedBufferAttribute(new Float32Array(MAX_NOTES * 2), 2)
  rect.setUsage(DynamicDrawUsage)
  info.setUsage(DynamicDrawUsage)
  noteGeometry.setAttribute('aRect', rect)
  noteGeometry.setAttribute('aInfo', info)
  noteGeometry.instanceCount = 0
  const noteMaterial = new ShaderMaterial({
    uniforms: { uTilt: tilt, uLeft: { value: left }, uRight: { value: right } },
    defines,
    vertexShader: notesVertex,
    fragmentShader: notesFragment,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  })
  const noteMesh = new Mesh(noteGeometry, noteMaterial)
  noteMesh.frustumCulled = false
  noteMesh.renderOrder = 1

  // Flares, halos and star rays at the lip: one camera-facing sprite per sounding key.
  const flareGeometry = new InstancedBufferGeometry()
  flareGeometry.setAttribute(
    'position',
    new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
  )
  flareGeometry.setIndex([0, 1, 2, 0, 2, 3])
  const flare = new InstancedBufferAttribute(new Float32Array(KEYS * 4), 4)
  const tint = new InstancedBufferAttribute(new Float32Array(KEYS * 3), 3)
  flare.setUsage(DynamicDrawUsage)
  tint.setUsage(DynamicDrawUsage)
  flareGeometry.setAttribute('aFlare', flare)
  flareGeometry.setAttribute('aTint', tint)
  flareGeometry.instanceCount = 0
  const flareMaterial = new ShaderMaterial({
    uniforms: { uTilt: tilt },
    defines,
    vertexShader: flareVertex,
    fragmentShader: flareFragment,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  })
  const flareMesh = new Mesh(flareGeometry, flareMaterial)
  flareMesh.frustumCulled = false
  flareMesh.renderOrder = 3

  const sparks = createSparks(SPARK_POOL)

  // A fixed number of lights, so lit materials never recompile; idle ones have intensity 0.
  const lights: PointLight[] = []
  for (let i = 0; i < LIGHTS; i++) {
    const light = new PointLight(0xffffff, 0, LIGHT_RANGE, 2)
    light.castShadow = false
    light.position.set(0, STRIKE_Y + 10, STRIKE_Z + 8)
    lights.push(light)
    object.add(light)
  }
  object.add(noteMesh, flareMesh, sparks.object)

  const ranges = [rect, info, flare, tint].map(() => ({ start: 0, count: 0 }))
  function commit(attribute: InstancedBufferAttribute, index: number, count: number) {
    const range = ranges[index]
    range.start = 0
    range.count = count * attribute.itemSize
    attribute.updateRanges.length = 0
    if (count === 0) return
    attribute.updateRanges.push(range)
    attribute.needsUpdate = true
  }

  // The score, sorted by time. `reach[i]` is the latest end of notes 0 to i, which lets a binary
  // search find long notes that started before the window.
  let count = 0
  let start = new Float64Array(0)
  let end = new Float64Array(0)
  let reach = new Float64Array(0)
  let velocity = new Float32Array(0)
  let seed = new Float32Array(0)
  let key = new Uint8Array(0)
  let hand = new Uint8Array(0)
  let lastT = Number.NaN
  let rising = false

  const keyLevel = new Float32Array(KEYS)
  const keyStar = new Float32Array(KEYS)
  const keySeed = new Float32Array(KEYS)
  const keyHand = new Uint8Array(KEYS)
  const trickle = new Float32Array(KEYS)
  const taken = new Uint8Array(KEYS)

  function firstReaching(time: number): number {
    let a = 0
    let b = count
    while (a < b) {
      const m = (a + b) >> 1
      if (reach[m] > time) b = m
      else a = m + 1
    }
    return a
  }

  function fadePalette(dt: number) {
    if (fade >= 1) return
    fade = fadeTime > 0 ? Math.min(1, fade + dt / fadeTime) : 1
    const k = smooth(fade)
    for (let i = 0; i < 2 * STOPS; i++) current[i].lerpColors(from[i], to[i], k)
  }

  function placeLights() {
    taken.fill(0)
    for (let l = 0; l < LIGHTS; l++) {
      let best = -1
      let level = 0.01
      for (let k = 0; k < KEYS; k++) {
        if (taken[k] === 0 && keyLevel[k] > level) {
          level = keyLevel[k]
          best = k
        }
      }
      const light = lights[l]
      if (best < 0) {
        light.intensity = 0
        continue
      }
      taken[best] = 1
      const c = keyHand[best] ? right[0] : left[0]
      const peak = Math.max(c.r, c.g, c.b, 1e-4)
      light.color.setRGB(c.r / peak, c.g / peak, c.b / peak)
      light.intensity = LIGHT_GAIN * level * peak
      light.position.x = KEY_X[best]
    }
  }

  return {
    object,
    glow,

    setNotes(list: readonly PlayedNote[], up = false) {
      const same = rising && up
      rising = up
      const sorted = list
        .filter((n) => n.pitch >= LOWEST && n.pitch < LOWEST + KEYS)
        .sort((a, b) => a.time - b.time)
      count = sorted.length
      start = new Float64Array(count)
      end = new Float64Array(count)
      reach = new Float64Array(count)
      velocity = new Float32Array(count)
      seed = new Float32Array(count)
      key = new Uint8Array(count)
      hand = new Uint8Array(count)
      let latest = -Infinity
      for (let i = 0; i < count; i++) {
        const n = sorted[i]
        start[i] = n.time
        // The sound may ring on in the pedal. The bar and the light on the key end when the finger
        // lets go, or the key would glow with no hand on it.
        end[i] = Math.max(n.time + 0.06, Math.min(n.time + n.duration, n.release))
        latest = Math.max(latest, end[i])
        reach[i] = latest
        velocity[i] = Math.min(1, Math.max(0, n.velocity))
        seed[i] = (((n.id * 0.6180339887) % 1) + 1) % 1
        key[i] = n.pitch - LOWEST
        hand[i] = n.hand === 'right' ? 1 : 0
      }
      // Each key of a player gives a new list. The clock and the sparks go on.
      if (same) return
      lastT = Number.NaN
      trickle.fill(0)
    },

    setPalette(palette: Palette, seconds: number) {
      const target = PALETTE_COLORS[palette]
      for (let i = 0; i < 2 * STOPS; i++) {
        from[i].copy(current[i])
        to[i].copy(target[i])
      }
      fade = 0
      fadeTime = seconds
      fadePalette(0)
    },

    update(t: number, dt: number, playing: boolean, noteTilt: number) {
      tilt.value = noteTilt
      fadePalette(dt)
      keyLevel.fill(0)
      keyStar.fill(0)

      const step = t - lastT
      // NaN after a new score, negative after a seek back, large after a seek forward.
      const bursts = playing && step >= 0 && step <= SEEK
      const lo = t - (rising ? AHEAD : BEHIND)
      const hi = rising ? t : t + AHEAD
      const rects = rect.array as Float32Array
      const infos = info.array as Float32Array
      let drawn = 0

      for (let i = firstReaching(lo); i < count && start[i] <= hi; i++) {
        const stop = end[i]
        if (stop <= lo) continue
        const time = start[i]
        const k = key[i]
        const vel = velocity[i]
        const age = t - time
        const level = envelope(age, stop - time, vel)
        if (level > keyLevel[k]) {
          keyLevel[k] = level
          keyHand[k] = hand[i]
        }
        if (age >= 0 && age < STAR_TIME) {
          const fadeOut = 1 - age / STAR_TIME
          const star = smooth(age / ATTACK) * fadeOut * fadeOut * (0.4 + 0.6 * vel)
          if (star > keyStar[k]) {
            keyStar[k] = star
            keySeed[k] = seed[i]
          }
        }

        const c = hand[i] ? right[0] : left[0]
        if (bursts && time > lastT && time <= t) {
          sparks.emit(KEY_X[k], c.r, c.g, c.b, Math.round(38 + 52 * vel), vel)
        }
        if (playing && age >= 0 && t < stop) {
          trickle[k] += dt * TRICKLE * (0.5 + vel)
          while (trickle[k] >= 1) {
            trickle[k] -= 1
            sparks.emit(KEY_X[k], c.r, c.g, c.b, 1, 0.3)
          }
        }

        const v0 = rising ? Math.max(0, t - stop) * FALL_SPEED : (time - t) * FALL_SPEED
        const span = (rising ? Math.min(t, stop) - time : stop - time) * FALL_SPEED - GAP
        const v1 = v0 + Math.max(MIN_LENGTH, span)
        if (v1 > 0 && drawn < MAX_NOTES) {
          const o = drawn * 4
          rects[o] = KEY_X[k]
          rects[o + 1] = KEY_W[k] / 2
          rects[o + 2] = v0
          rects[o + 3] = v1
          infos[drawn * 2] = hand[i]
          infos[drawn * 2 + 1] = age >= 0 && t < stop + RELEASE ? level : 0
          drawn++
        }
      }
      lastT = t

      noteGeometry.instanceCount = drawn
      noteMesh.visible = drawn > 0
      commit(rect, 0, drawn)
      commit(info, 1, drawn)

      const flares = flare.array as Float32Array
      const tints = tint.array as Float32Array
      let lit = 0
      for (let k = 0; k < KEYS; k++) {
        const level = keyLevel[k]
        const c = keyHand[k] ? right[0] : left[0]
        glow[k * 3] = c.r * level
        glow[k * 3 + 1] = c.g * level
        glow[k * 3 + 2] = c.b * level
        if (level < 0.003 && keyStar[k] < 0.003) continue
        flares[lit * 4] = KEY_X[k]
        flares[lit * 4 + 1] = level
        flares[lit * 4 + 2] = keyStar[k]
        flares[lit * 4 + 3] = keySeed[k]
        tints[lit * 3] = c.r
        tints[lit * 3 + 1] = c.g
        tints[lit * 3 + 2] = c.b
        lit++
      }
      flareGeometry.instanceCount = lit
      flareMesh.visible = lit > 0
      commit(flare, 2, lit)
      commit(tint, 3, lit)

      placeLights()
      sparks.update(dt, noteTilt)
    },

    dispose() {
      noteGeometry.dispose()
      noteMaterial.dispose()
      flareGeometry.dispose()
      flareMaterial.dispose()
      sparks.dispose()
      for (const light of lights) light.dispose()
    },
  }
}

import {
  DataTexture,
  DirectionalLight,
  Group,
  HemisphereLight,
  LinearFilter,
  RGBAFormat,
  ShaderChunk,
  SpotLight,
  UnsignedByteType,
} from 'three'
import { lightings } from '../contract'
import type { Lighting } from '../contract'
import type { Lights } from './parts'

type Triple = readonly [number, number, number]
type Quad = readonly [number, number, number, number]

/** Colours are linear. Positions are millimetres. The lights do not decay with distance. */
interface Preset {
  key: Triple
  keyPower: number
  keyFrom: Triple
  keyTo: Triple
  angle: number
  penumbra: number
  /**
   * The cookie on the key light, in its texture space: half width across the beam, the point
   * along the screen-up axis of the light where the fade starts, the length of the fade, and the
   * level that is left outside. Screen up points away from the light along the floor.
   */
  pool: Quad
  /** Where the light starts on the near side, in the same direction. Left out, there is no edge. */
  near?: number
  /** Shadow blur in texels of about 1 mm, and how much of the key light a shadow takes away. */
  shadow: readonly [number, number]
  fill: Triple
  fillPower: number
  fillFrom: Triple
  rim: Triple
  rimPower: number
  rimFrom: Triple
  sky: Triple
  ground: Triple
  hemi: number
}

/*
 * Levels were worked out from the post curve, which is linear below 0.6: a white key of linear
 * albedo 0.73 under irradiance E shows 0.73 E / pi. Concert keys at sRGB 120, 30 mm from the front,
 * need E near 0.95; the key shader darkens the backs of the keys from there.
 */
const PRESETS: Record<Lighting, Preset> = {
  // From high behind the fallboard. The cookie starts to fade at the front edge of the keys, so
  // the backs of the hands catch only part of the light and the sleeves are left in the dark. The
  // narrow cookie across leaves the outer octaves at about half the light of the middle.
  concert: {
    key: [0.78, 0.78, 1], keyPower: 1.75, keyFrom: [0, 1700, -900], keyTo: [0, 0, -60],
    angle: 0.5, penumbra: 0.55, pool: [0.35, 0.004, 0.06, 0.02], shadow: [3.5, 0.9],
    fill: [0.24, 0.3, 0.55], fillPower: 0.07, fillFrom: [-600, 800, 1400],
    rim: [0.6, 0.65, 1], rimPower: 0.12, rimFrom: [300, 500, -1500],
    sky: [0.012, 0.013, 0.024], ground: [0, 0, 0], hemi: 1,
  },
  studio: {
    key: [1, 1, 1], keyPower: 1.7, keyFrom: [-500, 1800, -40], keyTo: [-130, 0, -60],
    angle: 0.62, penumbra: 0.5, pool: [4, 0, 0.36, 0.1], near: -0.24, shadow: [6, 0.6],
    fill: [0.9, 0.92, 1], fillPower: 0.3, fillFrom: [900, 700, 1200],
    rim: [1, 1, 1], rimPower: 0.3, rimFrom: [0, 600, -1500],
    sky: [0.07, 0.07, 0.075], ground: [0.02, 0.02, 0.02], hemi: 1,
  },
  morning: {
    key: [0.96, 0.98, 1], keyPower: 2.6, keyFrom: [-1000, 1700, -40], keyTo: [-330, 0, -60],
    angle: 0.6, penumbra: 0.5, pool: [4, -0.05, 0.6, 0.1], near: -0.24, shadow: [6.5, 0.5],
    fill: [0.75, 0.82, 1], fillPower: 0.35, fillFrom: [800, 600, 900],
    rim: [0.85, 0.9, 1], rimPower: 0.4, rimFrom: [600, 500, -1500],
    sky: [0.12, 0.13, 0.16], ground: [0.02, 0.02, 0.03], hemi: 1,
  },
  // Low from the right. Seen from this light the keyboard runs along screen up, so the cookie
  // fades the warm light out towards the bass and the violet fill takes over there.
  golden: {
    key: [1, 0.68, 0.35], keyPower: 3.2, keyFrom: [1350, 1450, 200], keyTo: [-100, 0, -60],
    angle: 0.55, penumbra: 0.45, pool: [4, -0.05, 0.15, 0.18], near: -0.37, shadow: [6, 0.72],
    fill: [0.55, 0.45, 0.6], fillPower: 1.1, fillFrom: [-1200, 1400, 200],
    rim: [1, 0.75, 0.5], rimPower: 0.4, rimFrom: [-300, 400, -1500],
    sky: [0.05, 0.045, 0.06], ground: [0.01, 0.008, 0.01], hemi: 1,
  },
  // The cone and a narrow cookie together dim both ends of the keyboard.
  candle: {
    key: [1, 0.64, 0.34], keyPower: 2.25, keyFrom: [-120, 1300, 100], keyTo: [-120, 0, -60],
    angle: 0.55, penumbra: 0.7, pool: [0.46, 1, 1, 0.02], shadow: [5, 0.8],
    fill: [0.45, 0.25, 0.12], fillPower: 0.15, fillFrom: [-900, 500, 800],
    rim: [1, 0.6, 0.3], rimPower: 0.25, rimFrom: [0, 400, -1500],
    sky: [0.035, 0.022, 0.012], ground: [0.005, 0.003, 0], hemi: 1,
  },
  // Almost straight down on the middle. The soft cone darkens both ends of the keyboard.
  spotlight: {
    key: [1, 0.95, 0.86], keyPower: 2.05, keyFrom: [-50, 1600, -200], keyTo: [-50, 0, -40],
    angle: 0.45, penumbra: 0.8, pool: [0.335, 1, 1, 0], shadow: [3.5, 0.9],
    fill: [0.3, 0.3, 0.35], fillPower: 0.02, fillFrom: [-600, 800, 1400],
    rim: [1, 0.9, 0.8], rimPower: 0.2, rimFrom: [0, 500, -1500],
    sky: [0.005, 0.005, 0.006], ground: [0, 0, 0], hemi: 1,
  },
  // Dusty blue: red and green stay close, so the light never turns cyan.
  midnight: {
    key: [0.44, 0.57, 1], keyPower: 1.45, keyFrom: [-400, 1700, -80], keyTo: [-110, 0, -60],
    angle: 0.6, penumbra: 0.6, pool: [4, -0.02, 0.4, 0.06], near: -0.27, shadow: [5, 0.75],
    fill: [0.1, 0.2, 0.6], fillPower: 0.12, fillFrom: [700, 700, 1200],
    rim: [0.5, 0.58, 1], rimPower: 0.3, rimFrom: [-300, 500, -1500],
    sky: [0.012, 0.018, 0.045], ground: [0, 0, 0.005], hemi: 1,
  },
}

const SIZE = 40
const POOL = 128
/** The depth that the shadow camera keeps in front of and behind the target, in mm. */
const SHADOW_NEAR = 900
const SHADOW_FAR = 900
/** The depth bias in mm; the normal bias, also in mm, covers the slopes. */
const SHADOW_BIAS = 0.4

/*
 * The stock PCF turns five taps per pixel by interleaved gradient noise. With a radius of a few
 * texels that leaves a dotted, crawling edge. A fixed 6 by 6 grid of hardware-filtered taps, no
 * more than 2.6 texels apart, gives a smooth tent without noise. It replaces the chunk for every
 * material, so all parts keep sharing one filter.
 */
const PCF_FROM = 'vec2 radius = shadowRadius * texelSize;'
const PCF_TO = ') * 0.2;'
const PCF_GRID = /* glsl */ `
				shadow = 0.0;
				for ( int gy = 0; gy < 6; gy ++ ) {
					for ( int gx = 0; gx < 6; gx ++ ) {
						vec2 grid = ( vec2( float( gx ), float( gy ) ) - 2.5 ) / 2.5;
						vec3 at = vec3( shadowCoord.xy + grid * radius, shadowCoord.z );
						shadow += texture( shadowMap, at );
					}
				}
				shadow /= 36.0;`
{
  const chunk = ShaderChunk.shadowmap_pars_fragment
  const start = chunk.indexOf(PCF_FROM)
  const end = start < 0 ? -1 : chunk.indexOf(PCF_TO, start)
  if (end > 0) {
    ShaderChunk.shadowmap_pars_fragment = chunk.slice(0, start + PCF_FROM.length) + PCF_GRID
      + chunk.slice(end + PCF_TO.length)
  }
}

function flatten(p: Preset) {
  return new Float32Array([
    ...p.key, p.keyPower, ...p.keyFrom, ...p.keyTo, p.angle, p.penumbra, ...p.pool,
    ...p.fill, p.fillPower, ...p.fillFrom,
    ...p.rim, p.rimPower, ...p.rimFrom,
    ...p.sky, ...p.ground, p.hemi, p.near ?? -2, ...p.shadow,
  ])
}

function smooth(x: number) {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

export function createLights(): Lights {
  const presets = {} as Record<Lighting, Float32Array>
  for (const [name] of lightings) presets[name] = flatten(PRESETS[name])
  const from = new Float32Array(SIZE)
  const to = new Float32Array(SIZE)
  const now = new Float32Array(presets.concert)
  let progress = 1
  let duration = 0

  // The pool is a cookie on the key light, so a wide keyboard can be lit without the sleeves.
  const poolData = new Uint8Array(POOL * POOL * 4)
  const pool = new DataTexture(poolData, POOL, POOL, RGBAFormat, UnsignedByteType)
  pool.minFilter = LinearFilter
  pool.magFilter = LinearFilter
  const drawn = [0, 0, 0, 0, 0]

  const key = new SpotLight(0xffffff, 1, 0, 0.5, 0.5, 0)
  key.castShadow = true
  // A 2 mm texel left acne on the skin and broken edges. At 2048 a texel is about 1 mm on the
  // keys, and the grid filter spreads the edge by the radius of the preset.
  key.shadow.mapSize.set(2048, 2048)
  key.shadow.normalBias = 1.6
  key.map = pool
  const fill = new DirectionalLight(0xffffff, 0)
  const rim = new DirectionalLight(0xffffff, 0)
  const hemi = new HemisphereLight(0xffffff, 0x000000, 0)
  for (const light of [fill, rim]) light.target.position.set(0, 0, -60)

  const object = new Group()
  object.name = 'lights'
  object.add(key, key.target, fill, fill.target, rim, rim.target, hemi)

  function drawPool(rx: number, v0: number, w: number, floor: number, near: number) {
    const change = Math.abs(rx - drawn[0]) + Math.abs(v0 - drawn[1]) + Math.abs(w - drawn[2])
      + Math.abs(floor - drawn[3]) + Math.abs(near - drawn[4])
    if (change < 1e-4) return
    drawn[0] = rx
    drawn[1] = v0
    drawn[2] = w
    drawn[3] = floor
    drawn[4] = near
    for (let j = 0; j < POOL; j++) {
      const v = (j + 0.5) / POOL - 0.5
      const along = (1 - smooth((v - v0) / w)) * (0.32 + 0.68 * smooth((v - near) / 0.18))
      for (let i = 0; i < POOL; i++) {
        const u = (i + 0.5) / POOL - 0.5
        const across = 1 - smooth((Math.abs(u) / rx - 0.45) / 0.55)
        const value = Math.round(255 * (floor + (1 - floor) * across * along))
        const o = (j * POOL + i) * 4
        poolData[o] = poolData[o + 1] = poolData[o + 2] = value
        poolData[o + 3] = 255
      }
    }
    pool.needsUpdate = true
  }

  function apply(v: Float32Array) {
    key.color.setRGB(v[0], v[1], v[2])
    key.intensity = v[3]
    key.position.set(v[4], v[5], v[6])
    key.target.position.set(v[7], v[8], v[9])
    key.angle = v[10]
    key.penumbra = v[11]
    // Fit the depth range of the shadow camera to the stage around the target, and express the
    // bias in mm at that distance: perspective depth changes by far near / ((far - near) d^2).
    const reach = Math.hypot(v[4] - v[7], v[5] - v[8], v[6] - v[9])
    const camera = key.shadow.camera
    camera.near = Math.max(50, reach - SHADOW_NEAR)
    camera.far = reach + SHADOW_FAR
    camera.updateProjectionMatrix()
    key.shadow.bias = -SHADOW_BIAS * camera.far * camera.near
      / ((camera.far - camera.near) * reach * reach)
    key.shadow.radius = v[38]
    key.shadow.intensity = v[39]
    drawPool(v[12], v[13], v[14], v[15], v[37])
    fill.color.setRGB(v[16], v[17], v[18])
    fill.intensity = v[19]
    fill.position.set(v[20], v[21], v[22])
    rim.color.setRGB(v[23], v[24], v[25])
    rim.intensity = v[26]
    rim.position.set(v[27], v[28], v[29])
    hemi.color.setRGB(v[30], v[31], v[32])
    hemi.groundColor.setRGB(v[33], v[34], v[35])
    hemi.intensity = v[36]
  }
  apply(now)

  return {
    object,
    set(preset: Lighting, seconds: number) {
      from.set(now)
      to.set(presets[preset])
      duration = seconds
      progress = seconds > 0 ? 0 : 1
      if (progress >= 1) {
        now.set(to)
        apply(now)
      }
    },
    update(dt: number) {
      if (progress >= 1) return
      progress = Math.min(1, progress + dt / duration)
      const k = progress * progress * (3 - 2 * progress)
      for (let i = 0; i < SIZE; i++) now[i] = from[i] + (to[i] - from[i]) * k
      apply(now)
    },
    dispose() {
      pool.dispose()
      for (const light of [key, fill, rim, hemi]) light.dispose()
    },
  }
}

import {
  AdditiveBlending,
  BufferGeometry,
  DynamicDrawUsage,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Points,
  ShaderMaterial,
  Vector2,
} from 'three'
import { STRIKE_Y, STRIKE_Z } from './parts'

/** Tiny embers that rise from the lip along the plane of the falling notes. */
export interface Sparks {
  readonly object: Points
  /**
   * Launch `count` sparks from key position `x` (mm), in linear colour `r g b`.
   * `energy` from 0 to 1 makes them faster and reach higher.
   */
  emit(x: number, r: number, g: number, b: number, count: number, energy: number): void
  /** Advance the spark clock by wall time `dt` and send new sparks to the GPU. */
  update(dt: number, tilt: number): void
  dispose(): void
}

/*
 * Each spark is 14 floats, written once at birth. The vertex shader integrates the motion from the
 * age, so the CPU never touches a living spark.
 *   position: u (mm along the keys), v (mm along the plane), n (mm off the plane)
 *   aTime:    birth, life, seed, size in px at 900 px height
 *   aMotion:  launch speed, buoyant rise speed, sideways spread, curl rate
 *   aTint:    linear colour at birth
 * A short launch dies away under drag, and a steady buoyant rise carries the ember on, so it keeps
 * climbing through its whole life instead of stopping in mid air.
 */
const STRIDE = 14
/** Drag time of the launch, in seconds. */
const TAU = 0.2

const vertexShader = /* glsl */ `
uniform float uClock;
uniform float uTilt;
uniform float uPx;
attribute vec4 aTime;
attribute vec4 aMotion;
attribute vec3 aTint;
varying vec3 vColor;
varying float vSize;

void main() {
  float age = uClock - aTime.x;
  float life = aTime.y;
  if (age < 0.0 || age >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec3(0.0);
    vSize = 0.0;
    return;
  }
  float k = age / life;
  float seed = aTime.z;
  float v = position.y + aMotion.x * TAU * (1.0 - exp(-age / TAU)) + aMotion.y * age;
  // The column is narrow at the lip and opens as it rises: a steady sideways lean per spark, and
  // two sines in height and time that stand in for curl noise and grow with height.
  float h = max(v, 0.0) / 100.0;
  float curl = aMotion.w;
  float sway = 0.6 * sin(v * 0.045 + seed * 6.2831853 + age * curl)
    + 0.4 * sin(v * 0.11 - age * curl * 1.7 + seed * 17.0);
  float u = position.x + aMotion.z * v * h + sway * (1.5 + 13.0 * h);
  float n = position.z + 1.2 * sin(v * 0.07 + seed * 9.0 + age * curl * 0.8) * (0.5 + 4.0 * h);

  vec3 dir = vec3(0.0, sin(uTilt), -cos(uTilt));
  vec3 nrm = vec3(0.0, cos(uTilt), sin(uTilt));
  vec3 p = vec3(u, STRIKE_Y, STRIKE_Z) + dir * v + nrm * n;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);

  float size = max(aTime.w * uPx, 1.0);
  gl_PointSize = size;
  vSize = size;

  float fadeIn = smoothstep(0.0, 0.05, age);
  // Each ember goes out at its own moment.
  float fadeStart = 0.25 + 0.45 * fract(seed * 7.31);
  float fadeOut = 1.0 - smoothstep(fadeStart, 1.0, k);
  float flicker = 0.5 + 0.5 * sin(age * (14.0 + seed * 22.0) + seed * 40.0);
  float twinkle = 0.45 + 0.55 * flicker * flicker;
  vec3 hot = mix(aTint, vec3(1.0, 0.36, 0.1), 0.65) * 2.0;
  vec3 ember = vec3(1.0, 0.09, 0.025) * 1.45;
  vec3 col = mix(hot, ember, smoothstep(0.0, 0.35, k));
  // Keep the energy of a spark the same when a high pixel ratio makes it bigger.
  vColor = col * fadeIn * fadeOut * twinkle * (2.25 / max(size * size, 2.25));
}
`

const fragmentShader = /* glsl */ `
varying vec3 vColor;
varying float vSize;

void main() {
  float r = length(gl_PointCoord - 0.5);
  float mask = vSize < 2.5 ? 1.0 : 1.0 - smoothstep(0.15, 0.5, r);
  gl_FragColor = vec4(vColor * mask, 1.0);
}
`

export function createSparks(pool = 4000): Sparks {
  const data = new Float32Array(pool * STRIDE)
  for (let i = 0; i < pool; i++) {
    data[i * STRIDE + 3] = -1e6
    data[i * STRIDE + 4] = 0
  }
  const buffer = new InterleavedBuffer(data, STRIDE).setUsage(DynamicDrawUsage)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new InterleavedBufferAttribute(buffer, 3, 0))
  geometry.setAttribute('aTime', new InterleavedBufferAttribute(buffer, 4, 3))
  geometry.setAttribute('aMotion', new InterleavedBufferAttribute(buffer, 4, 7))
  geometry.setAttribute('aTint', new InterleavedBufferAttribute(buffer, 3, 11))

  const uniforms = {
    uClock: { value: 0 },
    uTilt: { value: 0 },
    uPx: { value: 1 },
  }
  const material = new ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    defines: {
      STRIKE_Y: STRIKE_Y.toFixed(3),
      STRIKE_Z: STRIKE_Z.toFixed(3),
      TAU: TAU.toFixed(3),
    },
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  })
  const points = new Points(geometry, material)
  points.frustumCulled = false
  points.renderOrder = 2

  const bufferSize = new Vector2()
  points.onBeforeRender = (renderer) => {
    // Sizes are given for a 900 px tall picture; scale them to the target being drawn.
    const target = renderer.getRenderTarget()
    const height = target ? target.height : renderer.getDrawingBufferSize(bufferSize).y
    uniforms.uPx.value = height / 900
  }

  const first = { start: 0, count: 0 }
  const second = { start: 0, count: 0 }
  let head = 0
  let pendingStart = 0
  let pending = 0
  let clock = 0

  return {
    object: points,

    emit(x, r, g, b, count, energy) {
      const boost = 0.85 + 0.2 * energy
      const burst = count > 1
      // Spread a burst over almost a second and a key width, so it rises as a loose column and
      // not as one clump.
      const spread = burst ? 0.9 : 0.016
      // One draught carries a whole burst, so it leans and curls as a wisp.
      const draught = burst ? (Math.random() - 0.35) * 0.55 : 0.08
      const phase = Math.random()
      const width = burst ? 12 : 9
      for (let c = 0; c < count; c++) {
        if (pending === 0) pendingStart = head
        const o = head * STRIDE
        const life = 1.2 + Math.random() * 1.6
        const launch = (25 + Math.random() * 70) * boost
        // Reach is the launch distance plus the buoyant climb, mostly low with a few embers up to about 170 mm,
        // so the column is filled from the lip up.
        const reach = (20 + 150 * Math.random() ** 1.6) * boost
        data[o] = x + (Math.random() - 0.5) * width
        data[o + 1] = Math.random() * 1.5
        data[o + 2] = 0.5 + Math.random() * 2
        data[o + 3] = clock + Math.random() * spread
        data[o + 4] = life
        data[o + 5] = (phase + Math.random() * 0.3) % 1
        data[o + 6] = 0.9 + Math.random() * 0.4
        data[o + 7] = launch
        data[o + 8] = Math.max(4, reach - launch * TAU) / life
        data[o + 9] = draught + (Math.random() - 0.5) * 0.25
        data[o + 10] = 1 + Math.random() * 1.2
        data[o + 11] = r
        data[o + 12] = g
        data[o + 13] = b
        head = (head + 1) % pool
        pending = Math.min(pending + 1, pool)
      }
    },

    update(dt, tilt) {
      clock += dt
      uniforms.uClock.value = clock
      uniforms.uTilt.value = tilt
      if (pending === 0) return
      const ranges = buffer.updateRanges
      ranges.length = 0
      if (pending < pool) {
        const end = pendingStart + pending
        first.start = pendingStart * STRIDE
        first.count = (Math.min(end, pool) - pendingStart) * STRIDE
        ranges.push(first)
        if (end > pool) {
          second.start = 0
          second.count = (end - pool) * STRIDE
          ranges.push(second)
        }
      }
      // With no ranges, three uploads the whole buffer.
      buffer.needsUpdate = true
      pending = 0
    },

    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
}

import {
  BufferGeometry,
  DepthTexture,
  Float32BufferAttribute,
  HalfFloatType,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from 'three'
import type { PerspectiveCamera, Texture } from 'three'
import type { CreatePost, Post } from './parts'

const LEVELS = 6
const THRESHOLD = 1.0
const KNEE = 0.4
/** How much of each wider level reaches the next finer one. High values make a wide bloom. */
const SCATTER = 0.6
const BLOOM = 0.32
/**
 * A second, wider and fainter bloom from a lower threshold: the soft veil of light that hangs
 * around the sounding keys and the notes. Lit keys at rest stay under its knee.
 */
const VEIL_THRESHOLD = 0.45
const VEIL_KNEE = 0.35
const VEIL_SCATTER = 0.85
const VEIL = 0.1
/** The faint far tail of the veil is cut, so the black around the stage is not lifted. */
const VEIL_FLOOR = 0.0008
/** The share of a 1.5 px blur in the image, so fine detail such as the gaps of the keys does not shimmer. */
const SOFTEN = 0.08
/** Bloom input is clamped to this, so one hot or broken pixel cannot light a whole region. */
const BLOOM_MAX = 20
/**
 * Depth blur when the camera looks along the keyboard: it starts this many times the focus
 * distance away and is full at the second. The radius is in px at 900 px height.
 */
const DOF_START = 1.25
const DOF_FULL = 2.6
const DOF_RADIUS = 3
/** How far the view axis must turn towards the keyboard (|x| of the unit direction). */
const DOF_FROM = 0.5
const DOF_TO = 0.68

/** Where the tone curve leaves the straight line. Linear values below it pass unchanged. */
export const SHOULDER = 0.6

/**
 * The scene value whose largest channel the tone curve maps to `y` (linear, 0 to 1). Colours that
 * must come out of the post pass at a given sRGB value are set with this.
 */
export function untone(y: number): number {
  if (y <= SHOULDER) return y
  const t = Math.min((y - SHOULDER) / (1 - SHOULDER), 0.97)
  return SHOULDER - (1 - SHOULDER) * Math.log(1 - t)
}

const fullscreenVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const prefilterFragment = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;

vec3 tap(float x, float y) {
  vec3 c = texture(tSrc, vUv + vec2(x, y) * uTexel).rgb;
  // min and max are undefined for NaN, so test first. The comparison also catches NaN when a
  // driver folds isnan away.
  bool bad = any(isnan(c)) || any(isinf(c)) || !(c.r + c.g + c.b < 1e6);
  return bad ? vec3(0.0) : clamp(c, 0.0, BLOOM_MAX);
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
  vec3 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
  vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
  vec3 j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
  // Karis average: weigh each group by inverse brightness so a lone hot pixel, such as a spark,
  // counts about as much as an ordinary one and cannot flicker or blow up the bloom.
  vec3 g0 = (j + k + l + m) * 0.25;
  vec3 g1 = (a + b + d + e) * 0.25;
  vec3 g2 = (b + c + e + f) * 0.25;
  vec3 g3 = (d + e + g + h) * 0.25;
  vec3 g4 = (e + f + h + i) * 0.25;
  float w0 = 0.5 / (1.0 + luma(g0));
  float w1 = 0.125 / (1.0 + luma(g1));
  float w2 = 0.125 / (1.0 + luma(g2));
  float w3 = 0.125 / (1.0 + luma(g3));
  float w4 = 0.125 / (1.0 + luma(g4));
  vec3 col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);

  // Soft knee threshold.
  float bright = max(col.r, max(col.g, col.b));
  float knee = clamp(bright - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  knee = knee * knee / (4.0 * uKnee + 1e-5);
  col *= max(knee, bright - uThreshold) / max(bright, 1e-5);
  gl_FragColor = vec4(col, 1.0);
}
`

const downFragment = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;

vec3 tap(float x, float y) { return texture(tSrc, vUv + vec2(x, y) * uTexel).rgb; }

void main() {
  vec3 col = tap(0.0, 0.0) * 0.125;
  col += (tap(-2.0, 2.0) + tap(2.0, 2.0) + tap(-2.0, -2.0) + tap(2.0, -2.0)) * 0.03125;
  col += (tap(0.0, 2.0) + tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, -2.0)) * 0.0625;
  col += (tap(-1.0, 1.0) + tap(1.0, 1.0) + tap(-1.0, -1.0) + tap(1.0, -1.0)) * 0.125;
  gl_FragColor = vec4(col, 1.0);
}
`

const upFragment = /* glsl */ `
uniform sampler2D tLow;
uniform sampler2D tHigh;
uniform vec2 uTexel;
uniform float uScatter;
varying vec2 vUv;

vec3 tap(float x, float y) { return texture(tLow, vUv + vec2(x, y) * uTexel).rgb; }

void main() {
  vec3 tent = tap(0.0, 0.0) * 4.0;
  tent += (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0;
  tent += tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
  tent /= 16.0;
  gl_FragColor = vec4(mix(texture(tHigh, vUv).rgb, tent, uScatter), 1.0);
}
`

const compositeFragment = /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tBloom;
uniform sampler2D tVeil;
uniform float uBloom;
uniform float uVeil;
uniform float uTime;
uniform vec2 uResolution;
uniform float uDof;
uniform float uFocus;
uniform float uDofRadius;
uniform vec2 uClip;
varying vec2 vUv;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 ring(vec2 a, vec2 b) {
  return (texture(tScene, vUv + a).rgb + texture(tScene, vUv - a).rgb
    + texture(tScene, vUv + b).rgb + texture(tScene, vUv - b).rgb) * 0.25;
}

// Linear toe, then an exponential shoulder that meets 1 with slope 1 at the knee.
float shoulder(float x) {
  const float s = SHOULDER;
  return x < s ? x : s + (1.0 - s) * (1.0 - exp(-(x - s) / (1.0 - s)));
}

vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

// Chris Wellons' lowbias32. Nested per axis, so no lattice of the pixel grid survives the mixing.
uint mixBits(uint x) {
  x ^= x >> 16;
  x *= 0x7feb352du;
  x ^= x >> 15;
  x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}
float hash(uvec2 p, uint frame) {
  uint n = mixBits(p.x + mixBits(p.y + mixBits(frame)));
  return float(n >> 8) * (1.0 / 16777216.0);
}

void main() {
  // Four bilinear taps in a rotated square make a small blur of about 1.5 px. Far from the focus
  // the square grows, and a second one turned by 45 degrees fills it in.
  vec2 pixel = 1.0 / uResolution;
  vec3 sharp = texture(tScene, vUv).rgb;
  float coc = 0.0;
  if (uDof > 0.001) {
    // Empty background has no depth, and the notes drawn over it write none: keep them sharp.
    float d = texture(tDepth, vUv).r;
    float far = uClip.x * uClip.y / (uClip.y - d * (uClip.y - uClip.x));
    coc = d < 0.99999 ? uDof * smoothstep(uFocus * DOF_START, uFocus * DOF_FULL, far) : 0.0;
  }
  float radius = 1.0 + coc * uDofRadius;
  vec3 soft = ring(vec2(0.75, 0.25) * pixel * radius, vec2(-0.25, 0.75) * pixel * radius);
  if (coc > 0.02) {
    soft = 0.5 * (soft
      + ring(vec2(0.35, 0.35) * pixel * radius, vec2(-0.35, 0.35) * pixel * radius));
  }
  vec3 veil = max(texture(tVeil, vUv).rgb * uVeil - VEIL_FLOOR, 0.0);
  float blend = SOFTEN + (1.0 - SOFTEN) * min(coc * 1.2, 1.0);
  vec3 c = mix(sharp, soft, blend) + texture(tBloom, vUv).rgb * uBloom + veil;
  // The room is never quite black.
  c = max(c, vec3(0.0)) + vec3(0.0006, 0.0005, 0.0010);

  // Curve the largest channel and scale the others with it, so saturated notes stay saturated.
  float peak = max(c.r, max(c.g, c.b));
  float mapped = shoulder(peak);
  vec3 col = c * (mapped / max(peak, 1e-5));
  // Only very hot light, such as the core of a flare, runs to white.
  col = mix(col, vec3(mapped), smoothstep(2.0, 10.0, peak) * 0.7);

  vec2 d = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
  float r = length(d) / length(vec2(uResolution.x / uResolution.y, 1.0) * 0.5);
  col *= 1.0 - 0.32 * smoothstep(0.35, 1.05, r);

  vec3 srgb = toSrgb(col);
  uvec2 px = uvec2(gl_FragCoord.xy);
  uint frame = uint(mod(floor(uTime * 60.0), 65536.0));
  // Grain only where there is something to see; black stays black.
  float grain = (hash(px, frame) - 0.5) * 0.005 * smoothstep(0.03, 0.2, luma(srgb));
  // Triangular dither, at most half an 8-bit step either way: enough to break up bands in the
  // dark gradients without a visible noise floor.
  float tri = hash(px, frame + 7919u) + hash(px, frame + 104729u) - 1.0;
  gl_FragColor = vec4(srgb + grain + tri * (0.5 / 255.0), 1.0);
}
`

function target(samples = 0, depth = false): WebGLRenderTarget {
  return new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: false,
    depthBuffer: depth,
    stencilBuffer: false,
    samples,
  })
}

function pass(fragmentShader: string, uniforms: ShaderMaterial['uniforms']): ShaderMaterial {
  return new ShaderMaterial({
    uniforms,
    vertexShader: fullscreenVertex,
    fragmentShader,
    defines: {
      SHOULDER: SHOULDER.toFixed(3),
      BLOOM_MAX: BLOOM_MAX.toFixed(1),
      VEIL_FLOOR: VEIL_FLOOR.toFixed(5),
      SOFTEN: SOFTEN.toFixed(3),
      DOF_START: DOF_START.toFixed(3),
      DOF_FULL: DOF_FULL.toFixed(3),
    },
    depthTest: false,
    depthWrite: false,
  })
}

interface Chain {
  down: WebGLRenderTarget[]
  up: WebGLRenderTarget[]
  threshold: number
  knee: number
  scatter: number
  /** The first level is the scene size shifted right by this. */
  first: number
  levels: number
}

function chain(threshold: number, knee: number, scatter: number, first: number,
  levels: number): Chain {
  const down: WebGLRenderTarget[] = []
  const up: WebGLRenderTarget[] = []
  for (let i = 0; i < levels; i++) down.push(target())
  for (let i = 0; i < levels - 1; i++) up.push(target())
  return { down, up, threshold, knee, scatter, first, levels }
}

/** The x share of the view axis where the depth blur fades in, as a smooth step. */
function sideways(x: number): number {
  const t = Math.min(1, Math.max(0, (Math.abs(x) - DOF_FROM) / (DOF_TO - DOF_FROM)))
  return t * t * (3 - 2 * t)
}

export const createPost: CreatePost = (renderer): Post => {
  const sceneTarget = target(4, true)
  // Resolved from the multisampled buffer with the colour, for the depth blur.
  const depthTexture = new DepthTexture(1, 1)
  sceneTarget.depthTexture = depthTexture
  const bloom = chain(THRESHOLD, KNEE, SCATTER, 1, LEVELS)
  // The veil is wide and faint, so it starts at quarter size: the prefilter taps two scene pixels
  // apart already cover each of its pixels, and its widest level stays the same.
  const veil = chain(VEIL_THRESHOLD, VEIL_KNEE, VEIL_SCATTER, 2, LEVELS - 1)
  const chains = [bloom, veil]

  const prefilter = pass(prefilterFragment, {
    tSrc: { value: null as Texture | null },
    uTexel: { value: new Vector2() },
    uThreshold: { value: THRESHOLD },
    uKnee: { value: KNEE },
  })
  const downsample = pass(downFragment, {
    tSrc: { value: null as Texture | null },
    uTexel: { value: new Vector2() },
  })
  const upsample = pass(upFragment, {
    tLow: { value: null as Texture | null },
    tHigh: { value: null as Texture | null },
    uTexel: { value: new Vector2() },
    uScatter: { value: SCATTER },
  })
  const composite = pass(compositeFragment, {
    tScene: { value: sceneTarget.texture },
    tDepth: { value: depthTexture },
    tBloom: { value: null as Texture | null },
    tVeil: { value: null as Texture | null },
    uBloom: { value: BLOOM },
    uVeil: { value: VEIL },
    uTime: { value: 0 },
    uResolution: { value: new Vector2(1, 1) },
    uDof: { value: 0 },
    uFocus: { value: 800 },
    uDofRadius: { value: DOF_RADIUS },
    uClip: { value: new Vector2(1, 1000) },
  })

  // One triangle that covers the screen.
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const quad = new Mesh(geometry, composite)
  quad.frustumCulled = false
  const quadScene = new Scene()
  quadScene.add(quad)
  const quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

  const bufferSize = new Vector2()
  const view = new Vector3()
  const eye = new Vector3()

  /** Depth blur strength and focus distance for this frame, from where the camera looks. */
  function focus(camera: PerspectiveCamera) {
    camera.getWorldDirection(view)
    camera.getWorldPosition(eye)
    composite.uniforms.uDof.value = sideways(view.x)
    // Focus where the view axis meets the plane of the key tops.
    const distance = view.y < -0.05 ? -eye.y / view.y : 800
    composite.uniforms.uFocus.value = Math.min(3000, Math.max(150, distance))
    const clip = composite.uniforms.uClip.value as Vector2
    clip.set(camera.near, camera.far)
  }

  function draw(material: ShaderMaterial, to: WebGLRenderTarget | null) {
    quad.material = material
    renderer.setRenderTarget(to)
    renderer.render(quadScene, quadCamera)
  }

  function texel(material: ShaderMaterial, from: WebGLRenderTarget) {
    const value = material.uniforms.uTexel.value as Vector2
    value.set(1 / from.width, 1 / from.height)
  }

  /** Threshold the scene into the chain, blur it down and back up; returns the result. */
  function blur(c: Chain): Texture {
    prefilter.uniforms.tSrc.value = sceneTarget.texture
    prefilter.uniforms.uThreshold.value = c.threshold
    prefilter.uniforms.uKnee.value = c.knee
    texel(prefilter, sceneTarget)
    draw(prefilter, c.down[0])

    for (let i = 1; i < c.levels; i++) {
      downsample.uniforms.tSrc.value = c.down[i - 1].texture
      texel(downsample, c.down[i - 1])
      draw(downsample, c.down[i])
    }

    upsample.uniforms.uScatter.value = c.scatter
    let low = c.down[c.levels - 1]
    for (let i = c.levels - 2; i >= 0; i--) {
      upsample.uniforms.tLow.value = low.texture
      upsample.uniforms.tHigh.value = c.down[i].texture
      texel(upsample, low)
      draw(upsample, c.up[i])
      low = c.up[i]
    }
    return c.up[0].texture
  }

  return {
    size() {
      // index.ts sizes the renderer first; its drawing buffer is the exact pixel size.
      renderer.getDrawingBufferSize(bufferSize)
      const w = Math.max(1, Math.floor(bufferSize.x))
      const h = Math.max(1, Math.floor(bufferSize.y))
      sceneTarget.setSize(w, h)
      for (const c of chains) {
        for (let i = 0; i < c.levels; i++) {
          const lw = Math.max(1, w >> (i + c.first))
          const lh = Math.max(1, h >> (i + c.first))
          c.down[i].setSize(lw, lh)
          if (i < c.levels - 1) c.up[i].setSize(lw, lh)
        }
      }
      const resolution = composite.uniforms.uResolution.value as Vector2
      resolution.set(w, h)
      composite.uniforms.uDofRadius.value = DOF_RADIUS * h / 900
    },

    render(scene, camera, time) {
      renderer.setRenderTarget(sceneTarget)
      renderer.render(scene, camera)

      composite.uniforms.tBloom.value = blur(bloom)
      composite.uniforms.tVeil.value = blur(veil)
      composite.uniforms.uTime.value = time
      focus(camera)
      draw(composite, null)
    },

    dispose() {
      sceneTarget.dispose()
      depthTexture.dispose()
      for (const c of chains) {
        for (const t of c.down) t.dispose()
        for (const t of c.up) t.dispose()
      }
      for (const m of [prefilter, downsample, upsample, composite]) m.dispose()
      geometry.dispose()
    },
  }
}

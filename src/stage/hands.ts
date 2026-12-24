import {
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshDepthMaterial,
  MeshDistanceMaterial,
  MeshPhysicalMaterial,
  NoColorSpace,
  Quaternion,
  ShaderChunk,
  SRGBColorSpace,
  Vector3,
} from 'three'
import type { BufferGeometry, IUniform, Material, Matrix4, Texture } from 'three'
import type { Hands } from './parts'
import { forearmGeometry, loadHandShape } from './hand-mesh'
import type { HandShape } from './hand-mesh'
import { createSleeve, surfaceDetail } from './sleeves'
import type { Sleeve } from './sleeves'

const BONES = 17

// Each bone is a dual quaternion: the rotation, then half the translation times the rotation.
// Blending them keeps the flesh at the base of a bent finger from collapsing into the joint.
const skinning = /* glsl */ `
uniform vec4 uBones[${2 * BONES}];
attribute vec4 aJoint;
attribute vec4 aWeight;
vec3 dqRotate(vec4 q, vec3 p) {
  return p + 2. * cross(q.xyz, cross(q.xyz, p) + q.w * p);
}
void dqSkin(out vec3 pos, out vec3 dir) {
  vec4 first = uBones[2 * int(aJoint.x)];
  vec4 q = vec4(0.);
  vec4 d = vec4(0.);
  for (int i = 0; i < 4; i++) {
    int j = 2 * int(aJoint[i]);
    // q and -q are the same rotation. Blend along the shorter arc.
    float w = dot(first, uBones[j]) < 0. ? -aWeight[i] : aWeight[i];
    q += w * uBones[j];
    d += w * uBones[j + 1];
  }
  float scale = inversesqrt(dot(q, q));
  q *= scale;
  d *= scale;
  vec3 move = 2. * (q.w * d.xyz - d.w * q.xyz + cross(q.xyz, d.xyz));
  pos = dqRotate(q, position) + move;
  dir = dqRotate(q, normal);
}
`

const skinVertexPars = /* glsl */ `
${skinning}
uniform float uGlow[5];
attribute vec4 aSkin;
attribute vec2 aTip;
varying vec3 vRest;
varying vec4 vBio;
varying vec2 vTip;
varying float vGlow;
`

// Bones 1 to 15 are the three phalanges of each finger, thumb first.
const skinNormalVertex = /* glsl */ `
vec3 skinPos;
vec3 objectNormal;
dqSkin(skinPos, objectNormal);
vRest = position;
vBio = aSkin;
vTip = aTip;
vGlow = 0.;
for (int i = 0; i < 4; i++) {
  int j = int(aJoint[i]);
  if (j >= 1 && j <= 15) vGlow += aWeight[i] * uGlow[(j - 1) / 3];
}
`

const shadowVertex = /* glsl */ `
vec3 transformed;
vec3 skinDir;
dqSkin(transformed, skinDir);
`

const skinPars = /* glsl */ `
uniform float uCover;
uniform float uWrist;
varying vec3 vRest;
varying vec4 vBio;
varying vec2 vTip;
varying float vGlow;
float skinNail;
float skinThin;
${surfaceDetail}
// The extensor tendons fan from the wrist to the four knuckles of the bind pose.
float skinTendons(vec3 s) {
  float sum = 0.;
  for (int i = 0; i < 4; i++) {
    vec2 k = i == 0 ? vec2(-33.9, -100.4) : i == 1 ? vec2(-10.8, -102.5)
      : i == 2 ? vec2(11.3, -98.8) : vec2(31.3, -90.8);
    float f = float(i);
    float t = s.z / k.y;
    float a = (s.x - k.x * (.43 + .56 * t) - sin(t * 6. + f) * 1.52)
      / (3.2 + .6 * sin(t * 4.4 + f));
    float b = (s.z + 54. + f * 5.) / 48.;
    sum += exp(-a * a - b * b);
  }
  return sum;
}
`

// Everything is sampled in the rest pose, so the detail moves with the skin. Each band of detail
// fades out once it is smaller than a pixel. Skin deep inside a sleeve is never seen, and drawing
// it would let it poke through where the cloth lies close. A colour map replaces the tone.
const skinColour = /* glsl */ `
if (vRest.z > uCover) discard;
float skinFoot = max(length(dFdx(vRest)), length(dFdy(vRest)));
skinNail = smoothstep(.29, .66, vBio.x);
float skinCuticle = sin(skinNail * PI);
float skinVein = vBio.y;
float skinJoint = vBio.z;
float skinBack = vBio.w;
float skinTip = vTip.x * (1. - skinNail);
float skinBlotch = detailNoise(vRest * .034 + 11.);
float skinMottle = detailNoise(vRest * .12);
float skinFleck = detailNoise(vRest * .85 + 3.);
float skinPore = detailNoise(vRest * 2.3 + 7.);
float skinFold = detailNoise(vRest * vec3(.14, .26, .66) + skinMottle * .6);
float skinFine = 1. - smoothstep(.3, .9, skinFoot * .85);
float skinCrease = (1. - smoothstep(0., .24, abs(skinFold - .5) * 2.))
  * smoothstep(.15, .7, skinJoint) * (1. - smoothstep(.5, 1.6, skinFoot * .66));
// A warm tan with a little rose in it. The knuckles and joints are darker and redder, where the
// skin is thin and creased.
vec3 skinTone = mix(vec3(.42, .2, .15), vec3(.55, .29, .22), .6 * skinBlotch + .4 * skinMottle);
float skinFlush = clamp(
  .35 * skinJoint + .7 * skinTip + .3 * (skinMottle - .5) + .12 * (1. - skinBack), 0., 1.);
skinTone *= mix(vec3(1.), vec3(1.04, .78, .76), skinFlush);
skinTone *= mix(vec3(1.), vec3(.84, .62, .58), smoothstep(.1, .8, skinJoint) * skinBack);
skinTone *= mix(vec3(1.), vec3(.8, .84, .96), .8 * skinVein * skinBack);
skinTone *= 1. - .2 * skinCrease;
skinTone *= 1. + .1 * (skinFleck - .5) * skinFine;
// A nail is paler than the skin around it, with a white free edge.
vec3 skinNailTone = mix(vec3(.66, .43, .4), vec3(.84, .76, .7), smoothstep(.68, .92, vTip.y));
skinTone = mix(skinTone, skinNailTone, skinNail);
skinTone *= 1. - .22 * skinCuticle;
#ifdef USE_MAP
// The forearm has no texture coordinates and keeps the procedural tone. The map fades into it
// before the open end of the hand mesh, so the join shows no change of colour.
diffuseColor.rgb = mix(diffuseColor.rgb, skinTone,
  smoothstep(uWrist - 30., uWrist - 4., vRest.z));
// Blood gives lit skin a rose tint, most of all in the fingers.
diffuseColor.rgb *= mix(vec3(1.02, .92, .91), vec3(1.06, .82, .8), vTip.x * (1. - skinNail));
#else
diffuseColor.rgb *= skinTone;
#endif
skinThin = max(vTip.x, .8 * (1. - smoothstep(-110., -70., vRest.z))) * (1. - .6 * skinNail);
`

const skinRoughness = /* glsl */ `
#ifndef USE_ROUGHNESSMAP
roughnessFactor = clamp(roughnessFactor + .08 * (skinMottle - .5) + .05 * skinJoint
  + .04 * skinCrease - .03 * skinBack, .44, .62);
#endif
roughnessFactor = mix(roughnessFactor, .26, skinNail);
`

// A normal map carries the pores and fine creases itself. The tendons and veins stay, because
// they belong to the pose more than to the texture.
const skinNormal = /* glsl */ `
#ifdef USE_NORMALMAP
float skinHeight = 0.;
#else
float skinPoreFade = 1. - smoothstep(.3, .9, skinFoot * 2.3);
float skinHeight = (.045 * (skinPore - .5) * skinPoreFade + .06 * (skinFleck - .5) * skinFine
  + .12 * skinMottle - .09 * skinCrease) * (1. - .9 * skinNail);
skinHeight -= .1 * skinCuticle;
#endif
skinHeight += .5 * skinTendons(vRest) * skinBack + .24 * skinVein;
normal = detailRelief(-vViewPosition, normal, skinHeight);
`

// The light of a sounding key scatters inside the flesh of the finger above it. It is strongest
// in the tip and where the finger is thin at its sides, and dies out before the middle joint.
const skinGlow = /* glsl */ `
float skinRim = 1. - abs(dot(normal, normalize(vViewPosition)));
float skinReach = smoothstep(.15, .95, vTip.x);
totalEmissiveRadiance += vec3(.4, .04, .02) * vGlow * skinReach * skinReach
  * (.3 + .7 * skinRim * skinRim) * (1. - .7 * skinNail);
`

// Red light travels furthest under the skin, so it wraps further past the terminator. Light from
// behind comes through the thin parts, tinted by blood.
const skinLight = /* glsl */ `
void RE_Direct_Skin(const in IncidentLight directLight, const in vec3 geometryPosition,
  const in vec3 geometryNormal, const in vec3 geometryViewDir,
  const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material,
  inout ReflectedLight reflectedLight) {
  RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir,
    geometryClearcoatNormal, material, reflectedLight);
  float nl = dot(geometryNormal, directLight.direction);
  // A narrow wrap keeps the terminator soft and red without flattening the form.
  vec3 wrap = mix(vec3(.32, .12, .09), vec3(.04), skinNail);
  vec3 soft = clamp((vec3(nl) + wrap) / (1. + wrap), 0., 1.);
  reflectedLight.directDiffuse += .7 * max(soft - saturate(nl), 0.) * directLight.color
    * BRDF_Lambert(material.diffuseContribution);
  vec3 bent = normalize(directLight.direction + geometryNormal * .45);
  float through = pow(saturate(dot(geometryViewDir, -bent)), 3.) + .4 * saturate(-nl);
  reflectedLight.directDiffuse += directLight.color * (through * skinThin) * vec3(.5, .1, .045);
}
#undef RE_Direct
#define RE_Direct RE_Direct_Skin
`

// Fill light alone made the skin even and waxy. Less of it lets the key light model the form.
// In dim light, as under the cool Concert key, the eye reads skin as a deep red-brown: light
// that went deep under the skin is redder and makes up more of what little comes back. Shift
// the hue of dim diffuse light towards that brown at the same luminance. Green held high here
// reads as olive.
const skinAmbient = /* glsl */ `
reflectedLight.indirectDiffuse *= .55;
reflectedLight.indirectSpecular *= .8;
vec3 skinLit = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
float skinLum = dot(skinLit, vec3(.2126, .7152, .0722));
float skinDim = (1. - smoothstep(.02, .14, skinLum)) * (1. - skinNail);
vec3 skinBrown = skinLum * vec3(2.1, .7, .6);
vec3 skinShift = mix(vec3(1.), clamp(skinBrown / max(skinLit, vec3(1e-5)), 0., 4.), .75 * skinDim);
reflectedLight.directDiffuse *= skinShift;
reflectedLight.indirectDiffuse *= skinShift;
`

// The only point lights are those of the sounding keys, close to the fingers. Compress them, or
// the nearest finger burns out to one flat colour and loses its form.
const POINT = 'getPointLightInfo( pointLight, geometryPosition, directLight );'
const skinLights = ShaderChunk.lights_fragment_begin.replace(
  POINT,
  `${POINT}
  directLight.color *= .45 / (1. + .9 * max(directLight.color.r, directLight.color.g));`,
)

const nailCoat = /* glsl */ `
#ifdef USE_CLEARCOAT
material.clearcoat *= skinNail;
#endif
`

type Bones = IUniform<Float32Array>
type Cover = IUniform<number>
type Glow = IUniform<Float32Array>

/** Insert `code` after a three.js shader chunk. */
const after = (source: string, chunk: string, code: string) =>
  source.replace(`#include <${chunk}>`, `#include <${chunk}>\n${code}`)

const SKIN_ROUGHNESS = 0.52

function skinMaterial(bones: Bones, cover: Cover, glow: Glow, wrist: number) {
  const material = new MeshPhysicalMaterial({
    // Lifts the skin texture to a warm, light tone.
    color: new Color(1.38, 1.24, 1.08),
    roughness: SKIN_ROUGHNESS,
    metalness: 0,
    ior: 1.4,
    sheen: 0.08,
    sheenRoughness: 0.6,
    sheenColor: new Color(0.85, 0.62, 0.58),
    // Masked to the nails in the shader.
    clearcoat: 1,
    clearcoatRoughness: 0.14,
    side: DoubleSide,
  })
  const wristEnd = { value: wrist }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBones = bones
    shader.uniforms.uCover = cover
    shader.uniforms.uGlow = glow
    shader.uniforms.uWrist = wristEnd
    shader.vertexShader = after(shader.vertexShader, 'common', skinVertexPars)
      .replace('#include <beginnormal_vertex>', skinNormalVertex)
      .replace('#include <begin_vertex>', 'vec3 transformed = skinPos;')
    let fragment = after(shader.fragmentShader, 'common', skinPars)
    fragment = after(fragment, 'color_fragment', skinColour)
    fragment = after(fragment, 'roughnessmap_fragment', skinRoughness)
    fragment = after(fragment, 'normal_fragment_maps', skinNormal)
    fragment = after(fragment, 'emissivemap_fragment', skinGlow)
    fragment = after(fragment, 'lights_physical_pars_fragment', skinLight)
    fragment = fragment.replace('#include <lights_fragment_begin>', skinLights)
    fragment = after(fragment, 'lights_fragment_end', skinAmbient)
    shader.fragmentShader = after(fragment, 'lights_physical_fragment', nailCoat)
  }
  material.customProgramCacheKey = () => 'openpiano-skin'
  return material
}

/** Image textures for the skin of the hand. Each is optional; a missing one stays procedural. */
export interface SkinMaps {
  map?: Texture | null
  normalMap?: Texture | null
  roughnessMap?: Texture | null
  /**
   * Gives a hand mesh the texture coordinates that the maps were made for. It returns false when
   * the layout does not fit the mesh, which then keeps the procedural skin.
   */
  unwrap?: ((geometry: BufferGeometry) => boolean) | null
}

const skinMaps: SkinMaps = {}
/** Hand materials alive now, with the geometry they draw. */
const mappable = new Map<MeshPhysicalMaterial, BufferGeometry>()

function useMaps(material: MeshPhysicalMaterial, geometry: BufferGeometry) {
  if (!geometry.hasAttribute('uv') && skinMaps.unwrap) skinMaps.unwrap(geometry)
  // The maps need texture coordinates. Without them the procedural skin stays.
  const uv = geometry.hasAttribute('uv')
  const map = uv ? (skinMaps.map ?? null) : null
  if (map && map.colorSpace === NoColorSpace) map.colorSpace = SRGBColorSpace
  const normalMap = uv ? (skinMaps.normalMap ?? null) : null
  const roughnessMap = uv ? (skinMaps.roughnessMap ?? null) : null
  if (
    material.map === map &&
    material.normalMap === normalMap &&
    material.roughnessMap === roughnessMap
  ) {
    return
  }
  material.map = map
  material.normalMap = normalMap
  material.roughnessMap = roughnessMap
  // The map holds the whole roughness; three.js multiplies it by the factor.
  material.roughness = roughnessMap ? 1 : SKIN_ROUGHNESS
  material.needsUpdate = true
}

/**
 * Give the hands image textures. They apply to hands made before and after the call, and only
 * where the hand mesh has, or `unwrap` gives it, a `uv` attribute. Pass null to drop a map.
 */
export function applySkinMaps(maps: SkinMaps) {
  if ('unwrap' in maps) skinMaps.unwrap = maps.unwrap
  if ('map' in maps) skinMaps.map = maps.map
  if ('normalMap' in maps) skinMaps.normalMap = maps.normalMap
  if ('roughnessMap' in maps) skinMaps.roughnessMap = maps.roughnessMap
  for (const [material, geometry] of mappable) useMaps(material, geometry)
}

/** Shadow passes skin the mesh the same way, so spot and point shadows follow the pose. */
function skinShadow<T extends MeshDepthMaterial | MeshDistanceMaterial>(
  material: T,
  bones: Bones,
) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBones = bones
    shader.vertexShader = after(shader.vertexShader, 'common', skinning).replace(
      '#include <begin_vertex>',
      shadowVertex,
    )
  }
  material.customProgramCacheKey = () => 'openpiano-skin-shadow'
  return material
}

/** What the hands read from a note. */
interface Sounding {
  readonly time: number
  readonly release: number
  readonly velocity: number
}

/** The part of a solved hand pose that the hands draw. */
interface ArmPose {
  readonly bones: readonly Matrix4[]
  readonly origin: Vector3
  readonly elbow: Vector3
  readonly tips: readonly { readonly event?: Sounding }[]
}

/** The glow of the note under each finger: a bright attack that settles while it sounds. */
function fingerGlow(pose: ArmPose, t: number, raw: Float32Array, out: Float32Array) {
  for (let i = 0; i < 5; i++) {
    const e = pose.tips[i]?.event
    let g = 0
    if (e && t > e.time - 0.03 && t < e.release + 0.18) {
      const onset = Math.min(1, (t - e.time + 0.03) / 0.03)
      const attack = Math.exp(-Math.max(0, t - e.time) * 4)
      const tail = t > e.release ? 1 - (t - e.release) / 0.18 : 1
      g = onset * tail * (0.5 + 0.5 * attack) * (0.6 + 0.4 * e.velocity)
    }
    raw[i] = g
  }
  // Light from one key also reaches the fingers beside it.
  for (let i = 0; i < 5; i++) {
    const side = Math.max(i > 0 ? raw[i - 1] : 0, i < 4 ? raw[i + 1] : 0)
    out[i] = Math.max(raw[i], 0.15 * side)
  }
}

interface Arm {
  readonly sleeve: Sleeve
  readonly materials: Material[]
  update(joints: ArmPose, shoulder: Vector3, t: number): void
}

function arm(
  root: Group,
  shape: HandShape,
  forearm: BufferGeometry,
  side: number,
  cover: Cover,
): Arm {
  const bones = new Float32Array(BONES * 8)
  for (let i = 0; i < BONES; i++) bones[i * 8 + 3] = 1
  const uniform: Bones = { value: bones }
  const glow: Glow = { value: new Float32Array(5) }
  const raw = new Float32Array(5)
  // The hand and the forearm share uniforms and, until maps arrive, one program. Only the hand
  // has texture coordinates, so only its material takes maps.
  const skin = skinMaterial(uniform, cover, glow, shape.wristEnd)
  const armSkin = skinMaterial(uniform, cover, glow, shape.wristEnd)
  mappable.set(skin, shape.geometry)
  useMaps(skin, shape.geometry)
  const depth = skinShadow(new MeshDepthMaterial(), uniform)
  const distance = skinShadow(new MeshDistanceMaterial(), uniform)
  // The left arm is the right one mirrored, as the performer solves it.
  for (const [geometry, material] of [
    [shape.geometry, skin],
    [forearm, armSkin],
  ] as const) {
    const mesh = new Mesh(geometry, material)
    mesh.customDepthMaterial = depth
    mesh.customDistanceMaterial = distance
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.scale.x = side
    root.add(mesh)
  }
  const sleeve = createSleeve(shape, side)
  root.add(sleeve.object)

  const rotation = new Quaternion()
  const shift = new Quaternion()
  const wrist = new Vector3()
  const elbow = new Vector3()
  return {
    sleeve,
    materials: [skin, armSkin, depth, distance],
    update(joints, shoulder, t) {
      for (let i = 0; i < BONES; i++) {
        const bone = joints.bones[i]
        const e = bone.elements
        rotation.setFromRotationMatrix(bone).toArray(bones, i * 8)
        shift.set(e[12] / 2, e[13] / 2, e[14] / 2, 0).multiply(rotation)
        shift.toArray(bones, i * 8 + 4)
      }
      fingerGlow(joints, t, raw, glow.value)
      wrist.copy(joints.origin)
      elbow.copy(joints.elbow)
      wrist.x *= side
      elbow.x *= side
      sleeve.update(wrist, elbow, shoulder)
    },
  }
}

export async function createHands(): Promise<Hands> {
  const shape = await loadHandShape()
  const forearm = forearmGeometry(shape)
  const object = new Group()
  object.name = 'hands'
  // Shared by both arms, which always wear the same clothes.
  const cover: Cover = { value: 1e6 }
  const left = arm(object, shape, forearm, -1, cover)
  const right = arm(object, shape, forearm, 1, cover)
  cover.value = right.sleeve.cover
  const leftShoulder = new Vector3()
  const rightShoulder = new Vector3()
  return {
    object,
    setClothes(clothes) {
      left.sleeve.show(clothes)
      right.sleeve.show(clothes)
      cover.value = right.sleeve.cover
    },
    update(performer, t) {
      // A slow breath and sway of the upper body. The shoulders sit wide and well back, behind
      // the fade of the cloth, so the pianist view sees the upper arms leave the frame as tubes.
      const bow = 0.013 * Math.sin(t * 1.58) + 0.008 * Math.cos(t * 2.34)
      const backZ = -3.5 * Math.cos(t * 1.97) + 190 * bow
      const z = 470 + backZ + 272 * bow
      leftShoulder.set(-235 + performer.lean * 0.83, 300 + performer.lean * 0.17, z)
      rightShoulder.set(235 + performer.lean * 0.83, 300 - performer.lean * 0.17, z)
      left.update(performer.left, leftShoulder, t)
      right.update(performer.right, rightShoulder, t)
    },
    dispose() {
      for (const side of [left, right]) {
        for (const material of side.materials) {
          if (material instanceof MeshPhysicalMaterial) mappable.delete(material)
          material.dispose()
        }
        side.sleeve.dispose()
      }
      shape.geometry.dispose()
      forearm.dispose()
    },
  }
}

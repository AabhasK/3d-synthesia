import {
  LinearSRGBColorSpace,
  NoToneMapping,
  type Object3D,
  PCFShadowMap,
  Scene,
  WebGLRenderer,
} from 'three'
import type { Thoughts } from './motion/mind'
import { Action, clonePoseSnapshot, createPoseSnapshot, Performer, prepare } from './motion'
import { LiveKeys, pick } from './live'
import type { PoseSnapshot } from './motion'
import type { PlayedNote } from '@openpiano/score'
import { defaultLook } from '../contract'
import type { CreateStage, Look, Stage } from '../contract'
import { createCameraRig } from './cameras'
import { createHands } from './hands'
import { createLights } from './lights'
import { createNotes } from './notes'
import { createPiano } from './piano'
import { createPost } from './post'
import { loadSkinMaps } from './skin-maps'

/** The time that a change of look takes, in seconds. */
const LOOK_FADE = 1.2
/** The time that the hands take to reach the first notes of a new score, in seconds. */
const HAND_BLEND = 0.85
/** The same for the hands that follow a player. They must arrive while the note still starts. */
const FOLLOW_BLEND = 0.15

export const createStage: CreateStage = async (canvas, look = {}): Promise<Stage> => {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    stencil: false,
    powerPreference: 'high-performance',
  })
  // Reading the shader log makes the page wait for the compiler.
  renderer.debug.checkShaderErrors = import.meta.env.DEV
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFShadowMap
  // The post pass does the tone mapping and the output colour space.
  renderer.toneMapping = NoToneMapping
  renderer.outputColorSpace = LinearSRGBColorSpace

  const piano = createPiano()
  const lights = createLights()
  const rig = createCameraRig()
  const notes = createNotes()
  // The skin maps load alongside the hand mesh. Maps that arrive before the hands are kept and
  // given to the hands when they are made. Until then the hands have the procedural skin.
  const maps = loadSkinMaps(Math.min(8, renderer.capabilities.getMaxAnisotropy()))
  const hands = await createHands()
  const post = createPost(renderer)
  const scene = new Scene()
  scene.add(piano.object, lights.object, notes.object, hands.object)

  let action = new Action(prepare([]).keysDown)
  let performer = new Performer([])
  const pose = createPoseSnapshot()
  let blend: { from: PoseSnapshot; left: number; whole: number } | undefined
  /** Present while somebody plays. */
  let live: LiveKeys | undefined
  /** The score time at which the clock of the performer starts. */
  let base = 0
  const css = { width: 1, height: 1 }
  let drawn = false
  let last = performance.now()

  function setLook(next: Partial<Look>, seconds: number) {
    if (next.lighting) lights.set(next.lighting, seconds)
    if (next.camera) rig.set(next.camera, seconds)
    if (next.palette) notes.setPalette(next.palette, seconds)
    if (next.clothes) hands.setClothes(next.clothes)
  }
  setLook({ ...defaultLook, ...look }, 0)
  // Draw everything once while the library is open, also what is out of view. This compiles all
  // shaders, so the first piece starts without a pause. The skin needs its textures for that.
  let warm = false
  let shown = 0

  const stage: Stage = {
    setNotes(list: PlayedNote[], thoughts?: Thoughts) {
      const { keysDown, events } = prepare(list)
      blend = drawn ? { from: clonePoseSnapshot(pose), left: HAND_BLEND, whole: HAND_BLEND } : undefined
      live = undefined
      base = 0
      rig.frame()
      action = new Action(keysDown)
      performer = new Performer(events, drawn, thoughts)
      notes.setNotes(list)
    },
    setLook(next) {
      setLook(next, LOOK_FADE)
    },
    play: {
      show(list) {
        live ??= new LiveKeys()
        live.notes = list
        notes.setNotes(list, true)
      },
      follow(list, start, thoughts) {
        if (!live) return
        blend = { from: clonePoseSnapshot(pose), left: FOLLOW_BLEND, whole: FOLLOW_BLEND }
        base = start
        performer = new Performer(prepare(list).events, true, thoughts, true)
      },
      frame: (frame) => rig.frame(frame),
      keyAt: (x, y) => pick(rig.camera, (2 * x) / css.width - 1, 1 - (2 * y) / css.height),
    },
    size(width, height, pixelRatio) {
      css.width = width
      css.height = height
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      rig.size(width, height)
      post.size(width, height, pixelRatio)
    },
    frame(t, playing) {
      shown = t
      const now = performance.now()
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now

      const handTime = t - base
      performer.at(handTime)
      if (blend) {
        blend.left -= dt
        if (blend.left <= 0) blend = undefined
        else performer.blendFrom(blend.from, 1 - blend.left / blend.whole)
      }
      performer.captureInto(pose)
      drawn = true

      // The performer solves the left hand in a mirrored frame.
      const focusX = (performer.right.origin.x - performer.left.origin.x) / 2
      lights.update(dt)
      rig.update(dt, t, focusX)
      notes.update(t, dt, playing, rig.noteTilt, rig.camera)
      piano.update((live ?? action).at(t), notes.glow)
      hands.update(performer, handTime)
      const culled: Object3D[] = []
      if (warm) {
        warm = false
        scene.traverse((part) => {
          if (part.frustumCulled) culled.push(part)
          part.frustumCulled = false
        })
      }
      post.render(scene, rig.camera, now / 1000)
      for (const part of culled) part.frustumCulled = true
    },
    dispose() {
      for (const part of [piano, lights, notes, hands, post]) part.dispose()
      renderer.dispose()
    },
  }
  void maps.then(() => {
    warm = true
    stage.frame(shown, false)
  })
  return stage
}

import { Scene, WebGLRenderer, PCFShadowMap, NoToneMapping, LinearSRGBColorSpace } from 'three'
import { Action, clonePoseSnapshot, createPoseSnapshot, Performer, prepare } from './motion'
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

export const createStage: CreateStage = async (canvas, look = {}): Promise<Stage> => {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    stencil: false,
    powerPreference: 'high-performance',
  })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFShadowMap
  // The post pass does the tone mapping and the output colour space.
  renderer.toneMapping = NoToneMapping
  renderer.outputColorSpace = LinearSRGBColorSpace

  const piano = createPiano()
  const lights = createLights()
  const rig = createCameraRig()
  const notes = createNotes()
  const hands = await createHands()
  // The hands start with the procedural skin and change over when the maps arrive.
  void loadSkinMaps(Math.min(8, renderer.capabilities.getMaxAnisotropy()))
  const post = createPost(renderer)
  const scene = new Scene()
  scene.add(piano.object, lights.object, notes.object, hands.object)

  let action = new Action(prepare([]).keysDown)
  let performer = new Performer([])
  const pose = createPoseSnapshot()
  let blend: { from: PoseSnapshot; left: number } | undefined
  let drawn = false
  let last = performance.now()

  function setLook(next: Partial<Look>, seconds: number) {
    if (next.lighting) lights.set(next.lighting, seconds)
    if (next.camera) rig.set(next.camera, seconds)
    if (next.palette) notes.setPalette(next.palette, seconds)
    if (next.clothes) hands.setClothes(next.clothes)
  }
  setLook({ ...defaultLook, ...look }, 0)

  return {
    setNotes(list: PlayedNote[]) {
      const { keysDown, events } = prepare(list)
      blend = drawn ? { from: clonePoseSnapshot(pose), left: HAND_BLEND } : undefined
      action = new Action(keysDown)
      performer = new Performer(events, drawn)
      notes.setNotes(list)
    },
    setLook(next) {
      setLook(next, LOOK_FADE)
    },
    size(width, height, pixelRatio) {
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
      rig.size(width, height)
      post.size(width, height, pixelRatio)
    },
    frame(t, playing) {
      const now = performance.now()
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now

      performer.at(t)
      if (blend) {
        blend.left -= dt
        if (blend.left <= 0) blend = undefined
        else performer.blendFrom(blend.from, 1 - blend.left / HAND_BLEND)
      }
      performer.captureInto(pose)
      drawn = true

      // The performer solves the left hand in a mirrored frame.
      const focusX = (performer.right.origin.x - performer.left.origin.x) / 2
      lights.update(dt)
      rig.update(dt, t, focusX)
      notes.update(t, dt, playing, rig.noteTilt, rig.camera)
      piano.update(action.at(t), notes.glow)
      hands.update(performer, t)
      post.render(scene, rig.camera, now / 1000)
    },
    dispose() {
      for (const part of [piano, lights, notes, hands, post]) part.dispose()
      renderer.dispose()
    },
  }
}

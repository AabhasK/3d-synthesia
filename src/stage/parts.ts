import type { Color, Object3D, PerspectiveCamera, WebGLRenderer, Scene } from 'three'
import type { Performer } from './motion'
import type { PlayedNote } from '@openpiano/score'
import type { Camera, Clothes, Lighting, Palette, PlayFrame } from '../contract'

/*
 * Units are millimetres. x runs from the bass to the treble, y is up, and z points at the player.
 * The origin is the middle of the upper front edge of the white keys. White tops are at y = 0 and
 * black tops at y = 12.55. The keys end at z = -150.85.
 */

/** Where falling notes meet the piano: the lip of the fallboard. */
export const STRIKE_Z = -161
export const STRIKE_Y = 14
/** The speed of the falling notes, in millimetres per second. */
export const FALL_SPEED = 105

/** Light that the sounding notes cast. Three linear RGB values for each of the 88 keys. */
export type KeyGlow = Float32Array

export interface Piano {
  readonly object: Object3D
  /** `travel` holds pairs of key travel and hammer travel, as `Action.at` returns them. */
  update(travel: Float32Array, glow: KeyGlow): void
  dispose(): void
}

export interface Lights {
  readonly object: Object3D
  /** Start a change to another preset. `seconds` of 0 changes at once. */
  set(preset: Lighting, seconds: number): void
  /** Advance a change in progress. `dt` is wall time in seconds. */
  update(dt: number): void
  dispose(): void
}

export interface CameraRig {
  readonly camera: PerspectiveCamera
  /** The angle between the plane of the falling notes and the floor, in radians. 0 lies flat, away from the player. */
  readonly noteTilt: number
  set(view: Camera, seconds: number): void
  size(width: number, height: number): void
  /** `focusX` is the mean x of the two hands. `t` is score time, for the slow cuts. */
  update(dt: number, t: number, focusX: number): void
  /** Make room for the panel of a player at the bottom. Without a frame, go back to normal. */
  frame(frame?: PlayFrame): void
}

export interface Notes {
  readonly object: Object3D
  /** The glow of the sounding notes, updated by `update`. */
  readonly glow: KeyGlow
  /** `rising` notes were played by hand: they start at the keys and move away from them. */
  setNotes(notes: readonly PlayedNote[], rising?: boolean): void
  setPalette(palette: Palette, seconds: number): void
  /** `playing` false freezes the emission of sparks, and sparks in the air still settle. */
  update(t: number, dt: number, playing: boolean, tilt: number, camera: PerspectiveCamera): void
  dispose(): void
}

export interface Hands {
  readonly object: Object3D
  setClothes(clothes: Clothes): void
  /** Copy the pose of the performer, after `performer.at(t)`. */
  update(performer: Performer, t: number): void
  dispose(): void
}

export interface Post {
  size(width: number, height: number, pixelRatio: number): void
  render(scene: Scene, camera: PerspectiveCamera, time: number): void
  dispose(): void
}

export type CreatePost = (renderer: WebGLRenderer) => Post
export type { Color }

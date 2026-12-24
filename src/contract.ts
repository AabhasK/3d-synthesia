import type { PlayedNote } from '@openpiano/score'
import type { Thoughts } from './stage/motion/mind'

/** The menu entries, in the order that the menus show them. The first field is stored; the second is shown. */
export const clothes = [
  ['sweater', 'Sweater'],
  ['long-sweater', 'Long sweater'],
  ['blue-shirt', 'Dark blue shirt'],
  ['white-shirt', 'White shirt'],
] as const
export const lightings = [
  ['concert', 'Concert'],
  ['studio', 'Studio'],
  ['morning', 'Morning'],
  ['golden', 'Golden hour'],
  ['candle', 'Candlelight'],
  ['spotlight', 'Spotlight'],
  ['midnight', 'Midnight'],
] as const
export const palettes = [
  ['dusk', 'Dusk'],
  ['moonlight', 'Moonlight'],
  ['pearl', 'Pearl'],
  ['aurora', 'Aurora'],
  ['ember', 'Ember'],
] as const
export const cameras = [
  ['overhead', 'Overhead'],
  ['close', 'Close'],
  ['pianist', 'Pianist'],
  ['side', 'Side'],
  ['keyside', 'Keyside'],
  ['cuts', 'Slow cuts'],
] as const

export type Clothes = (typeof clothes)[number][0]
export type Lighting = (typeof lightings)[number][0]
export type Palette = (typeof palettes)[number][0]
export type Camera = (typeof cameras)[number][0]

export interface Look {
  clothes: Clothes
  lighting: Lighting
  palette: Palette
  camera: Camera
}

export const defaultLook: Look = {
  clothes: 'white-shirt',
  lighting: 'midnight',
  palette: 'dusk',
  camera: 'overhead',
}

/** The 3D picture. The player owns the clock and calls `frame` once per animation frame. */
export interface Stage {
  /**
   * Replace the score. Notes must already have fingers. An empty list shows the piano at rest.
   * `thoughts` is the hand movement that the worker prepared for these notes.
   */
  setNotes(notes: PlayedNote[], thoughts?: Thoughts): void
  /** Change any part of the look. The stage animates the change itself. */
  setLook(look: Partial<Look>): void
  /** Set the drawing size in CSS pixels, and the pixel ratio. */
  size(width: number, height: number, pixelRatio: number): void
  /** Draw score time `t` in seconds. `playing` is false while paused or seeking, so sparks can settle. */
  frame(t: number, playing: boolean): void
  /** The parts of the stage for somebody who plays the keys. `setNotes` ends this mode. */
  readonly play: PlayStage
  dispose(): void
}

export interface PlayFrame {
  /** How far the picture moves up, as a share of its height. */
  lift: number
  /** Half the width of the keys in view, and their middle, in millimetres. Overhead only. */
  half?: number
  x?: number
}

export interface PlayStage {
  /** The notes so far. A note that still sounds has an endless release. */
  show(notes: readonly PlayedNote[]): void
  /**
   * Move the hands to these notes. Their times count from score time `base`, and `thoughts` is
   * the matching result of `glance`.
   */
  follow(notes: PlayedNote[], base: number, thoughts: Thoughts): void
  frame(frame: PlayFrame): void
  /** The key under a point in CSS pixels. `depth` is 0 at the back and 1 at the front. */
  keyAt(x: number, y: number): { pitch: number; depth: number } | undefined
}

export type CreateStage = (canvas: HTMLCanvasElement, look?: Partial<Look>) => Promise<Stage>

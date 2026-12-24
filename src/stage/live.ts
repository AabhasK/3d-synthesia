import { Plane, Ray, Vector2, Vector3, Raycaster, type PerspectiveCamera } from 'three'
import type { PlayedNote } from '@openpiano/score'
import keys from '../../engine/packages/motion/src/data/keys.json'
import { ease } from './motion'

/** The time that a struck key takes to its bed, and back up, in seconds. */
const DOWN = 0.035
const UP = 0.075

/** Key and hammer travel straight from the notes of a player, without a plan for the hands. */
export class LiveKeys {
  notes: readonly PlayedNote[] = []
  private readonly data = new Float32Array(88 * 2)
  at(t: number) {
    this.data.fill(0)
    for (const n of this.notes) {
      if (t < n.time || t > n.release + UP) continue
      const i = (n.pitch - 21) * 2
      const press = ease((t - n.time) / DOWN)
      const travel = t > n.release ? Math.min(press, 1 - ease((t - n.release) / UP)) : press
      const hammer = travel * (0.46 + 0.54 * Math.exp(-Math.max(0, t - n.time - DOWN) * 62))
      this.data[i] = Math.max(this.data[i], travel)
      this.data[i + 1] = Math.max(this.data[i + 1], hammer)
    }
    return this.data
  }
}

/** The tops of the black keys and of the white keys, with the ends of each, in millimetres. */
const BLACK = { top: new Plane(new Vector3(0, 1, 0), -12.5), front: -55.6 }
const WHITE = { top: new Plane(new Vector3(0, 1, 0), 0), front: 0 }
const BACK = -151
const caster = new Raycaster()
const hit = new Vector3()

function on(ray: Ray, dark: boolean) {
  const { top, front } = dark ? BLACK : WHITE
  if (!ray.intersectPlane(top, hit)) return
  // A tap just below the edge of the keys still means the key.
  if (hit.z < BACK || hit.z > front + (dark ? 0 : 6)) return
  const key = keys.find((k) => k.black === dark && hit.x >= k.limits[0] - 0.6 && hit.x <= k.limits[1] + 0.6)
  if (!key) return
  return { pitch: key.pitch, depth: Math.min(1, (hit.z - BACK) / (front - BACK)) }
}

/** The key at a point of the picture, in normalised device coordinates. */
export function pick(camera: PerspectiveCamera, x: number, y: number) {
  caster.setFromCamera(new Vector2(x, y), camera)
  return on(caster.ray, true) ?? on(caster.ray, false)
}

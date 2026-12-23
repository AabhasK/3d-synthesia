/* A development page that draws the stage at a chosen score time and look. It is not part of the build. */
import { parseMidi } from '@openpiano/score'
import { planPerformance } from '../../fingering/index'
import { printedFingers } from '../../fingering/printed'
import { createStage } from '../index'
import type { Look } from '../../contract'

const canvas = document.querySelector('canvas')!
const query = new URLSearchParams(location.search)
const stage = await createStage(canvas)

async function load(id: string) {
  const bytes = await (await fetch(`/music/classics/${id}.mid`)).arrayBuffer()
  const score = parseMidi(bytes, id)
  stage.setNotes(planPerformance(score.notes, score.pedals, printedFingers(id)).notes)
}
const size = () => stage.size(innerWidth, innerHeight, 1)
addEventListener('resize', size)
size()
await load(query.get('piece') ?? '141')

let raf = 0
const api = {
  load,
  /** Play from two seconds before `t` at wall speed, then hold, so that sparks and fades are in place. */
  async show(t: number, look: Partial<Look> = {}, lead = 2) {
    cancelAnimationFrame(raf)
    stage.setLook(look)
    const start = performance.now()
    await new Promise<void>((done) => {
      const step = () => {
        const at = Math.min(t, t - lead + (performance.now() - start) / 1000)
        stage.frame(at, true)
        if (at < t) raf = requestAnimationFrame(step)
        else done()
      }
      step()
    })
  },
  /** Draw `count` frames as fast as the display allows. Returns the mean and the worst frame time in ms. */
  async pace(from: number, count = 240) {
    const times: number[] = []
    let last = performance.now()
    for (let i = 0; i < count; i++) {
      stage.frame(from + i / 60, true)
      await new Promise(requestAnimationFrame)
      const now = performance.now()
      times.push(now - last)
      last = now
    }
    times.sort((a, b) => a - b)
    return { mean: times.reduce((a, b) => a + b) / count, p95: times[Math.floor(count * 0.95)] }
  },
}
Object.assign(window, { harness: api })
await api.show(Number(query.get('t') ?? 8))
document.title = 'ready'

import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import type { Sparrow } from '../src/sparrow/Sparrow.ts'
import { bird, run } from './bird.ts'

describe('reproducibility', () => {
  /** Advances the same length of time at a given frame rate and records the order of actions and the final position */
  const trace = (fps: number, seconds: number, drive?: (s: Sparrow, t: number) => void) => {
    const s = bird(42, !drive),
      log: string[] = []
    s.on((e) => {
      if (e.type === 'action') log.push(`${e.time.toFixed(3)} ${e.name}`)
    })
    for (let i = 0; i < Math.round(seconds * fps); i++) {
      // Change the input only every 1/30 s so that it arrives at the same times at every frame rate
      if (drive && i % (fps / 30) === 0) drive(s, i / fps)
      s.update(1 / fps)
    }
    return { log, pos: s.loco.pos.clone() }
  }
  it('autonomous actions come in the same order and end at the same position at 30, 60 and 120 fps', () => {
    const [a, b, c] = [30, 60, 120].map((f) => trace(f, 20))
    expect(a.log.length).toBeGreaterThan(3)
    expect(b.log).toEqual(a.log)
    expect(c.log).toEqual(a.log)
    expect(b.pos.distanceTo(a.pos)).toBeLessThan(1e-9)
    expect(c.pos.distanceTo(a.pos)).toBeLessThan(1e-9)
  })
  it('the same input ends at the same position at 30, 60 and 120 fps', () => {
    const drive = (s: Sparrow, t: number) => {
      s.move(new Vector3(t < 1 ? 0 : 1, 0, t < 1 ? 1 : 0), 0.35)
      if (Math.abs(t - 2) < 1e-6) s.flyTo(s.world.perches[0])
      if (t > 1.9) s.move(new Vector3(), 0)
    }
    const [a, b, c] = [30, 60, 120].map((f) => trace(f, 5, drive))
    expect(b.pos.distanceTo(a.pos)).toBeLessThan(1e-9)
    expect(c.pos.distanceTo(a.pos)).toBeLessThan(1e-9)
  })
  it('nothing advances while time is stopped', () => {
    const s = bird(12, true)
    run(s, 2)
    const p = [...s.anim.pose]
    for (let i = 0; i < 50; i++) s.update(0)
    expect([...s.anim.pose]).toEqual(p)
  })
  it('restarting with the same random seed repeats the same actions', () => {
    const s = bird(1, true),
      once = () => {
        const log: string[] = [],
          off = s.on((e) => e.type === 'action' && log.push(`${e.time.toFixed(3)} ${e.name}`))
        s.world.seeds.forEach((x) => (x.state = 'ground'))
        s.reset({ seed: 77 })
        run(s, 12)
        off()
        return log
      }
    expect(once()).toEqual(once())
  })
})

import { expect, it } from 'vitest'
import { ACTION_NAMES, type ActionName } from '../src/sparrow/SparrowActions.ts'
import { STEP } from '../src/sparrow/SparrowConfig.ts'
import { C, CHANNELS } from '../src/sparrow/SparrowPose.ts'
import { bird } from './bird.ts'

/** Checks every action, split across three files so they run in parallel */
export function checkActions(part: number, parts: number): void {
  const long = new Set<ActionName>(['Sleep', 'Doze']),
    // Building the model is slow, so one bird is reused and reset to its initial state for each action
    s = bird(10),
    fresh = () => {
      s.world.seeds.length = 3
      for (const [i, z] of [0.148, 0.24, -0.2].entries()) {
        s.world.seeds[i].state = 'ground'
        s.world.seeds[i].position.set(i * 0.03, 0.0008, z)
      }
      s.reset()
    }
  ACTION_NAMES.filter((_, i) => i % parts === part).forEach((name) =>
    it(`${name} finishes, keeps its values finite, and never makes the pose jump`, () => {
      fresh()
      expect(s.play(name)).toBe(true)
      let started = false,
        done = false
      const last = new Float64Array(CHANNELS.length)
      last.set(s.anim.pose)
      const smooth = [C.pitch, C.neckY, C.neckZ, C.headPitch, C.foldL, C.fluffBreast, C.tailSpread]
      for (let i = 0; i < 120 * 22 && !done; i++) {
        s.update(STEP)
        started ||= s.current === name
        if (long.has(name) && i === 120 * 5) s.wakeUp()
        const p = s.anim.pose
        for (let k = 0; k < p.length; k++) if (!Number.isFinite(p[k])) throw new Error(`${CHANNELS[k]} is not a finite number`)
        for (const k of smooth) expect(Math.abs(p[k] - last[k]), CHANNELS[k]).toBeLessThan(k === C.neckY || k === C.neckZ ? 4.5 : 0.36)
        last.set(p)
        if (started && !s.busy) done = true
      }
      expect(started).toBe(true)
      expect(done).toBe(true)
      expect(s.loco.mode).toBe('stand')
    }),
  )
}

import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { Sparrow } from '../src/sparrow/Sparrow.ts'
import { SparrowController } from '../src/viewer/SparrowController.ts'
import { bird, run, world } from './bird.ts'

vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} })

/** A controller with a camera at the given horizontal angle, and no real window */
const control = (s: Sparrow, azimuth = 0) =>
  new SparrowController(
    s,
    { azimuth: () => azimuth, selection: { perch: null, seed: null, point: null }, nextView() {}, notice() {} },
    new EventTarget() as unknown as Window,
  )
const hold = (s: Sparrow, c: SparrowController, seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) {
    c.update(1 / 60)
    run(s, 1 / 60)
  }
}

describe('on-screen pad', () => {
  it('moves in the tilted direction, seen from the camera', () => {
    for (const [x, y, azimuth, want] of [
      [0, -1, Math.PI, new Vector3(0, 0, 1)],
      [1, 0, Math.PI, new Vector3(-1, 0, 0)],
      [0, 1, 0, new Vector3(0, 0, 1)],
    ] as const) {
      const s = bird(4),
        c = control(s, azimuth)
      c.stick.set(x, y)
      hold(s, c, 2)
      expect(s.loco.pos.clone().setY(0).normalize().dot(want)).toBeGreaterThan(0.95)
    }
  })
  it('goes further the more it is tilted', () => {
    const far = [0.3, 1, 1.5].map((tilt) => {
      const s = bird(4),
        c = control(s, Math.PI)
      c.stick.set(0, -tilt)
      hold(s, c, 3)
      return s.loco.pos.z
    })
    expect(far[0]).toBeGreaterThan(0.05)
    expect(far[1]).toBeGreaterThan(far[0] * 2)
    expect(far[2]).toBeGreaterThan(far[1] * 1.5)
  })
  it('ignores a finger that only rests on it', () => {
    const s = bird(4),
      c = control(s)
    c.stick.set(0.1, 0.08)
    hold(s, c, 1)
    expect(s.loco.pos.length()).toBeLessThan(0.06)
    expect(s.busy).toBe(false)
  })
  it('works together with the jump button: a tap hops, a hold takes off', () => {
    for (const [seconds, event] of [[0.1, 'hop'], [0.5, 'takeoff']] as const) {
      const s = bird(4),
        c = control(s),
        seen: string[] = []
      s.on((e) => (e.type === 'hop' || e.type === 'takeoff') && seen.push(e.type))
      c.press('jump')
      hold(s, c, seconds)
      c.release('jump')
      hold(s, c, 0.6)
      expect(seen).toEqual([event])
    }
  }) // prettier-ignore
  it('comes down when asked to land, even with the thumb still on the pad', () => {
    const open = world()
    open.perches = []
    const s = bird(4, false, open),
      c = control(s)
    s.takeOff(new Vector3(0, 0, -1))
    hold(s, c, 1)
    c.stick.set(0, -1)
    hold(s, c, 0.5)
    c.press('land')
    c.release('land')
    // a thumb is never quite still
    c.stick.set(0.05, -0.95)
    hold(s, c, 2.5)
    expect(s.loco.mode).not.toBe('flight')
    // pushing the other way steers again
    c.stick.set(0, 1)
    const from = s.loco.pos.clone()
    hold(s, c, 1.5)
    expect(s.loco.pos.distanceTo(from)).toBeGreaterThan(0.15)
  })
  it('lets go of everything when input is dropped', () => {
    const s = bird(4),
      c = control(s),
      cleared = vi.fn()
    c.onClear = cleared
    c.stick.set(0, -1)
    c.press('jump')
    c.clear()
    hold(s, c, 1)
    expect(cleared).toHaveBeenCalledOnce()
    expect(c.stick.length()).toBe(0)
    expect(s.busy).toBe(false)
  })
})

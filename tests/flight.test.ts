import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { GRAVITY, STEP } from '../src/sparrow/SparrowConfig.ts'
import { C } from '../src/sparrow/SparrowPose.ts'
import type { SparrowEvent } from '../src/sparrow/SparrowWorld.ts'
import { bird as make, run, world } from './bird.ts'

/** Only position and state are checked, so the bones are not solved */
const bird = (...a: Parameters<typeof make>) => Object.assign(make(...a), { visible: false })

describe('flight', () => {
  it('flies to a perch, slows down before touching it, and never teleports', () => {
    const s = bird(3),
      events: SparrowEvent[] = []
    s.on((e) => events.push(e))
    s.flyTo(s.world.perches[0])
    const last = s.loco.pos.clone()
    let jump = 0,
      top = 0,
      acc = 0,
      spread = 0
    run(s, 2.2, () => {
      jump = Math.max(jump, s.loco.pos.distanceTo(last) - (s.loco.vel.length() + 0.4) * STEP)
      last.copy(s.loco.pos)
      top = Math.max(top, s.loco.vel.length())
      if (s.loco.mode === 'flight') acc = Math.max(acc, s.flight.force.length() / (0.024 * GRAVITY))
      if (s.flight.remaining < 0.05) spread = Math.max(spread, s.anim.pose[C.tailSpread])
    })
    const land = events.find((e) => e.type === 'land') as { speed: number } | undefined
    expect(s.loco.perch?.id).toBe('a')
    expect(land).toBeDefined()
    expect(land!.speed).toBeLessThan(0.65)
    expect(top).toBeGreaterThan(1)
    expect(jump).toBeLessThan(1e-4)
    expect(acc).toBeLessThan(5)
    // Before contact, the tail is spread
    expect(spread).toBeGreaterThan(0.6)
    // After the bird stops, its feet are on the perch
    for (const f of [s.loco.feet.L, s.loco.feet.R]) expect(Math.hypot(f.position.y - 0.26, f.position.z - 0.6)).toBeCloseTo(0.0079, 4)
  })
  it('keeps its velocity continuous through liftoff', () => {
    const s = bird(4)
    s.flyTo(s.world.perches[0])
    let last = 0,
      step = 0
    run(s, 0.6, () => {
      const v = s.loco.vel.length()
      if (s.loco.mode === 'flight') step = Math.max(step, Math.abs(v - last))
      last = v
    })
    expect(step).toBeLessThan(0.45)
  })
  it('in bounding flight, height follows gravity while the wings are closed', () => {
    const s = bird(5)
    s.play('BoundFlight')
    const closed: number[] = []
    let bouts = 0,
      was = ''
    run(s, 5, () => {
      if (s.flight.phase === 'bound') {
        closed.push(s.loco.acc.y)
        if (was !== 'bound') bouts++
      }
      was = s.flight.phase
    })
    expect(bouts).toBeGreaterThanOrEqual(3)
    for (const a of closed) {
      expect(a).toBeLessThan(-7)
      expect(a).toBeGreaterThan(-11)
    }
  })
  it('keeps its speed when the input stops, then comes down on its own', () => {
    const s = bird(6)
    s.takeOff(new Vector3(0, 0, 1))
    run(s, 0.9)
    s.move(new Vector3(0, 0, 1), 0.35)
    run(s, 0.6)
    const v = s.loco.vel.length()
    s.move(new Vector3(0, 0, 0))
    run(s, 0.05)
    expect(s.loco.vel.length()).toBeGreaterThan(v * 0.9)
    run(s, 9)
    expect(s.loco.mode).toBe('stand')
  })
  it('picks another support if the perch disappears during the approach', () => {
    const w = world(),
      s = bird(7, false, w)
    s.flyTo(w.perches[0])
    run(s, 0.45)
    expect(s.loco.mode).toBe('flight')
    w.perches.splice(0, 1)
    run(s, 8)
    expect(s.loco.mode).toBe('stand')
    expect(s.loco.perch?.id).not.toBe('a')
  })
})

import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { bird, run } from './bird.ts'

describe('autonomous behavior', () => {
  it('stops foraging at a noise, and flies away if it is close', () => {
    const s = bird(13, true)
    s.play('Forage')
    run(s, 1)
    expect(s.current).toBe('Forage')
    s.startled(s.loco.pos.clone().add(new Vector3(0.3, 0, 0.1)), 1)
    run(s, 0.1)
    expect(s.current).not.toBe('Forage')
    run(s, 0.8)
    expect(['flight', 'push', 'stand']).toContain(s.loco.mode)
    expect(s.flight.active || s.loco.perch !== null).toBe(true)
  })
})

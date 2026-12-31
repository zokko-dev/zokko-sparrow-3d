import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { GRAVITY, STEP } from '../src/sparrow/SparrowConfig.ts'
import { ballistic } from '../src/sparrow/SparrowLocomotion.ts'
import { bird, run } from './bird.ts'

describe('hopping', () => {
  it('a hop that lifts the center of mass 20 mm over 60 mm lasts 0.128 s in the air, at 0.63 m/s upward and 0.47 m/s horizontally', () => {
    const v = new Vector3(),
      t = ballistic(new Vector3(0, 0.045, 0), new Vector3(0, 0.045, 0.06), 0.02, v)
    expect(t).toBeCloseTo(0.128, 3)
    expect(v.y).toBeCloseTo(0.626, 2)
    expect(v.z).toBeCloseTo(0.47, 2)
    expect(t / STEP).toBeCloseTo(15.3, 1)
  })
  it('the center of mass follows a parabola in the air, and landed feet do not slide', () => {
    const s = bird(),
      air: { t: number; p: Vector3 }[] = []
    s.play('Hop')
    let planted: Vector3 | null = null,
      slide = 0
    run(s, 1.2, () => {
      if (s.loco.mode === 'air') air.push({ t: s.loco.time, p: s.loco.pos.clone() })
      if (s.loco.mode === 'stand' && air.length) {
        const f = s.loco.feet.L.position
        planted ??= f.clone()
        slide = Math.max(slide, f.distanceTo(planted))
      }
    })
    expect(air.length).toBeGreaterThan(8)
    // The second difference equals gravitational acceleration everywhere
    for (let i = 2; i < air.length; i++) {
      const d2 = (k: 'x' | 'y' | 'z') => (air[i].p[k] - 2 * air[i - 1].p[k] + air[i - 2].p[k]) / STEP ** 2
      expect(d2('y')).toBeCloseTo(-GRAVITY, 1)
      expect(Math.hypot(d2('x'), d2('z'))).toBeLessThan(0.05)
    }
    expect(slide).toBeLessThan(1e-6)
  })
  it('the body does not rise before the feet push off the ground', () => {
    const s = bird(),
      y0 = s.loco.pos.y
    s.play('Hop')
    let sunk = 0
    run(s, 0.4, () => {
      if (s.loco.mode === 'stand' && s.loco.time > 0) sunk = Math.min(sunk, s.loco.pos.y - y0)
      if (s.loco.mode === 'push') for (const f of [s.loco.feet.L, s.loco.feet.R]) expect(f.position.y).toBeLessThan(0.003)
    })
    expect(sunk).toBeLessThan(-0.003)
  })
})

describe('foraging', () => {
  it('a seed moves only when the bill touches it', () => {
    const s = bird(8),
      seed = s.world.seeds[0],
      at = seed.position.clone()
    let picked = -1
    s.on((e) => {
      if (e.type === 'pick') picked = s.posture.head.billTip.distanceTo(at)
    })
    s.peck(seed)
    run(s, 4, () => {
      if (seed.state === 'ground') expect(seed.position.distanceTo(at)).toBe(0)
    })
    expect(picked).toBeGreaterThanOrEqual(0)
    expect(picked).toBeLessThan(0.0015)
    expect(seed.state).toBe('eaten')
  })
  it('the body tips over and carries the head down, so the neck neither hangs below the chest nor stretches', () => {
    // A seed to hop to, one just in front but off to the side, and no seed at all
    for (const at of [[0, 0.148], [0.0146, 0.0478], null]) {
      const s = bird(8),
        { rig } = s.model,
        neck = new Vector3(),
        tip = new Vector3()
      s.world.seeds.splice(at ? 1 : 0)
      if (at) s.world.seeds[0].position.set(at[0], 0.0008, at[1])
      let lowest = 90,
        longest = 0,
        fastest = 0,
        down = 0
      s.play('Peck')
      run(s, 3, () => {
        const last = tip.clone()
        tip.copy(s.posture.head.billTip)
        if (s.anim.get('reach') < 0.01 || s.loco.mode !== 'stand') return
        // The neck as seen from the chest. 69° above the front in the bind pose
        neck.subVectors(rig.pos[rig.id('head')], rig.pos[rig.id('cervical0')]).applyQuaternion(rig.quat[rig.id('thorax')].clone().invert())
        lowest = Math.min(lowest, (Math.atan2(neck.y, Math.hypot(neck.x, neck.z)) * 180) / Math.PI)
        longest = Math.max(longest, neck.length() * 1000)
        fastest = Math.max(fastest, tip.distanceTo(last) / STEP)
        down = Math.min(down, s.anim.get('pitch'))
      })
      expect(lowest, 'neck angle (degrees)').toBeGreaterThan(5)
      expect(longest, 'neck length (mm)').toBeLessThan(26)
      expect(fastest, 'speed of the bill tip (m/s)').toBeLessThan(1.2)
      expect(down, 'body pitch (rad)').toBeLessThan(-0.7)
    }
  })
  it('an interrupted peck does not leave a seed in midair', () => {
    const s = bird(9)
    s.peck(s.world.seeds[0])
    run(s, 4, () => {
      if (s.held) s.play('Alert')
    })
    expect(s.held).toBeNull()
    for (const p of s.world.seeds) if (p.state === 'ground') expect(p.position.y).toBeLessThan(0.002)
  })
  it('with a different build, the feet still meet the ground and the bill still meets the seed', () => {
    for (const build of [0.92, 1.08]) {
      const s = bird(8)
      s.model.plumage.build = build
      s.reset()
      for (const claw of s.posture.feet.claws.L) expect(Math.abs(claw.y)).toBeLessThan(0.0012)
      const seed = s.world.seeds[0],
        at = seed.position.clone()
      let off = -1
      s.on((e) => {
        if (e.type === 'pick') off = s.posture.head.billTip.distanceTo(at)
      })
      s.peck(seed)
      run(s, 4)
      expect(off).toBeGreaterThanOrEqual(0)
      expect(off).toBeLessThan(0.0015)
    }
  })
})

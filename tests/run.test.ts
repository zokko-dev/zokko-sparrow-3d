import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { BONE, GRAVITY, STEP } from '../src/sparrow/SparrowConfig.ts'
import { Stance } from '../src/sparrow/SparrowLocomotion.ts'
import { C, footPos } from '../src/sparrow/SparrowPose.ts'
import { Sparrow } from '../src/sparrow/Sparrow.ts'
import { Stage } from '../src/viewer/Stage.ts'
import { bird, run, world } from './bird.ts'

const AHEAD = new Vector3(0, 0, 1),
  NONE = new Vector3()
/** Collects the liftoff and landing times while the input is held */
const hold = (s: Sparrow, speed: number, seconds: number, each?: () => void) => {
  const hops: number[] = [],
    lands: number[] = [],
    off = s.on((e) => {
      if (e.type === 'hop') hops.push(e.time)
      if (e.type === 'touchdown') lands.push(e.time)
    })
  s.move(AHEAD, speed)
  run(s, seconds, each)
  off()
  return { hops, lands }
}
/** Splits the hops into bursts by how long the feet stay on the ground */
const bursts = (hops: number[], lands: number[]) => {
  const list = [1],
    rests: number[] = []
  for (let i = 1; i < hops.length; i++) {
    const contact = hops[i] - lands[i - 1]
    if (contact < 0.12) list[list.length - 1]++
    else {
      list.push(1)
      rests.push(contact)
    }
  }
  return { list, rests }
}

describe('moving in repeated hops', () => {
  it('makes about three hops in a row, then pauses briefly to look around', () => {
    const s = bird(5)
    let side = 0,
      swings = 0
    const { hops, lands } = hold(s, 0.8, 20, () => {
      const y = s.anim.pose[C.headYaw]
      if (s.loco.mode === 'stand' && Math.abs(y) > 0.35 && Math.sign(y) !== side) {
        side = Math.sign(y)
        swings++
      }
      if (s.loco.mode !== 'stand') side = 0
    })
    const { list, rests } = bursts(hops, lands),
      full = list.slice(0, -1)
    expect(full.length).toBeGreaterThan(12)
    for (const n of full) {
      expect(n).toBeGreaterThanOrEqual(2)
      expect(n).toBeLessThanOrEqual(4)
    }
    expect(full.filter((n) => n === 3).length / full.length).toBeGreaterThan(0.5)
    for (const r of rests) {
      expect(r).toBeGreaterThan(0.2)
      expect(r).toBeLessThan(0.7)
    }
    // The bird looks around at least once per pause, and often to both sides
    expect(swings).toBeGreaterThan(rests.length * 1.3)
  })
  it('keeps its forward speed through the landings within a burst', () => {
    const s = bird(2)
    let slowest = Infinity,
      n = 0
    s.on((e) => e.type === 'hop' && n++)
    s.move(AHEAD, 0.8)
    run(s, 0.45, () => {
      if (n === 1 && s.loco.mode === 'push') slowest = Math.min(slowest, Math.hypot(s.loco.vel.x, s.loco.vel.z))
    })
    expect(slowest).toBeGreaterThan(0.5)
  })
  it('runs without pausing, at about 6 hops per second, when told to hurry', () => {
    const s = bird(3),
      z0 = s.loco.pos.z,
      { hops, lands } = hold(s, 1.05, 4)
    expect((s.loco.pos.z - z0) / 4).toBeGreaterThan(0.9)
    expect(hops.length / 4).toBeGreaterThan(5.5)
    expect(hops.length / 4).toBeLessThan(7)
    expect(bursts(hops, lands).list.length).toBe(1)
  })
  it('hops only once on a short press', () => {
    const s = bird(4)
    let hops = 0
    s.on((e) => e.type === 'hop' && hops++)
    s.move(AHEAD, 0.8)
    // Just 1 frame, then 3 frames, then 6 frames (at 60 fps)
    for (const [i, frames] of [2, 6, 12].entries()) {
      s.move(AHEAD, 0.8)
      run(s, frames * STEP)
      s.move(NONE)
      run(s, 1)
      expect(hops).toBe(i + 1)
      expect(s.loco.mode).toBe('stand')
    }
  })
  it('still looks both ways at each pause after a noise', () => {
    const s = bird(5)
    s.startled(new Vector3(1.2, 0, 0.4), 0.5)
    run(s, 2)
    let both = 0,
      low = 0,
      high = 0
    hold(s, 0.8, 16, () => {
      const y = s.anim.pose[C.headYaw]
      if (s.loco.mode === 'stand') {
        low = Math.min(low, y)
        high = Math.max(high, y)
      } else {
        if (low < -0.35 && high > 0.35) both++
        low = high = 0
      }
    })
    expect(both).toBeGreaterThan(5)
  })
  it('does not rest in the middle of a turn', () => {
    for (let seed = 1; seed < 13; seed++) {
      const s = bird(seed)
      hold(s, 0.8, 0.3 + seed * 0.05)
      s.move(new Vector3(0, 0, -1), 0.8)
      // Apart from standing before the first push-off, the bird does not stop until the turn is complete
      let still = 0
      run(s, 1.4, () => {
        const left = Math.abs(Math.PI - Math.abs(s.loco.yaw % (2 * Math.PI)))
        if (s.loco.mode === 'stand' && left > 0.3 && Math.abs(s.loco.yaw) > 0.5) still += STEP
      })
      expect(still, `random seed ${seed}`).toBeLessThan(0.1)
    }
  })
  it('limits a command that is too fast to a speed the legs can run at', () => {
    const s = bird(3),
      z0 = s.loco.pos.z
    hold(s, 3, 3, () => expect(s.loco.vel.z).toBeGreaterThan(-0.05))
    expect((s.loco.pos.z - z0) / 3).toBeLessThan(1.2)
  })
  it('looks around after about three hops on a perch too', () => {
    const w = world(),
      s = bird(4, false, w)
    s.reset({ perch: w.perches[0] })
    const { hops, lands } = hold(s, 0.8, 8),
      rests = hops.slice(1).filter((t, i) => t - lands[i] > 0.4)
    expect(rests.length).toBeGreaterThan(3)
  })
  it('stops at the next landing after release and does not slide past it', () => {
    for (const speed of [0.8, 1.05]) {
      const s = bird(6)
      hold(s, speed, 0.4)
      s.move(NONE)
      const at = s.loco.pos.clone()
      run(s, 0.6)
      expect(s.loco.pos.distanceTo(at)).toBeLessThan(0.26)
      const rest = s.loco.pos.clone()
      run(s, 1)
      expect(s.loco.pos.distanceTo(rest)).toBeLessThan(0.002)
      expect(s.busy).toBe(false)
    }
  })
  it('while running, the legs never fully straighten, and the feet never enter the floor or pull on it', () => {
    const s = bird(7),
      { rig } = s.model,
      p = new Vector3(),
      longest = (BONE.femur + BONE.tibia + BONE.tarsus) / 1000
    let turn = 0
    for (let i = 0; i < 6 / STEP; i++) {
      // Change direction many times along the way
      if (i % 90 === 0) turn += 1.1 * (i % 180 ? 1 : -2)
      s.move(p.set(Math.sin(turn), 0, Math.cos(turn)).clone(), i < 360 ? 0.8 : 1.05)
      s.update(STEP)
      for (const k of ['L', 'R'] as const) {
        expect(rig.pos[rig.id(`femur${k}`)].distanceTo(footPos(s.displayed, k, p))).toBeLessThan(longest)
        for (const claw of s.posture.feet.claws[k]) expect(claw.y).toBeGreaterThan(-0.0032)
      }
      expect(s.loco.pos.y).toBeGreaterThan(0.024)
      if (s.loco.mode === 'push') expect(s.loco.reaction.y).toBeGreaterThan(-1e-6)
    }
  })
  it('the ground contact curve matches position and velocity at both ends, and the reaction force starts and ends at 0', () => {
    const c = new Stance(),
      [x, v, a] = [new Vector3(), new Vector3(), new Vector3()]
    c.p0.set(0.01, 0.04, 0)
    c.v0.set(0.1, -0.5, 0.7)
    c.p1.set(0.012, 0.043, 0.05)
    c.v1.set(0, 0.42, 0.8)
    c.T = 0.07
    c.at(0, x, v, a)
    expect(x.distanceTo(c.p0)).toBeLessThan(1e-12)
    expect(v.distanceTo(c.v0)).toBeLessThan(1e-12)
    expect(a.y).toBeCloseTo(-GRAVITY, 9)
    c.at(c.T, x, v, a)
    expect(x.distanceTo(c.p1)).toBeLessThan(1e-12)
    expect(v.distanceTo(c.v1)).toBeLessThan(1e-12)
    expect(a.y).toBeCloseTo(-GRAVITY, 9)
  })
  it('speeds up in flight only when told to hurry', () => {
    for (const [speed, boost] of [[0.8, false], [1.05, true]] as const) {
      const s = bird(6)
      s.takeOff(AHEAD)
      run(s, 0.6)
      s.move(AHEAD, speed)
      run(s, 0.1)
      expect(s.flight.intent.boost).toBe(boost)
    }
  }) // prettier-ignore
})

describe('running into raised ground', () => {
  /** A world that is h higher only where z is between 0.4 and 0.9 m */
  const block = (h: number) => {
    const w = world()
    w.perches = []
    w.height = (_x, z) => (z > 0.4 && z < 0.9 ? h : 0)
    return w
  }
  for (const [h, speed] of [
    [0.022, 0.8],
    [0.022, 1.05],
    [0.1, 0.8],
    [0.1, 1.05],
  ] as const)
    // prettier-ignore
    it(`gets over a ${h * 1000} mm high platform at a commanded ${speed} m/s and keeps going`, () => {
      const w = block(h),
        s = bird(8, false, w)
      let top = false
      s.move(AHEAD, speed)
      run(s, 6, () => {
        const { pos, feet, mode } = s.loco
        if (mode === 'flight') return
        if (mode === 'stand' && pos.z > 0.42 && pos.z < 0.88) top = true
        if (mode === 'push' && pos.z > 0.42 && pos.z < 0.88) top = true
        for (const k of ['L', 'R'] as const)
          expect(feet[k].position.y - w.height(feet[k].position.x, feet[k].position.z)).toBeGreaterThan(-0.001)
        const b = s.posture.head.billTip
        expect(b.y - w.height(b.x, b.z)).toBeGreaterThan(0)
        expect(pos.y - w.height(pos.x, pos.z)).toBeGreaterThan(0.015)
      })
      expect(top).toBe(true)
      expect(s.loco.pos.z).toBeGreaterThan(1)
    })
  it('the feet stay attached to the legs when going down a step too', () => {
    const w = block(0.022),
      s = bird(8, false, w),
      { rig } = s.model,
      p = new Vector3(),
      heel = new Vector3()
    for (const speed of [0.8, 1.05]) {
      s.reset({ position: new Vector3(0, 0, 0.6) })
      s.move(AHEAD, speed)
      run(s, 1.5, () => {
        for (const k of ['L', 'R'] as const) {
          heel.copy(rig.pos[rig.id(`tarsus${k}`)])
          expect(heel.distanceTo(footPos(s.displayed, k, p))).toBeLessThan((BONE.tarsus + 1) / 1000)
        }
      })
    }
  })
  it('does not get stuck or hang in midair at the edge of the stage or beside a platform', () => {
    // Starting points where the bird was once found to freeze: x, z, body heading, travel direction, speed, random seed
    const cases = [
      [-0.098, 0.438, 4.1, 4.1, 1.05, 15],
      [-0.204, 0.537, 3.749, 3.749, 1.05, 23],
      [0.629, -0.0657, -2.0462, -3.517, 0.8, 807635],
      [0.5222121, -0.1299006, 3.12527, 3.12527, 0.8, 860887],
      [-0.3914636, 0.5471994, 2.92321, 2.92321, 0.8, 170227],
      [0.6621212, -0.2934386, -2.71702, 0.92548, 0.8, 868153],
    ]
    for (const [x, z, yaw, go, speed, seed] of cases) {
      const s = new Sparrow({ world: new Stage(), quality: 'low', seed, position: new Vector3(x, 0, z), yaw })
      s.reset({ position: new Vector3(x, 0, z), yaw, seed })
      s.move(new Vector3(Math.sin(go), 0, Math.cos(go)), speed)
      run(s, 3)
      const at = s.loco.pos.clone()
      run(s, 2)
      expect(s.loco.pos.distanceTo(at), `start ${x}, ${z}`).toBeGreaterThan(0.1)
    }
  })
  it('flying partway through a move does not clear the fluff setting', () => {
    const s = bird(8, false, block(0.1))
    s.setFluff(0.9)
    s.move(AHEAD, 0.8)
    run(s, 5)
    expect(s.loco.pos.z).toBeGreaterThan(1)
    expect(s.anim.fluff).toBe(0.9)
  })
  it('stops in front of a wall it cannot get over, without going into it', () => {
    const w = block(0.6),
      s = bird(9, false, w)
    s.move(AHEAD, 1.05)
    run(s, 4, () => expect(s.posture.head.billTip.z).toBeLessThan(0.4))
    expect(s.loco.pos.y).toBeLessThan(0.1)
  })
})

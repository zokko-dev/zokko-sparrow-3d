import { Quaternion, Vector3 } from 'three'
import { MM } from './SparrowConfig.ts'
import { clamp, frame, lerp, step, wrapAngle } from './math.ts'
import { perchLanding, chooseLanding, groundLanding } from './SparrowPerch.ts'
import { C } from './SparrowPose.ts'
import { body, onFoldedWing, raw } from './SparrowShape.ts'
import type { Side } from './SparrowSkeleton.ts'
import type { Sparrow } from './Sparrow.ts'
import type { Perch, Seed } from './SparrowWorld.ts'

/** An action. update is called every step and returns true when done. end is called when the action finishes or is cut short */
export interface Act {
  update(t: number, dt: number): boolean
  end?(): void
}
type Make = (s: Sparrow) => Act
export interface ActionSpec {
  label: string
  /** Where the action can start. With 'any', a flying bird lands first */
  where: 'ground' | 'perch' | 'any' | 'air'
  make: Make
}

type Keys = readonly (readonly [number, number])[]
/** Smoothly interpolates a list of time and value pairs */
const env = (t: number, k: Keys): number => {
  if (t <= k[0][0]) return k[0][1]
  for (let i = 1; i < k.length; i++) if (t < k[i][0]) return lerp(k[i - 1][1], k[i][1], step(k[i - 1][0], k[i][0], t))
  return k[k.length - 1][1]
}
/** A curve that rises, holds, and falls back */
const hill = (t: number, up: number, hold: number, down: number) => step(0, up, t) * (1 - step(up + hold, up + hold + down, t))
export const wait = (seconds: number, each?: (t: number, dt: number) => void): Act => ({
  update: (t, dt) => {
    each?.(t, dt)
    return t >= seconds
  },
})
/** Runs actions one after another */
export const chain = (...list: (() => Act)[]): Act => {
  let i = 0,
    cur = list[0](),
    from = 0
  return {
    update(t, dt) {
      if (!cur.update(t - from, dt)) return false
      cur.end?.()
      if (++i >= list.length) return true
      from = t
      cur = list[i]()
      return false
    },
    end: () => cur.end?.(),
  }
}
/**
 * Distance from the midpoint of the feet to the seed when pecking (reference bird, m).
 * Any closer, and the seed is under the breast, where the neck can only reach it by hanging straight down
 */
export const REACH = 0.047
const _p = new Vector3(),
  _q = new Vector3(),
  _f = new Quaternion()

/** A point offset horizontally ahead of the body */
const ahead = (s: Sparrow, forward: number, side: number, out: Vector3) => {
  const y = s.loco.yaw
  s.loco.middle(out)
  out.x += Math.sin(y) * forward + Math.cos(y) * side
  out.z += Math.cos(y) * forward - Math.sin(y) * side
  return out
}
/** Brings the bill tip to a point */
const aim = (s: Sparrow, p: Vector3, amount: number) => {
  const a = s.anim
  a.put('billX', p.x)
  a.put('billY', p.y)
  a.put('billZ', p.z)
  a.put('reach', amount)
}

/** A single hop. forward is the distance covered (m) and turn is the change of heading (rad) */
export function hopBy(s: Sparrow, forward: number, turn = 0, o: { rise?: number; crouch?: number; heading?: number } = {}): Act {
  const { loco } = s,
    yaw = loco.yaw + turn,
    dir = o.heading ?? yaw,
    crouch = o.crouch ?? 0.085,
    perch = loco.perch
  let started = false
  s.anim.gaze.timer = Math.max(s.anim.gaze.timer, 0.3)
  return {
    update(t) {
      if (!started) {
        // The head turns toward the destination first, and the knees and ankles bend
        const k = step(0, crouch, t)
        s.anim.set('headYaw', clamp(wrapAngle(dir - loco.yaw), -1.2, 1.2))
        loco.stance.height -= 0.0085 * k
        loco.stance.lead += 0.003 * k * Math.sign(forward || 1)
        s.anim.add('pitch', -0.1 * k)
        if (t < crouch) return false
        started = true
        const m = loco.middle(_p).clone(),
          to = m.clone()
        to.x += Math.sin(dir) * forward
        to.z += Math.cos(dir) * forward
        let along = 0.5
        if (perch) {
          const l = perchLanding(perch, to, m)
          along = l.along
          to.copy(l.point)
          // On a perch, pick one of the two headings perpendicular to it
          const flip = Math.abs(wrapAngle(l.yaw - yaw)) > Math.PI / 2 ? Math.PI : 0
          loco.leap({ to, yaw: l.yaw + flip, perch, along, rise: o.rise ?? 0.011, crouch })
        } else loco.leap({ to, yaw, perch: null, along, rise: o.rise ?? clamp(0.008 + forward * 0.16, 0.009, 0.024), crouch })
        return false
      }
      return loco.mode === 'stand'
    },
  }
}
/** Hops toward a point. Done once the point is just in front of the feet */
export function hopNear(s: Sparrow, p: () => Vector3 | null, reach: number): Act {
  let cur: Act | null = null,
    from = 0,
    count = 0
  return {
    update(t, dt) {
      if (cur) {
        if (!cur.update(t - from, dt)) return false
        cur = null
        from = t
      }
      const to = p()
      if (!to || count > 14 || s.loco.perch) return true
      s.loco.middle(_p)
      const dx = to.x - _p.x,
        dz = to.z - _p.z,
        d = Math.hypot(dx, dz),
        turn = wrapAngle(Math.atan2(dx, dz) - s.loco.yaw),
        left = d - reach
      if (Math.abs(left) < 0.007 && Math.abs(turn) < 0.3) return true
      if (t - from < (count ? 0.07 : 0)) return false
      count++
      from = t
      // If too close, hop back a little. If facing well off target, turn while hopping
      const big = Math.abs(turn) > 0.9
      cur = hopBy(s, big ? 0.012 : clamp(left, -0.03, 0.062), clamp(turn, -1.1, 1.1), { crouch: 0.07 })
      return false
    },
  }
}

/**
 * Pecks a single seed off the ground. The seed goes between the upper and lower bill the moment the bill touches it.
 * The whole body tips forward over the legs and carries the head down with it. The neck only covers the last stretch
 */
function peck(s: Sparrow, seed: Seed | null, o: { look?: boolean } = {}): Act {
  const target = new Vector3(),
    contact = 0.2,
    // With no seed, probe the ground twice. The body stays down in between
    last = seed ? contact : contact + 0.26,
    lean: Keys = [
      [0, 0],
      [0.12, 1],
      [last + 0.03, 1],
      [last + 0.25, 0],
    ],
    between: Keys = [
      [contact + 0.02, 1],
      [contact + 0.13, 0.5],
      [last, 1],
    ],
    dip: Keys = [[0.09, 0], [contact, 1], ...(seed ? [] : between), [last + 0.02, 1], [last + 0.2, 0]]
  let taken = false,
    // How long the bill has stayed down waiting to touch the seed (s)
    late = 0
  const strike: Act = {
    update(t) {
      const a = s.anim
      if (seed && !taken) late = Math.max(0, t - contact - 0.02)
      const u = t - late,
        tip = env(u, lean),
        deep = env(u, dip)
      if (seed && seed.state === 'ground') target.copy(seed.position)
      else if (!seed) {
        ahead(s, REACH * s.loco.scale, 0, target)
        target.y = s.world.height(target.x, target.z) + 0.001
      }
      a.set('pitch', lerp(0.02, -0.86, tip), 52)
      s.loco.stance.height -= 0.0075 * tip
      s.loco.stance.lead += 0.006 * tip
      a.set('tailPitch', lerp(0.16, 0.08, tip), 24)
      a.carryNeck(a.get('pitch'), 60)
      aim(s, target, deep)
      a.set('headYaw', 0)
      a.set('headRoll', 0)
      a.set('headPitch', -1.2 * lerp(tip, deep, 0.3), 60)
      // Open just before contact and close on contact
      const near = !seed && u > contact + 0.13 ? u - last : u - contact
      a.set(
        'jaw',
        env(near, [
          [-0.06, 0],
          [-0.012, 0.26],
          [0.012, 0.26],
          [0.035, seed ? 0.09 : 0],
        ]),
        200,
      )
      if (seed && !taken && t >= contact && s.posture.head.billError < 0.0012 && seed.state === 'ground') {
        taken = true
        s.take(seed)
      }
      if (seed && t > contact + 0.12 && !taken) return true
      return u > last + 0.24
    },
  }
  if (o.look === false) return strike
  // Check the seed with one eye and hold still before striking
  return chain(
    () => {
      if (seed) s.anim.gaze.look(seed.position, 'eye')
      return wait(0.42)
    },
    () => {
      s.anim.gaze.look(null)
      return strike
    },
  )
}

/** Repositions the held seed, drops the husk, and swallows. Leaves the head direction alone so the bird can look around meanwhile */
function handleSeed(s: Sparrow): Act {
  let husk = 0
  const r = s.rng,
    chew = r.range(0.75, 1.35),
    husks = [0.35, 0.62].map((k) => k * chew)
  return {
    update(t) {
      const seed = s.held,
        a = s.anim
      if (!seed && t < chew) return true
      a.add('headPitch', 0.1 * step(0, 0.15, t) * (1 - step(chew, chew + 0.1, t)))
      if (t < chew) {
        // Group the fine jaw movement, 7-9 times/s, into two or three bursts
        const burst = 0.5 + 0.5 * Math.sin(t * 8.6 - 1.2),
          j = Math.max(0, Math.sin(t * 52)) * step(0.25, 0.6, burst)
        a.set('jaw', 0.085 + 0.1 * j, 170)
        a.set('tongue', j)
        s.roll = Math.sin(t * 21) * 0.7 * step(0.3, 0.7, burst)
        if (husk < husks.length && t > husks[husk]) {
          husk++
          s.dropHusk()
        }
        return false
      }
      const u = t - chew
      // Raise the head slightly to swallow
      a.add('headPitch', 0.28 * hill(u, 0.07, 0.05, 0.14))
      a.set('throat', hill(u - 0.05, 0.05, 0.02, 0.09))
      a.set('jaw', 0.1 * (1 - step(0, 0.05, u)), 120)
      if (u > 0.05) s.swallow()
      return u > 0.3
    },
    end: () => {
      s.roll = 0
      // Even when cut short, do not leave the held seed hanging in the air
      if (s.held) s.dropSeed()
    },
  }
}

/** Foraging. Finds and pecks seeds, looking around while handling them. The number of rounds and the glances vary each time */
function forage(s: Sparrow, rounds: number): Act {
  let cur: Act | null = null,
    from = 0,
    left = rounds,
    phase: 'seek' | 'near' | 'peck' | 'handle' | 'scan' = 'seek',
    seed: Seed | null = null
  const next = (p: typeof phase, a: Act, t: number) => {
    phase = p
    cur = a
    from = t
  }
  return {
    update(t, dt) {
      if (cur && !cur.update(t - from, dt)) return false
      cur?.end?.()
      cur = null
      if (phase === 'seek' || phase === 'scan') {
        if (left-- <= 0) return true
        seed = s.nearestSeed(0.7)
        if (!seed) {
          // With no seed in sight, probe the ground and move on a little
          const turn = s.rng.range(-0.7, 0.7)
          next(
            'handle',
            chain(
              () => peck(s, null, { look: false }),
              () => hopBy(s, s.rng.range(0.03, 0.055), turn),
            ),
            t,
          )
          return false
        }
        const p = seed
        next(
          'near',
          hopNear(s, () => (p.state === 'ground' ? p.position : null), REACH * s.loco.scale),
          t,
        )
      } else if (phase === 'near') {
        if (!seed || seed.state !== 'ground') phase = 'seek'
        else next('peck', peck(s, seed, { look: s.rng.next() < 0.55 }), t)
      } else if (phase === 'peck') {
        next('handle', s.held ? handleSeed(s) : wait(0.05), t)
      } else {
        // Sometimes move straight on, sometimes take a long look around
        const calm = s.rng.next() < 0.4 ? 0.05 : s.rng.range(0.3, 1.3)
        next('scan', wait(calm * lerp(1, 1.8, s.anim.mood.alert)), t)
      }
      return false
    },
    end: () => cur?.end?.(),
  }
}

const _n = new Vector3(),
  _j = new Vector3()
/**
 * Points the bill along the line from the relaxed head position to the target. rest is that head position relative to
 * the base of the neck, in axes aligned with the body heading (mm)
 */
const faceTo = (s: Sparrow, p: Vector3, rest: readonly [number, number, number], k: number, roll = 0): void => {
  const { rig } = s.model,
    y = s.loco.yaw
  s.posture.at(rig.id('cervical0'), _j)
  _j.x += (Math.sin(y) * rest[2] + Math.cos(y) * rest[0]) * MM
  _j.z += (Math.cos(y) * rest[2] - Math.sin(y) * rest[0]) * MM
  _j.y += rest[1] * MM
  _n.subVectors(p, _j)
  const a = s.anim
  a.set('headYaw', wrapAngle(Math.atan2(_n.x, _n.z) - y) * k, 34)
  a.set('headPitch', Math.atan2(_n.y, Math.hypot(_n.x, _n.z)) * k, 34)
  a.set('headRoll', roll * k, 34)
}

/** Runs the bill along breast or wing feathers from base to tip. Points are in bind pose coordinates of the trunk (mm) */
function groom(
  s: Sparrow,
  o: {
    path: (stroke: number, u: number, out: Vector3) => Vector3
    rest: readonly [number, number, number]
    roll: number
    strokes: number
    time: number
    each?: (k: number, t: number) => void
  },
): Act {
  const total = o.strokes * o.time + 0.7,
    bone = s.model.rig.id('thorax')
  return {
    update(t) {
      const k = hill(t, 0.32, total - 0.66, 0.34),
        i = clamp(Math.floor((t - 0.3) / o.time), 0, o.strokes - 1),
        u = clamp((t - 0.3 - i * o.time) / o.time),
        a = s.anim
      s.posture.carry(bone, o.path(i, u, _q).multiplyScalar(MM), _p)
      faceTo(s, _p, o.rest, k, o.roll + 0.1 * Math.sin(u * Math.PI * 2))
      aim(s, _p, k)
      // Pinch the feathers lightly, regripping in quick small movements
      a.set('jaw', k * (0.07 + 0.07 * Math.max(0, Math.sin(t * 62))), 180)
      a.set('lidLower', 0.3 * k)
      o.each?.(k, t)
      return t > total
    },
  }
}

function preenChest(s: Sparrow): Act {
  const side = s.rng.sign()
  return groom(s, {
    strokes: 4,
    time: 0.42,
    rest: [-side * 5, 21, 9],
    roll: side * 0.2,
    path: (i, u, out) => {
      // Feathers on the side of the breast, from base to tip
      const th = 1.62 + i * 0.13 + u * 0.1
      body.point(7.3 + i * 0.25 + u * 1.5, side > 0 ? th : Math.PI * 2 - th, out)
      return out.addScaledVector(_n.set(side * 0.8, -0.1, 0.6), 3.4)
    },
    each: (k) => {
      for (const n of ['fluffBreast', 'fluffNeck', 'fluffFlank'] as const) s.anim.add(n, 0.34 * k)
      s.anim.add('pitch', 0.1 * k)
    },
  })
}
function preenWing(s: Sparrow): Act {
  const side: Side = s.rng.next() < 0.5 ? 'L' : 'R',
    k0 = side === 'L' ? 1 : -1
  return groom(s, {
    strokes: 5,
    time: 0.4,
    rest: [-k0 * 6, 19, 6],
    roll: k0 * 0.3,
    // From the coverts to the flight feathers, one feather at a time, drawing toward the tips
    path: (i, u, out) => {
      onFoldedWing(4 + i * 2.4 + u * 12, 8.5 - i * 1.1, 4.6, out, _n)
      out.x *= k0
      return out
    },
    each: (k, t) => {
      const a = s.anim
      a.set(`fold${side}`, 1 - 0.05 * k)
      a.set(`elevation${side}`, (0.1 + 0.03 * Math.sin(t * 7)) * k)
      a.add('fluffFlank', 0.3 * k)
      a.add('fluffBack', 0.15 * k)
      a.set('roll', k0 * 0.08 * k)
    },
  })
}

/** Stands on one foot and scratches around the ear coverts with the toes of the other */
function scratchHead(s: Sparrow): Act {
  const side: Side = s.rng.next() < 0.5 ? 'L' : 'R',
    k = side === 'L' ? 1 : -1,
    foot = s.loco.feet[side]
  return {
    update(t) {
      const a = s.anim,
        shift = hill(t, 0.22, 1.35, 0.3),
        up = hill(t - 0.2, 0.2, 0.95, 0.24)
      // First shift the center of mass over the supporting foot
      s.loco.stance.side = -k * 0.0062 * shift
      s.loco.stance.height -= 0.0022 * shift
      a.set('roll', k * 0.1 * shift)
      if (t > 0.2 && t < 1.42) {
        if (foot.planted) s.loco.release(side)
        const w = Math.sin(t * 84) * step(0.42, 0.52, t) * (1 - step(1.2, 1.35, t))
        foot.local.lerp(
          raw(k * lerp(9, 17.6 + w * 0.5, up), lerp(-24, 17.5, up) + w * 2.4, lerp(8, 23.5, up) + w * 1.7, _p).multiplyScalar(MM),
          0.3,
        )
        // Point the toes toward the ear coverts
        foot.aim.slerp(frame(_p.set(k * 0.72, 0.5, 0.42), _q.set(-k * 0.55, 0.8, -0.15), _f), 0.25 * up)
        foot.curl = 0.35 + 0.18 * w
      } else if (!foot.planted) s.loco.replant(side)
      a.set('headYaw', k * 0.42 * up)
      a.set('headRoll', k * 0.62 * up)
      a.set('headPitch', -0.32 * up)
      a.set('neckY', lerp(a.target[C.neckY], 12.5, up))
      a.set('neckZ', lerp(a.target[C.neckZ], 10, up))
      a.set('lidLower', 0.75 * up, 24)
      a.set('lidUpper', 0.4 * up, 24)
      a.add('fluffHead', 0.5 * up)
      return t > 2 && foot.planted
    },
    end: () => s.loco.replant(side),
  }
}

/** Stretches one wing and the leg on the same side backward */
function stretch(s: Sparrow): Act {
  const side: Side = s.rng.next() < 0.5 ? 'L' : 'R',
    k = side === 'L' ? 1 : -1,
    foot = s.loco.feet[side]
  return {
    update(t) {
      const a = s.anim,
        shift = hill(t, 0.3, 1.9, 0.4),
        out = hill(t - 0.28, 0.55, 0.85, 0.5)
      s.loco.stance.side = -k * 0.0066 * shift
      s.loco.stance.height -= 0.001 * shift
      a.set('roll', -k * 0.12 * shift)
      a.add('pitch', -0.16 * out)
      if (t > 0.28 && t < 2.1) {
        if (foot.planted) s.loco.release(side)
        foot.local.lerp(raw(k * lerp(8, 11, out), lerp(-27, -31, out), lerp(6, -40, out), _p).multiplyScalar(MM), 0.16)
        foot.aim.slerp(frame(_p.set(0, 0.85, -0.5), _q.set(0, -0.5, -0.85), _f), 0.2 * out)
        foot.curl = lerp(0.6, 0.02, out)
        foot.spread = out
      } else if (!foot.planted) s.loco.replant(side)
      a.set(`fold${side}`, 1 - 0.74 * out, 12)
      a.set(`elbow${side}`, 0.92 * out, 12)
      a.set(`wrist${side}`, 0.95 * out, 12)
      // On the ground, keep the wing high enough that its tip clears the floor, even while it is still opening
      a.set(`elevation${side}`, s.loco.perch ? -0.34 * out : 0.2 * out + 1.7 * out * (1 - out), 16)
      a.set(`sweep${side}`, -0.85 * out, 12)
      a.set('tailSpread', 0.4 * out, 12)
      a.set('tailYaw', k * 0.22 * out, 12)
      a.set('neckY', lerp(a.target[C.neckY], 15, out))
      a.set('neckZ', lerp(a.target[C.neckZ], 14, out))
      return t > 2.75 && foot.planted
    },
    end: () => s.loco.replant(side),
  }
}

/** Gives the whole body a short shake and resettles the feathers */
function shake(s: Sparrow, wet = false): Act {
  const len = wet ? 0.85 : 0.6
  let told = 0
  return {
    update(t) {
      const a = s.anim,
        k = hill(t, 0.12, len - 0.3, 0.2),
        w = t * 2 * Math.PI * 15
      a.set('roll', Math.sin(w) * 0.2 * k, Infinity)
      a.set('headRoll', Math.sin(w + 1.1) * 0.42 * k, Infinity)
      a.set('ruffle', (wet ? 1 : 0.8) * k, 30)
      for (const n of ['fluffNeck', 'fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffRump'] as const)
        a.set(n, 0.75 * k + 0.25 * (1 - step(len, len + 0.7, t)), 22)
      a.both('fold', 1 - 0.1 * k)
      a.set('elevationL', (0.16 + 0.12 * Math.sin(w)) * k, 90)
      a.set('elevationR', (0.16 - 0.12 * Math.sin(w)) * k, 90)
      a.set('tailSpread', 0.3 * k)
      a.set('tailYaw', Math.sin(w - 1) * 0.2 * k, Infinity)
      a.set('lidLower', 0.7 * k, 40)
      if (t > told * 0.09 && t < len) {
        told++
        s.emit({ type: 'shake', time: s.time, position: s.loco.pos.clone(), strength: s.anim.wet })
      }
      if (wet) s.anim.wet = Math.max(0, s.anim.wet - 0.0035)
      return t > len + 0.45
    },
  }
}

/** Water bathing. Crouches low and splashes water up with the head and wings */
function waterBathe(s: Sparrow): Act {
  const bouts = 3 + Math.floor(s.rng.next() * 2),
    each = 1.05,
    total = bouts * each
  let told = 0
  return chain(
    () => ({
      update(t) {
        const a = s.anim,
          in_ = hill(t, 0.3, total - 0.5, 0.3),
          u = (t % each) / each,
          dip = hill(u, 0.12, 0.12, 0.18),
          flap = hill(u - 0.3, 0.08, 0.38, 0.16) * in_,
          w = t * 2 * Math.PI * 11.5
        s.loco.stance.height -= (0.0125 + 0.004 * dip) * in_
        a.set('pitch', lerp(0.02, -0.18 - 0.28 * dip, in_), 24)
        a.set('neckY', lerp(a.target[C.neckY], 9 - 6 * dip, in_))
        a.set('neckZ', lerp(a.target[C.neckZ], 12 + 8 * dip, in_))
        a.set('headPitch', (-0.15 - 0.55 * dip) * in_)
        a.set('headRoll', Math.sin(w * 0.5) * 0.3 * dip * in_, 90)
        a.set('roll', Math.sin(w) * 0.09 * flap, Infinity)
        a.both('fold', 1 - 0.42 * flap - 0.06 * in_, 40)
        a.both('elbow', 0.28 * flap, 40)
        a.both('wrist', 0.24 * flap, 40)
        a.set('elevationL', (0.12 + 0.34 * Math.sin(w)) * flap, Infinity)
        a.set('elevationR', (0.12 + 0.34 * Math.sin(w + 0.5)) * flap, Infinity)
        for (const n of ['fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffRump'] as const) a.set(n, 0.6 * in_)
        a.set('ruffle', 0.5 * flap)
        a.set('tailSpread', 0.45 * in_)
        a.set('tailPitch', 0.2 * in_)
        a.set('lidLower', 0.6 * dip, 40)
        if (flap + dip > 0.35 && t > told * 0.05) {
          told = Math.floor(t / 0.05) + 1
          s.emit({ type: 'splash', time: s.time, position: s.loco.pos.clone(), strength: Math.max(flap, dip) })
        }
        a.wet = Math.min(1, a.wet + 0.0021 * (flap + dip))
        return t > total + 0.2
      },
    }),
    () => shake(s, true),
  )
}

/** Dust bathing. Settles into a hollow and works sand in between the feathers with the wings and legs */
function dustBathe(s: Sparrow): Act {
  const bouts = 3 + Math.floor(s.rng.next() * 2),
    each = 1.2,
    total = bouts * each
  let told = 0
  return chain(
    () => ({
      update(t) {
        const a = s.anim,
          in_ = hill(t, 0.45, total - 0.7, 0.4),
          i = Math.floor(t / each),
          u = (t % each) / each,
          k = i % 2 ? 1 : -1,
          roll = hill(u, 0.2, 0.4, 0.3) * in_,
          w = t * 2 * Math.PI * 8.5,
          kick = hill(u - 0.12, 0.1, 0.5, 0.2) * in_
        s.loco.stance.height -= 0.0185 * in_
        s.loco.stance.side = k * 0.002 * roll
        a.set('roll', k * 0.3 * roll + Math.sin(w) * 0.06 * kick, 40)
        a.set('pitch', -0.1 * in_)
        a.set('neckY', lerp(a.target[C.neckY], 10, in_))
        a.set('neckZ', lerp(a.target[C.neckZ], 9, in_))
        a.set('headRoll', k * 0.35 * roll)
        a.set('headPitch', -0.2 * roll)
        a.both('fold', 1 - 0.3 * kick - 0.05 * in_, 40)
        a.both('wrist', 0.16 * kick, 40)
        a.set('elevationL', (0.05 + 0.24 * Math.sin(w)) * kick, Infinity)
        a.set('elevationR', (0.05 - 0.24 * Math.sin(w)) * kick, Infinity)
        for (const n of ['fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffRump'] as const) a.set(n, 0.95 * in_)
        a.set('ruffle', 0.45 * in_ + 0.4 * kick)
        a.set('tailSpread', 0.35 * in_)
        a.set('tailPitch', 0.3 * in_)
        a.set('lidLower', 0.55 * in_, 12)
        if (kick > 0.3 && t > told * 0.06) {
          told = Math.floor(t / 0.06) + 1
          s.emit({ type: 'dust', time: s.time, position: s.loco.pos.clone(), strength: kick })
        }
        a.wet = Math.max(0, a.wet - 0.0009)
        return t > total + 0.3
      },
    }),
    () => shake(s),
  )
}

/** Rubs the two sides of the bill alternately against the perch or ground underfoot */
function wipeBill(s: Sparrow): Act {
  const strokes = 5,
    each = 0.19,
    { loco } = s,
    yaw0 = loco.yaw,
    perch = loco.perch,
    axis = new Vector3(Math.cos(yaw0), 0, -Math.sin(yaw0)),
    side = s.rng.sign()
  if (perch) {
    axis.subVectors(perch.b, perch.a).normalize()
    if (Math.cos(yaw0) * axis.x - Math.sin(yaw0) * axis.z < 0) axis.negate()
  }
  return {
    update(t) {
      const total = strokes * each + 0.56,
        k = hill(t, 0.24, total - 0.5, 0.24),
        i = clamp(Math.floor((t - 0.24) / each), 0, strokes - 1),
        u = clamp((t - 0.24 - i * each) / each),
        d = i % 2 ? -1 : 1,
        a = s.anim
      // Keep the feet planted and twist the body toward the wiping side, tilting it low
      loco.stance.yaw = yaw0 + side * 0.62 * k
      loco.stance.height -= 0.0095 * k
      loco.stance.lead -= 0.0015 * k
      loco.stance.side = side * 0.003 * k
      a.set('pitch', lerp(perch ? 0.1 : 0.02, -0.4, k), 26)
      a.set('roll', -side * 0.12 * k)
      loco.middle(_p).addScaledVector(axis, side * 0.027 + d * lerp(-0.0045, 0.0045, u))
      _p.x += Math.sin(yaw0) * (perch ? 0.002 : 0.018)
      _p.z += Math.cos(yaw0) * (perch ? 0.002 : 0.018)
      _p.y += perch ? 0.0008 : -0.0008
      faceTo(s, _p, [side * 3, 13, 14], k, d * 0.62)
      aim(s, _p, Math.pow(k, 0.9))
      return t > total
    },
    end: () => {
      loco.stance.yaw = yaw0
    },
  }
}

/** Turns the head around, tucks the bill into the back feathers and closes the eyes */
function sleep(s: Sparrow): Act {
  const side = s.rng.sign()
  return {
    update(t, dt) {
      const a = s.anim,
        f = step(0, 1.4, t)
      a.state = 'sleepy'
      for (const n of ['fluffNeck', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffBack', 'fluffRump', 'fluffThigh'] as const)
        a.set(n, 0.9 * f, 4)
      a.set('fluffHead', 0.6 * f, 4)
      // If the head is still coming out from the last sleep, it goes back to the same side
      if (!a.tuck) a.tuckSide = side
      if (t > 0.5) a.tuck = Math.min(1, a.tuck + dt / 1.9)
      a.tucking = true
      a.set('lidLower', step(0.4, 1.6, t), 6)
      a.set('lidUpper', step(0.4, 1.6, t), 6)
      s.loco.stance.height -= 0.0035 * f
      a.gaze.hold = true
      return s.wake
    },
    end: () => {
      s.anim.gaze.hold = false
      s.anim.state = 'normal'
      s.wake = false
    },
  }
}
function doze(s: Sparrow, seconds: number): Act {
  return {
    update(t) {
      const a = s.anim
      a.state = 'sleepy'
      a.gaze.hold = true
      // Close slowly, opening a slit now and then
      const close = step(0.4, 1.8, t % 3.4) * (1 - step(2.7, 3.0, t % 3.4))
      a.set('lidLower', 0.25 + 0.75 * close, 7)
      a.set('lidUpper', 0.15 + 0.85 * close, 7)
      a.set('headPitch', -0.12 * close, 3)
      a.set('headYaw', a.gaze.yaw * 0.4, 3)
      return t > seconds || s.wake
    },
    end: () => {
      s.anim.gaze.hold = false
      s.anim.state = 'normal'
      s.wake = false
    },
  }
}

/** A flight action lasts as long as the flight code has control of the body */
export const flying = (s: Sparrow, start: () => void, each?: (t: number) => void): Act => {
  let begun = false
  return {
    update(t) {
      if (!begun) {
        begun = true
        start()
      }
      each?.(t)
      return t > 0.05 && !s.flight.active && s.loco.mode === 'stand' && s.sinceLand > 0.75
    },
    end: () => s.flight.intent.direction.set(0, 0, 0),
  }
}
/** Takes off, then keeps flying for a set time */
const roam = (s: Sparrow, seconds: number, bounding: boolean, each?: (t: number) => void): Act => {
  let t0 = -1
  return flying(
    s,
    () => {
      if (s.loco.mode !== 'flight') s.flight.takeOff(s.loco.perch ? 'perch' : 'ground', null, null)
    },
    (t) => {
      if (s.loco.mode === 'flight' && t0 < 0) {
        t0 = t
        s.flight.roam(seconds, bounding)
      }
      if (t0 >= 0 && t - t0 < seconds && !s.flight.target) each?.(t - t0)
      else s.flight.intent.direction.set(0, 0, 0)
      if (t0 >= 0 && t - t0 >= seconds) s.flight.intent.climb = 0
    },
  )
}
const chirp = (s: Sparrow): Act => {
  s.chirp()
  return wait(0.34, (t) => {
    s.anim.add('headPitch', 0.1 * hill(t, 0.05, 0.1, 0.12))
    s.anim.add('neckY', 2.4 * hill(t, 0.05, 0.1, 0.15))
  })
}
const alarm = (s: Sparrow): Act => {
  const n = 3 + Math.floor(s.rng.next() * 3)
  let k = 0,
    at = 0.12
  s.anim.state = 'alert'
  return {
    update(t) {
      if (k < n && t > at) {
        k++
        at += s.rng.range(0.2, 0.34)
        s.alarm()
      }
      s.anim.set('tailPitch', 0.16 + 0.26 * Math.max(0, Math.sin(t * 19)), 40)
      s.anim.set('tailSpread', 0.12 + 0.14 * Math.max(0, Math.sin(t * 19)))
      return t > at + 0.3
    },
    end: () => {
      s.anim.state = 'normal'
    },
  }
}
const mood = (state: 'alert' | 'curious' | 'rest', seconds: number, each?: (s: Sparrow, t: number) => void): Make => {
  return (s) => {
    s.anim.state = state
    return {
      update: (t) => {
        each?.(s, t)
        return t > seconds
      },
      end: () => {
        s.anim.state = 'normal'
      },
    }
  }
}
/** A gaze that changes direction several times in a row */
const glance = (s: Sparrow, list: readonly (readonly [number, number, number, number])[]): Act => {
  let i = 0,
    next = 0
  s.anim.gaze.look(null)
  s.anim.gaze.hold = true
  return {
    update(t) {
      if (t >= next) {
        if (i >= list.length) return true
        const [yaw, pitch, roll, stay] = list[i++]
        if (s.anim.gaze.to(yaw, pitch, roll)) s.anim.wink()
        next = t + stay
      }
      return false
    },
    end: () => {
      s.anim.gaze.hold = false
    },
  }
}
const stepTo = (s: Sparrow, up: boolean): Act => {
  // Hop up or down a step within reach, checking straight ahead first
  const { loco, world } = s,
    here = loco.middle(new Vector3()),
    best = { d: 0, dir: loco.yaw, ok: false }
  for (let d = 0.03; d <= 0.11 && !best.ok; d += 0.006)
    for (let k = 0; k < 24; k++) {
      const dir = loco.yaw + ((k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI) / 12,
        h = world.height(here.x + Math.sin(dir) * d, here.z + Math.cos(dir) * d) - here.y
      if (up ? h > 0.008 && h < 0.07 : h < -0.01) {
        // Go a little farther in so the feet do not catch on the edge
        best.d = d + 0.018
        best.dir = dir
        best.ok = true
        break
      }
    }
  if (!best.ok) return hopBy(s, 0.045)
  return chain(
    () => hopBy(s, 0.008, wrapAngle(best.dir - loco.yaw), { rise: 0.009 }),
    () => hopBy(s, best.d, 0, { rise: up ? 0.014 : 0.008, crouch: up ? 0.12 : 0.09 }),
  )
}
const near = (s: Sparrow) => chooseLanding(s.world, s.loco.pos, s.loco.yaw, s.loco.perch)
const toPerch = (s: Sparrow, kind?: 'startle') =>
  flying(s, () => {
    const l =
      near(s) ?? groundLanding(s.world, s.loco.pos.x + Math.sin(s.loco.yaw) * 0.8, s.loco.pos.z + Math.cos(s.loco.yaw) * 0.8, s.loco.yaw)
    if (s.loco.mode === 'flight') s.flight.landAt(l)
    else s.flight.takeOff(kind ?? (s.loco.perch ? (l.point.y < s.loco.pos.y - 0.15 ? 'drop' : 'perch') : 'ground'), l, null)
  })
const steerBy = (s: Sparrow, rate: number) => {
  const y = s.loco.yaw + rate
  s.flight.intent.direction.set(Math.sin(y), 0, Math.cos(y))
}
const bank =
  (dir: number): Make =>
  (s) =>
    roam(s, 2.6, false, (t) => (t > 0.5 ? steerBy(s, dir * 1.15) : steerBy(s, 0)))

export const ACTIONS = {
  IdleGround: { label: 'Idle on the ground', where: 'ground', make: () => wait(3) },
  IdlePerch: { label: 'Idle on a perch', where: 'perch', make: () => wait(3) },
  LookAround: { label: 'Look around', where: 'any', make: (s) => { const k = s.rng.sign(); return glance(s, [[k * 1.05, 0.02, 0, 0.55], [-k * 0.7, -0.05, 0.08, 0.7], [-k * 1.25, 0.06, 0, 0.4], [k * 0.2, 0, 0, 0.5]]) } },
  TiltHead: { label: 'Tilt head', where: 'any', make: (s) => { const k = s.rng.sign(); return glance(s, [[k * 0.62, -0.12, -k * 0.62, 1.0], [k * 0.42, -0.05, k * 0.38, 0.6], [0, 0, 0, 0.3]]) } },
  LookUp: { label: 'Look up', where: 'any', make: (s) => { const k = s.rng.sign(); return glance(s, [[k * 0.75, 0.18, k * 0.95, 1.1], [k * 0.3, 0.05, 0, 0.3]]) } },
  Hop: { label: 'Hop', where: 'any', make: (s) => hopBy(s, 0.055) },
  HopSeries: { label: 'Hop series', where: 'ground', make: (s) => chain(...Array.from({ length: 5 }, (_, i) => () => hopBy(s, s.rng.range(0.055, 0.075), s.rng.range(-0.14, 0.14), { crouch: i ? 0.045 : 0.08 }))) },
  TurnHopLeft: { label: 'Turn left with a hop', where: 'any', make: (s) => hopBy(s, 0.022, 0.95) },
  TurnHopRight: { label: 'Turn right with a hop', where: 'any', make: (s) => hopBy(s, 0.022, -0.95) },
  HopUp: { label: 'Hop up', where: 'ground', make: (s) => stepTo(s, true) },
  HopDown: { label: 'Hop down', where: 'ground', make: (s) => stepTo(s, false) },
  Peck: { label: 'Peck', where: 'ground', make: (s) => { const seed = s.nearestSeed(0.7); return seed ? chain(() => hopNear(s, () => (seed.state === 'ground' ? seed.position : null), REACH * s.loco.scale), () => peck(s, seed), () => (s.held ? handleSeed(s) : wait(0.1))) : peck(s, null) } },
  HandleSeed: { label: 'Handle a seed', where: 'any', make: (s) => { if (!s.held) s.give(); return handleSeed(s) } },
  Forage: { label: 'Forage', where: 'ground', make: (s) => forage(s, 3 + Math.floor(s.rng.next() * 3)) },
  WipeBill: { label: 'Wipe bill', where: 'any', make: wipeBill },
  Chirp: { label: 'Chirp', where: 'any', make: chirp },
  AlarmCall: { label: 'Alarm call', where: 'any', make: alarm },
  Alert: { label: 'Alert', where: 'any', make: mood('alert', 2.6) },
  Freeze: { label: 'Freeze', where: 'any', make: (s) => { s.anim.state = 'alert'; s.anim.gaze.hold = true; return { update: (t) => t > 2.2, end: () => { s.anim.state = 'normal'; s.anim.gaze.hold = false } } } },
  TakeOffGround: { label: 'Take off from the ground', where: 'ground', make: (s) => toPerch(s) },
  TakeOffPerch: { label: 'Take off from a perch', where: 'perch', make: (s) => toPerch(s) },
  EscapeFlight: { label: 'Startled escape', where: 'any', make: (s) => toPerch(s, 'startle') },
  ShortFlight: { label: 'Short flight', where: 'any', make: (s) => toPerch(s) },
  ClimbFlight: { label: 'Climb', where: 'any', make: (s) => roam(s, 1.7, false, () => { steerBy(s, 0.12); s.flight.intent.climb = 1 }) },
  FlapFlight: { label: 'Flapping flight', where: 'any', make: (s) => roam(s, 3, false, () => steerBy(s, 0.42)) },
  BoundFlight: { label: 'Bounding flight', where: 'any', make: (s) => roam(s, 4.4, true, (t) => steerBy(s, t > 2.3 ? 0.36 : 0)) },
  BankLeft: { label: 'Bank left', where: 'any', make: bank(1) },
  BankRight: { label: 'Bank right', where: 'any', make: bank(-1) },
  Approach: { label: 'Approach', where: 'any', make: (s) => toPerch(s) },
  Flare: { label: 'Flare', where: 'any', make: (s) => toPerch(s) },
  LandGround: { label: 'Land on the ground', where: 'any', make: (s) => flying(s, () => {
    const y = s.loco.yaw, l = groundLanding(s.world, s.loco.pos.x + Math.sin(y) * 0.85, s.loco.pos.z + Math.cos(y) * 0.85, y)
    if (s.loco.mode === 'flight') s.flight.landAt(l)
    else s.flight.takeOff(s.loco.perch ? 'drop' : 'ground', l, null)
  }) },
  LandPerch: { label: 'Land on a perch', where: 'any', make: (s) => toPerch(s) },
  Regrip: { label: 'Regrip', where: 'any', make: (s) => { const f = s.loco.feet; return { update: (t) => {
    const side: Side = t < 0.42 ? 'L' : 'R', k = side === 'L' ? 1 : -1, u = t % 0.42, foot = f[side]
    s.loco.stance.side = -k * 0.004 * hill(u, 0.12, 0.16, 0.12)
    if (u > 0.11 && u < 0.24) { if (foot.planted) s.loco.release(side); foot.local.y += 0.00045; foot.spread = 0.8; foot.curl = 0.1 } else { s.loco.replant('L'); s.loco.replant('R') }
    foot.grip = 0.3 + 0.7 * step(0.26, 0.4, u)
    return t > 0.84
  }, end: () => { s.loco.replant('L'); s.loco.replant('R') } } } },
  FoldWings: { label: 'Refold wings', where: 'any', make: (s) => wait(1.1, (t) => { const k = hill(t, 0.16, 0.05, 0.5); s.anim.both('fold', 1 - 0.42 * k, 18); s.anim.both('elbow', 0.4 * k, 18); s.anim.both('wrist', 0.42 * k, 18); s.anim.both('elevation', 0.3 * hill(t, 0.2, 0.1, 0.35), 18); s.anim.add('fluffBack', 0.25 * hill(t - 0.5, 0.15, 0.1, 0.3)) }) },
  FanTail: { label: 'Fan tail', where: 'any', make: (s) => wait(1.3, (t) => { s.anim.set('tailSpread', hill(t, 0.22, 0.45, 0.45), 26); s.anim.add('tailPitch', 0.1 * hill(t, 0.22, 0.4, 0.4)) }) },
  Ruffle: { label: 'Ruffle', where: 'any', make: (s) => wait(1.5, (t) => { const k = hill(t, 0.35, 0.3, 0.7); for (const n of ['fluffNeck', 'fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffRump', 'fluffHead'] as const) s.anim.set(n, 0.85 * k, 9); s.anim.set('ruffle', 0.55 * hill(t - 0.3, 0.12, 0.2, 0.3)); s.anim.both('elevation', 0.08 * k) }) },
  FluffUp: { label: 'Fluff up', where: 'any', make: (s) => { s.setFluff(0.95); return wait(2.2) } },
  SleekDown: { label: 'Sleek down', where: 'any', make: (s) => { s.setFluff(-0.6); return wait(1.4) } },
  PreenChest: { label: 'Preen chest', where: 'any', make: preenChest },
  PreenWing: { label: 'Preen wing', where: 'any', make: preenWing },
  ScratchHead: { label: 'Scratch head', where: 'any', make: scratchHead },
  StretchWingLeg: { label: 'Stretch wing and leg', where: 'any', make: stretch },
  ShakeBody: { label: 'Shake body', where: 'any', make: (s) => shake(s) },
  WaterBathe: { label: 'Water bath', where: 'ground', make: waterBathe },
  DustBathe: { label: 'Dust bath', where: 'ground', make: dustBathe },
  Doze: { label: 'Doze', where: 'any', make: (s) => doze(s, 7) },
  Sleep: { label: 'Sleep', where: 'any', make: sleep },
  WakeUp: { label: 'Wake up', where: 'any', make: (s) => { s.wake = false; s.setFluff(null); return chain(() => ({ update: (t) => t >= 0.5 && !s.anim.tuck }), () => shake(s), () => glance(s, [[0.6, 0, 0, 0.4], [-0.5, 0, 0, 0.4]])) } },
} satisfies Record<string, ActionSpec> // prettier-ignore
export type ActionName = keyof typeof ACTIONS
export const ACTION_NAMES = Object.keys(ACTIONS) as ActionName[]

/** The opening sequence: eye a seed, hop twice, peck, move to the perch at a noise, fluff up, and look at the viewer */
export function opening(s: Sparrow, o: { seed: Seed; noise: Vector3; perch: Perch; viewer: () => Vector3 }): Act {
  const far = () => {
    s.loco.middle(_p)
    return Math.hypot(o.seed.position.x - _p.x, o.seed.position.z - _p.z) - REACH * s.loco.scale
  }
  const facing = () => wrapAngle(Math.atan2(o.seed.position.x - s.loco.middle(_p).x, o.seed.position.z - _p.z) - s.loco.yaw)
  return chain(
    () => wait(0.5),
    () => {
      s.anim.state = 'curious'
      s.anim.gaze.look(o.seed.position, 'eye')
      return wait(1.15)
    },
    () => {
      s.anim.gaze.look(o.seed.position, 'bill')
      return hopBy(s, far() / 2, facing(), { crouch: 0.11 })
    },
    () => wait(0.13),
    () => hopBy(s, far(), facing(), { crouch: 0.075 }),
    () => {
      s.anim.gaze.look(null)
      s.anim.state = 'normal'
      return wait(0.42)
    },
    () => peck(s, o.seed, { look: false }),
    () => {
      let i = 0
      const act = s.held ? handleSeed(s) : wait(0.8)
      // Look around twice while handling the seed
      return {
        update(t, dt) {
          if (t > 0.18 + i * 0.52 && i < 2) s.anim.gaze.to(i++ ? -0.85 : 0.95, 0.05, 0)
          return act.update(t, dt) && t > 1.15
        },
        end: () => act.end?.(),
      }
    },
    () => {
      s.startled(o.noise)
      s.anim.state = 'alert'
      s.anim.gaze.look(o.noise, 'eye')
      return wait(0.62)
    },
    () => {
      s.anim.gaze.look(null)
      return flying(s, () => s.flight.takeOff('ground', perchLanding(o.perch, o.perch.a.clone().lerp(o.perch.b, 0.5), s.loco.pos), null))
    },
    () => {
      s.anim.state = 'normal'
      return wait(0.75)
    },
    () => {
      s.setFluff(0.72)
      return wait(1.1)
    },
    () => {
      s.anim.gaze.look(o.viewer(), 'bill')
      return wait(2.6, () => s.anim.set('headRoll', 0.16))
    },
  )
}

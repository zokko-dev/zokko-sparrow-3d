import { Vector3 } from 'three'
import { GRAVITY } from './SparrowConfig.ts'
import { clamp, lerp, step, wrapAngle } from './math.ts'
import { ballistic, footHeight, footSwing, type SparrowLocomotion } from './SparrowLocomotion.ts'
import { HALF_STANCE, onGround, SOLE, type Anchor } from './SparrowPerch.ts'
import type { Act } from './SparrowActions.ts'
import type { Sparrow } from './Sparrow.ts'

/**
 * Travel by continuous hopping. Each landing dip leads straight into the next push-off, with no return to the standing pose.
 *
 * No direct measurements of sparrows turned up. Scaling a hopping magpie (3.9 hops/s, 1.68 m/s) down for body size
 * gives roughly 5-6 hops/s at around 1 m/s. Hop frequency barely changes with speed, so hop length sets the speed.
 */
export const RUN = {
  /** Below this commanded speed, the bird moves cautiously and stops to check its surroundings after every hop (m/s) */
  slowest: 0.22,
  /** Above this commanded speed, the bird is in a hurry and does not stop to look around (m/s) */
  hurry: 0.9,
  /** Top speed on the ground (m/s). Any faster and the legs cannot reach far enough to link the strides */
  top: 1.1,
  /** Step height the bird can clear on the run, and the height it can jump onto from a standstill with the legs alone (m) */
  up: 0.032,
  leap: 0.105,
  /** Drop height the legs can absorb (m) */
  down: 0.04,
} as const

/** Plan for one stride: position and velocity on leaving the current support, and where the feet land next */
export interface Stride {
  yaw: number
  next: { L: Anchor; R: Anchor }
  /** Center of mass at liftoff and at landing, and the liftoff velocity */
  off: Vector3
  on: Vector3
  v: Vector3
  airTime: number
  /** Time from the feet touching down to leaving the ground */
  contact: number
}

/** Height of the center of mass at liftoff and at landing (from the base of the toes, m) */
const HIGH = 0.0435,
  LOW = 0.0395,
  /** How far the body can move ahead of the feet before liftoff (m). Beyond this the legs do not reach */
  REACH = 0.047
const _m0 = new Vector3(),
  _m1 = new Vector3(),
  _dir = new Vector3(),
  _mid = new Vector3()

/** Contact time, and how far ahead of the center of mass the feet land, both set by speed */
const contactTime = (v: number) => lerp(0.082, 0.06, step(0.25, 1.1, v))
// The hip joints are 17-20 mm behind the center of mass, so the feet reach only a little forward and push far back
const ahead = (v: number) => clamp(v * contactTime(v) * 0.36, 0.004, 0.0145)

/** Floor height at a point offset by f along the heading and by l to the left */
const floorAt = (loco: SparrowLocomotion, yaw: number, p: Vector3, f: number, l = 0) =>
  loco.world.height(p.x + Math.sin(yaw) * f + Math.cos(yaw) * l, p.z + Math.cos(yaw) * f - Math.sin(yaw) * l)

/** Whether both feet, from toe tip to heel, rest on the same surface */
export function level(loco: SparrowLocomotion, yaw: number, p: Vector3): boolean {
  const h = floorAt(loco, yaw, p, 0)
  if (Math.abs(floorAt(loco, yaw, p, 0, HALF_STANCE + 0.003) - floorAt(loco, yaw, p, 0, -HALF_STANCE - 0.003)) > 0.007) return false
  // Sample closely along the length of the toes so a narrow edge is not missed
  for (const f of [-0.008, 0.004, 0.008, 0.012, 0.015]) if (Math.abs(floorAt(loco, yaw, p, f) - h) > 0.005) return false
  return true
}

/** Whether both feet can sit flat at the landing spot, with neither feet nor body touching the corner of a step on the way */
function clear(loco: SparrowLocomotion, s: Stride, from: Vector3, to: Vector3, up: number): boolean {
  const h0 = from.y - SOLE,
    h1 = to.y - SOLE,
    floor = (p: Vector3, f: number, l = 0) => floorAt(loco, s.yaw, p, f, l)
  if (h1 - h0 > up || h0 - h1 > RUN.down || !level(loco, s.yaw, to)) return false
  // After landing, keep the belly off step corners and the bill out of walls. In front of a wall, leave enough room to jump up
  for (let f = 0.02; f <= 0.09; f += 0.005) if (floor(to, f) - h1 > (f < 0.05 ? 0.009 : RUN.up)) return false
  // The outer toe tips and the sides of the body must not enter walls to the left or right
  for (const k of [-1, 1])
    if (Math.max(floor(to, 0, 0.019 * k), floor(to, 0.016, 0.02 * k)) - h1 > 0.009 || floor(to, 0, 0.026 * k) - h1 > RUN.up) return false
  for (let i = 1; i < 16; i++) {
    const u = i / 16,
      m = footSwing(u, true),
      t = u * s.airTime,
      y = s.off.y + s.v.y * t - 0.5 * GRAVITY * t * t,
      foot = footHeight(u, from.y, to.y, y, true) - SOLE
    _mid.lerpVectors(from, to, m)
    for (const l of [-HALF_STANCE, HALF_STANCE]) {
      const f = floor(_mid, 0, l)
      if (foot < f + (f > h0 + 0.004 && u < 0.8 ? 0.002 : -0.0005) || foot < floor(_mid, 0, l * 2) - 0.006) return false
    }
    // Belly, breast, and bill tip
    _mid.copy(s.off).addScaledVector(s.v, t)
    if (
      Math.max(floor(_mid, 0), floor(_mid, 0, 0.02), floor(_mid, 0, -0.02)) > y - 0.02 ||
      floor(_mid, 0.03) > y - 0.012 ||
      Math.max(floor(_mid, 0.06, 0.012), floor(_mid, 0.06, -0.012)) > y + 0.014
    )
      return false
  }
  return true
}

/**
 * Picks the next stride, heading along yaw at speed (m/s).
 * stagger is how far the left foot is placed ahead of the right (m). Even in a two-footed hop, the feet never line up exactly.
 * Hops higher at a step, shifts slightly sideways if only one foot would catch an edge, and hops short if it still cannot get over.
 * Returns null if there is nowhere to hop.
 */
export function planStride(loco: SparrowLocomotion, yaw: number, speed: number, linked: boolean, stagger = 0): Stride | null {
  const base = lerp(0.0085, 0.0105, step(0.3, 1.1, speed))
  for (const short of [1, 0.75, 0.5, 0.28, 1.2])
    for (const side of [0, 0.012, -0.012, 0.024, -0.024])
      for (const rise of [base, base * 1.7, base * 2.6]) {
        const s = attempt(loco, yaw, speed * short, linked, stagger, side, rise, RUN.up)
        if (s) return s
      }
  return null
}
/** Plans a jump from a standstill onto a step, up to the highest the legs alone can reach */
export function planLeap(loco: SparrowLocomotion, yaw: number): Stride | null {
  for (const rise of [0.012, 0.018, 0.025])
    for (let v = 0.3; v < 0.85; v += 0.05)
      for (const side of [0, 0.012, -0.012, 0.024, -0.024]) {
        const s = attempt(loco, yaw, v, false, 0, side, rise, RUN.leap)
        if (s && s.on.y - s.off.y > RUN.up - 0.008) return s
      }
  return null
}
function attempt(
  loco: SparrowLocomotion,
  yaw: number,
  v: number,
  linked: boolean,
  stagger: number,
  side: number,
  rise: number,
  up: number,
): Stride | null {
  const k = loco.scale,
    dir = _dir.set(Math.sin(yaw), 0, Math.cos(yaw)),
    from = loco.middle(_m0),
    to = _m1,
    contact = contactTime(v),
    off = new Vector3()
  if (linked) {
    // Move at the mean of the incoming and outgoing velocities. The slight loss is braking while the feet are ahead of the body
    _mid
      .copy(loco.vel)
      .setY(0)
      .addScaledVector(dir, v)
      .multiplyScalar(0.5 * 0.93 * contact)
    off.copy(loco.pos).add(_mid)
  } else off.copy(from).addScaledVector(dir, Math.min(0.016, v * 0.028))
  off.y = 0
  _mid.copy(from).setY(0)
  off
    .sub(_mid)
    .clampLength(0, REACH * k)
    .add(_mid)
  off.y = from.y + HIGH * k
  const s: Stride = { yaw, next: null!, off, on: new Vector3(), v: new Vector3(), airTime: 0.09, contact }
  // The air time depends on the landing height, so solve it over a few iterations
  for (let i = 0; i < 4; i++) {
    to.copy(off).addScaledVector(dir, v * s.airTime + ahead(v) * k)
    to.x += dir.z * side
    to.z -= dir.x * side
    to.y = loco.world.height(to.x, to.z) + SOLE
    s.on.copy(to).addScaledVector(dir, -ahead(v) * k)
    s.on.y = to.y + LOW * k
    s.airTime = ballistic(s.off, s.on, rise, s.v)
  }
  if (!clear(loco, s, from, to, up)) return null
  const foot = (l: number) => {
    const f = (stagger * l) / 2
    l *= HALF_STANCE
    return onGround(loco.world, to.x + dir.z * l + dir.x * f, to.z - dir.x * l + dir.z * f, yaw)
  }
  s.next = { L: foot(1), R: foot(-1) }
  return s
}

/** How much to turn, and the speed while turning. Sharper turns are slower and are split over several hops */
export function steer(turn: number, speed: number, linked: boolean): { turn: number; speed: number } {
  const most = linked ? lerp(0.95, 0.6, step(0.3, 0.9, speed)) : 1.2,
    now = clamp(turn, -most, most),
    left = Math.abs(turn)
  return { turn: now, speed: speed * lerp(1, 0.3, step(0.35, 1.7, left)) }
}

/** The first stride, pushing off from the standing pose */
export function firstStride(loco: SparrowLocomotion, yaw: number, speed: number): Stride | null {
  const c = steer(wrapAngle(yaw - loco.yaw), speed, false)
  return planStride(loco, loco.yaw + c.turn, Math.min(c.speed, speed * 0.8), false)
}

/** Stretches the neck and flicks the head to look around, usually to both sides. update returns true when done */
export function lookAround({ anim, loco, rng }: Sparrow): { update(dt: number): boolean } {
  const side = rng.sign(),
    first = rng.range(0.03, 0.07),
    glances = [{ at: first, yaw: side * rng.range(0.55, 1.15) }]
  if (rng.next() < 0.72) glances.push({ at: first + rng.range(0.15, 0.24), yaw: -side * rng.range(0.45, 1.05) })
  const rest = glances[glances.length - 1].at + rng.range(0.13, 0.22)
  let clock = 0
  // A leftover gaze target would override the look-around direction
  anim.gaze.look(null)
  return {
    update(dt) {
      clock += dt
      anim.gaze.timer = Math.max(anim.gaze.timer, 0.22)
      const up = step(0, 0.08, clock) * (1 - step(rest - 0.06, rest, clock))
      anim.add('neckY', 3.4 * up)
      anim.add('pitch', 0.07 * up)
      loco.stance.height += 0.0016 * up
      while (glances.length && clock >= glances[0].at) {
        const g = glances.shift()!
        if (anim.gaze.to(g.yaw, rng.range(-0.1, 0.12), rng.range(-0.16, 0.16)) && rng.next() < 0.4) anim.wink()
      }
      return clock >= rest
    },
  }
}

/**
 * Hops along while commanded. Makes about three hops in a row, stops, flicks the head to look around, and hops on.
 * Does not stop when in a hurry. Once want returns null, the action ends at the next landing.
 */
export function runOn(s: Sparrow, want: () => { yaw: number; speed: number } | null): Act {
  const { loco, anim, rng } = s,
    READY = 0.036
  let stage: 'ready' | 'go' | 'look' = 'ready',
    looking: ReturnType<typeof lookAround> | null = null,
    clock = 0,
    speed = 0,
    hops = 0,
    burst = 0,
    rested = false
  /** The command at the start. Even if the input is released before push-off, the first hop still happens */
  let asked = want()
  const plan = (linked: boolean): Stride | null => {
    const w = want() ?? asked
    asked = null
    if (!w) return null
    const hurry = w.speed >= RUN.hurry,
      left = wrapAngle(w.yaw - loco.yaw)
    // Do not rest in the middle of a turn
    if (linked && !hurry && hops >= burst && Math.abs(left) < 0.2) {
      rested = true
      return null
    }
    const c = steer(left, w.speed, linked)
    // Start briskly from the first stride, and ease off only on the last one before stopping
    speed = Math.min(c.speed, linked ? speed + w.speed * 0.26 : w.speed * 0.8)
    if (!hurry && hops === burst - 1) speed *= 0.88
    hops++
    return (
      planStride(loco, loco.yaw + c.turn + rng.range(-0.02, 0.02), speed * rng.range(0.95, 1.05), linked, rng.range(-0.005, 0.005)) ??
      (linked ? null : firstStride(loco, w.yaw, w.speed))
    )
  }
  const ready = () => {
    stage = 'ready'
    clock = hops = 0
    rested = false
    const r = rng.next()
    burst = r < 0.12 ? 2 : r < 0.82 ? 3 : 4
    // Look ahead when setting off
    anim.gaze.to(0, -0.04, 0)
  }
  ready()
  return {
    update(_t, dt) {
      const w = want()
      clock += dt
      anim.gaze.timer = Math.max(anim.gaze.timer, 0.22)
      if (stage === 'look') {
        const done = looking!.update(dt)
        if (!w) return true
        // If the direction changes or the command becomes hurried, stop looking around and move at once
        const now = w.speed >= RUN.hurry || Math.abs(wrapAngle(w.yaw - loco.yaw)) > 0.5
        if (!done && !(now && clock >= 0.08)) return false
        ready()
      }
      if (w) anim.set('headYaw', clamp(wrapAngle(w.yaw - loco.yaw), -1.2, 1.2))
      if (stage === 'ready') {
        const k = step(0, READY, clock)
        loco.stance.height -= 0.0085 * k
        loco.stance.lead += 0.003 * k
        anim.add('pitch', -0.1 * k)
        if (clock < READY) return false
        const first = plan(false)
        if (!first) return true
        stage = 'go'
        loco.stride(first)
        loco.next = () => plan(true)
        return false
      }
      if (loco.mode === 'stand') {
        loco.next = null
        if (!rested || !w) return true
        stage = 'look'
        clock = 0
        looking = lookAround(s)
        return false
      }
      pose(s, clamp(speed / 0.7, 0, 1.4))
      return false
    },
    end() {
      loco.next = null
    },
  }
}

/** Performs a planned stride once from the standing pose */
export function strideOnce(s: Sparrow, plan: Stride): Act {
  let started = false
  return {
    update(t) {
      if (started) return s.loco.mode === 'stand'
      const k = step(0, 0.045, t)
      s.anim.set('headYaw', clamp(wrapAngle(plan.yaw - s.loco.yaw), -1.2, 1.2))
      s.loco.stance.height -= 0.0085 * k
      s.anim.add('pitch', -0.1 * k)
      if (t < 0.045) return false
      started = true
      s.loco.stride(plan)
      return false
    },
  }
}

/** Jumps onto a high step. Crouches deep, then springs up in one go with the legs alone */
export function leapUp(s: Sparrow, plan: Stride): Act {
  const { loco, anim } = s,
    READY = 0.11
  let started = false
  return {
    update(t) {
      anim.gaze.timer = Math.max(anim.gaze.timer, 0.3)
      if (started) {
        // From liftoff until the feet clear the edge, lift the wings slightly for balance
        if (loco.mode === 'air') anim.both('elevation', 0.16)
        return loco.mode === 'stand'
      }
      const k = step(0, READY, t)
      loco.stance.height -= 0.0125 * k
      loco.stance.lead += 0.002 * k
      anim.add('pitch', 0.05 * k)
      anim.set('headYaw', 0)
      anim.set('headPitch', 0.3 * k)
      if (t < READY) return false
      started = true
      loco.stride(plan)
      return false
    },
  }
}

/** Body tilt while running: back low and forward, tail up as the body sinks, and a slight pitch up in the air to match the legs */
function pose({ loco, anim }: Sparrow, k: number): void {
  const u = loco.pushProgress,
    dip = loco.mode === 'push' ? Math.sin(Math.PI * u) : 0
  anim.add('pitch', -0.13 * k - 0.05 * dip + (loco.mode === 'air' ? clamp(loco.vel.y * 0.07, -0.05, 0.05) : 0))
  anim.add('tailPitch', -0.06 * k + clamp(-loco.vel.y * 0.16, -0.1, 0.12))
  anim.add('neckZ', 2.2 * k)
  anim.add('neckY', -1.6 * k)
  anim.effort = Math.min(1, anim.effort + 0.0012)
  for (const n of ['fluffNeck', 'fluffBreast', 'fluffFlank', 'fluffBelly'] as const) anim.add(n, -0.22 * k)
}

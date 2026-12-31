import { Quaternion, Vector3 } from 'three'
import { GRAVITY, MM } from './SparrowConfig.ts'
import { bodyQuat, clamp, lerp, step, wrapAngle } from './math.ts'
import { anchorAt, HALF_STANCE, onGround, onPerch, SOLE, type Anchor } from './SparrowPerch.ts'
import { raw } from './SparrowShape.ts'
import { SIDES, signOf, type Side } from './SparrowSkeleton.ts'
import type { Stride } from './SparrowRun.ts'
import type { Perch, SparrowEvent, SparrowWorld } from './SparrowWorld.ts'

export type Mode = 'stand' | 'push' | 'air' | 'flight'

/** State of a foot. While planted it is fixed to anchor. Once lifted, it moves in body coordinates */
export interface Foot {
  anchor: Anchor
  planted: boolean
  position: Vector3
  quat: Quaternion
  /** Target in body coordinates (m), used in the air or while this foot is raised */
  local: Vector3
  /** Orientation of the foot while raised (body coordinates) */
  aim: Quaternion
  contact: number
  curl: number
  spread: number
  grip: number
}

/** Center of mass when standing, measured up (height) and forward (lead) from the midpoint between the toe bases (m) */
export const STANCE = { height: 0.0375, lead: -0.0048 } as const
/** Foot positions in the air (body coordinates, converted from drawing coordinates in mm): tucked against the belly, and out front and down for landing */
const TUCK = raw(5.8, -20.5, 5).multiplyScalar(MM),
  REACH = raw(8.2, -44, 24).multiplyScalar(MM)

/** Length from the toe base to the claw tip as the foot rolls over the toe tips (m), and the tilt when it leaves the ground */
const TOE = 0.0172,
  TOE_OFF = 0.56

/** Parabola that joins from and to under the same gravity. rise is the height of the apex above the higher end */
export function ballistic(from: Vector3, to: Vector3, rise: number, v: Vector3): number {
  const apex = Math.max(from.y, to.y) + Math.max(rise, 1e-4),
    vy = Math.sqrt(2 * GRAVITY * (apex - from.y)),
    t = vy / GRAVITY + Math.sqrt((2 * (apex - to.y)) / GRAVITY)
  v.subVectors(to, from).divideScalar(t)
  v.y = vy
  return t
}

/** Cubic curve with a set position and velocity at each end. x is position, v is velocity, a is acceleration */
export class Curve {
  readonly p0 = new Vector3()
  readonly v0 = new Vector3()
  readonly p1 = new Vector3()
  readonly v1 = new Vector3()
  T = 1
  at(t: number, x: Vector3, v: Vector3, a: Vector3): void {
    const { p0, v0, p1, v1, T } = this,
      u = clamp(t / T),
      u2 = u * u,
      u3 = u2 * u
    for (const k of ['x', 'y', 'z'] as const) {
      const d = p1[k] - p0[k],
        m0 = v0[k] * T,
        m1 = v1[k] * T
      x[k] = p0[k] + m0 * u + (3 * d - 2 * m0 - m1) * u2 + (m0 + m1 - 2 * d) * u3
      v[k] = (m0 + 2 * (3 * d - 2 * m0 - m1) * u + 3 * (m0 + m1 - 2 * d) * u2) / T
      a[k] = (2 * (3 * d - 2 * m0 - m1) + 6 * (m0 + m1 - 2 * d) * u) / (T * T)
    }
  }
}

/**
 * Ground contact between consecutive hops. Absorbs the incoming velocity and pushes straight back up to the next liftoff velocity.
 * The reaction force is a hump, 0 at touchdown and again at liftoff, so the acceleration joins up with gravity in the air.
 */
export class Stance {
  readonly p0 = new Vector3()
  readonly v0 = new Vector3()
  readonly p1 = new Vector3()
  readonly v1 = new Vector3()
  T = 1
  at(t: number, x: Vector3, v: Vector3, a: Vector3): void {
    const { p0, v0, p1, v1, T } = this,
      w = Math.PI / T
    for (const k of ['x', 'y', 'z'] as const) {
      // Support reaction (per unit mass) = A sin(πt/T) + B sin(2πt/T). The positions and velocities at both ends give A and B
      const g = k === 'y' ? -GRAVITY : 0,
        A = (Math.PI * (v1[k] - v0[k] - g * T)) / (2 * T),
        B = (2 * Math.PI * (p1[k] - p0[k] - (T * (v0[k] + v1[k])) / 2)) / (T * T),
        s1 = Math.sin(w * t),
        s2 = Math.sin(2 * w * t)
      a[k] = g + A * s1 + B * s2
      v[k] = v0[k] + g * t + (A * (1 - Math.cos(w * t))) / w + (B * (1 - Math.cos(2 * w * t))) / (2 * w)
      x[k] = p0[k] + v0[k] * t + 0.5 * g * t * t + (A * (t - s1 / w)) / w + (B * (t - s2 / (2 * w))) / (2 * w)
    }
  }
}

/**
 * Fraction of the way a foot has moved through the air to its next support.
 * Running hops are longer, so the swing uses the whole airtime and stays within the reach of the leg.
 */
export const footSwing = (u: number, running: boolean) => (running ? step(0, 0.98, u) : step(0.02, 0.92, u))
/**
 * Foot height in the air. body is the height of the center of mass, and the higher the body rises, the more the feet are drawn up.
 * When running, the foot rises early on the way up a step to clear the edge, and drops late on the way down.
 */
export function footHeight(u: number, y0: number, y1: number, body: number, running: boolean): number {
  const steep = running ? clamp(Math.abs(y1 - y0) / 0.06) : 0,
    m = !steep ? footSwing(u, running) : y1 > y0 ? step(0, lerp(0.98, 0.5, steep), u) : step(lerp(0, 0.4, steep), 0.98, u)
  return lerp(y0, y1, m) + 4 * u * (1 - u) * (0.0045 + 0.62 * Math.max(0, body - Math.max(y0, y1) - 0.04))
}

export interface HopPlan {
  /** Midpoint of the two feet after landing, and the heading */
  to: Vector3
  yaw: number
  perch: Perch | null
  along: number
  rise: number
  crouch: number
}

const _v = new Vector3(),
  _w = new Vector3(),
  _a = new Vector3(),
  _f = new Vector3(),
  _q = new Quaternion(),
  _t = new Quaternion()

/**
 * Movement of the center of mass and ground contact of the feet. Only this and SparrowFlight move the body. Animation sets the pose only.
 * Liftoff and landing times come from formulas and are not rounded to step or frame boundaries.
 */
export class SparrowLocomotion {
  world: SparrowWorld
  mode: Mode = 'stand'
  time = 0
  readonly pos = new Vector3()
  readonly vel = new Vector3()
  readonly acc = new Vector3()
  yaw = 0
  yawRate = 0
  perch: Perch | null = null
  readonly feet: Record<Side, Foot>
  /** Build factor. Scales the height and fore-aft position, which depend on leg length */
  scale = 1
  /** The standing pose the animation asks for every step: height, fore-aft and sideways center of mass (m), and yaw */
  readonly stance = { height: STANCE.height as number, lead: STANCE.lead as number, side: 0, yaw: 0 }
  /** Largest right after landing, then decays to 0. Used for shock absorption and follow-through */
  impact = 0
  /** Estimated support reaction per unit mass (N/kg). Used for the debug display and muscle activity */
  readonly reaction = new Vector3()
  hop: {
    plan: HopPlan
    start: number
    left: { L: Anchor; R: Anchor }
    from: { L: Anchor; R: Anchor }
    yaw0: number
    running: boolean
  } | null = null
  /** The push-off curve, and the state to enter when it ends */
  private push: Curve | Stance = new Curve()
  private readonly curve = new Curve()
  private readonly stanceCurve = new Stance()
  /** Called at the moment of landing during consecutive hops to get the next stride. Returning null stops the bird there */
  next: (() => Stride | null) | null = null
  private pushStart = 0
  private pushNext: 'air' | 'flight' = 'air'
  private airStart = 0
  private airTime = 0
  private readonly airV = new Vector3()
  private readonly airP = new Vector3()
  private spin: { from: number; to: number; start: number; time: number } | null = null
  readonly emit: (e: SparrowEvent) => void

  constructor(world: SparrowWorld, emit: (e: SparrowEvent) => void) {
    this.world = world
    this.emit = emit
    const foot = (): Foot => ({
      anchor: { perch: null, position: new Vector3(), quat: new Quaternion() },
      planted: true,
      position: new Vector3(),
      quat: new Quaternion(),
      local: TUCK.clone(),
      aim: new Quaternion(),
      contact: 1,
      curl: 0.4,
      spread: 0,
      grip: 0.5,
    })
    this.feet = { L: foot(), R: foot() }
    this.reset(new Vector3(), 0, null)
  }

  /** Stands the bird at the given place */
  reset(at: Vector3, yaw: number, perch: Perch | null, along = 0.5): void {
    this.mode = 'stand'
    this.hop = this.next = null
    this.spin = null
    this.yaw = this.stance.yaw = yaw
    this.yawRate = this.impact = 0
    this.perch = perch
    this.place(perch, at, along, yaw)
    this.vel.set(0, 0, 0)
    this.acc.set(0, 0, 0)
    this.stance.height = STANCE.height
    this.stance.lead = STANCE.lead
    this.stance.side = 0
    this.target(this.pos)
    for (const s of SIDES) {
      const f = this.feet[s]
      f.planted = true
      f.contact = 1
      anchorAt(f.anchor, this.time, f.position)
      f.quat.copy(f.anchor.quat)
    }
  }

  anchors(perch: Perch | null, at: Vector3, along: number, yaw: number): { L: Anchor; R: Anchor } {
    const one = (s: Side): Anchor => {
      const k = signOf(s) * HALF_STANCE
      if (!perch) return onGround(this.world, at.x + Math.cos(yaw) * k, at.z - Math.sin(yaw) * k, yaw)
      _v.subVectors(perch.b, perch.a)
      const len = _v.length(),
        // Side by side along the perch
        dir = (_v.x * Math.cos(yaw) - _v.z * Math.sin(yaw)) / len
      return onPerch(perch, clamp(along + (k * Math.sign(dir || 1)) / len, 0, 1), yaw)
    }
    return { L: one('L'), R: one('R') }
  }
  private place(perch: Perch | null, at: Vector3, along: number, yaw: number): void {
    const a = this.anchors(perch, at, along, yaw)
    this.feet.L.anchor = a.L
    this.feet.R.anchor = a.R
  }

  /** Midpoint of the two feet (current position) */
  middle(out: Vector3): Vector3 {
    anchorAt(this.feet.L.anchor, this.time, out)
    return out.add(anchorAt(this.feet.R.anchor, this.time, _w)).multiplyScalar(0.5)
  }
  /** Where the center of mass is heading while standing */
  private target(out: Vector3): Vector3 {
    const { stance, yaw, scale: k } = this
    this.middle(out)
    out.x += (Math.sin(yaw) * stance.lead + Math.cos(yaw) * stance.side) * k
    out.z += (Math.cos(yaw) * stance.lead - Math.sin(yaw) * stance.side) * k
    out.y += stance.height * k
    return out
  }

  /** Ends the crouch and starts pushing with both legs toward a set end position and velocity, then goes ballistic or into flight */
  startPush(end: Vector3, v: Vector3, next: 'air' | 'flight', shortest = 0.03): number {
    const c = (this.push = this.curve)
    c.p0.copy(this.pos)
    c.v0.copy(this.vel)
    c.p1.copy(end)
    c.v1.copy(v)
    c.T = clamp(
      (2.1 * _v.subVectors(end, this.pos).length()) / Math.max(0.2, v.length() + Math.max(0, this.vel.dot(v) / v.length())),
      shortest,
      0.1,
    )
    this.pushStart = this.time
    this.pushNext = next
    this.mode = 'push'
    return c.T
  }
  get pushProgress() {
    return this.mode === 'push' ? clamp((this.time - this.pushStart) / this.push.T) : 0
  }

  /** Starts a planned hop, pushing off straight from the current crouch */
  leap(plan: HopPlan): void {
    const yaw = plan.yaw,
      next = this.anchors(plan.perch, plan.to, plan.along, yaw),
      from = { L: this.feet.L.anchor, R: this.feet.R.anchor },
      m0 = this.middle(new Vector3()),
      m1 = anchorAt(next.L, this.time, new Vector3())
        .add(anchorAt(next.R, this.time, _w))
        .multiplyScalar(0.5),
      dir = _f.subVectors(m1, m0).setY(0),
      d = dir.length()
    if (d > 1e-4) dir.divideScalar(d)
    else dir.set(Math.sin(yaw), 0, Math.cos(yaw))
    // The legs are fully extended at liftoff and slightly bent at touchdown
    const off = m0.clone().addScaledVector(dir, Math.min(0.012, d * 0.2) + STANCE.lead * 0.5)
    off.y += 0.0455 * this.scale
    const on = m1.clone()
    on.x += Math.sin(yaw) * STANCE.lead - dir.x * Math.min(0.006, d * 0.1)
    on.z += Math.cos(yaw) * STANCE.lead - dir.z * Math.min(0.006, d * 0.1)
    on.y += 0.0415 * this.scale
    const v = new Vector3()
    this.airTime = ballistic(off, on, plan.rise, v)
    this.hop = { plan, start: this.time, left: next, from, yaw0: this.yaw, running: false }
    this.startPush(off, v, 'air')
  }

  /**
   * Starts one stride of consecutive hops. From standing, it pushes off directly. Right after a landing (landed is its time),
   * it carries the dip into the next push-off.
   */
  stride(o: Stride, landed?: number): void {
    const plan: HopPlan = { to: o.on, yaw: o.yaw, perch: null, along: 0.5, rise: 0, crouch: 0 }
    this.hop = {
      plan,
      start: this.time,
      left: o.next,
      from: { L: this.feet.L.anchor, R: this.feet.R.anchor },
      yaw0: this.yaw,
      running: true,
    }
    this.airTime = o.airTime
    if (landed === undefined) {
      this.startPush(o.off, o.v, 'air')
      return
    }
    const c = (this.push = this.stanceCurve)
    c.p0.copy(this.pos)
    c.v0.copy(this.vel)
    c.p1.copy(o.off)
    c.v1.copy(o.v)
    c.T = o.contact
    this.pushStart = landed
    this.pushNext = 'air'
    this.mode = 'push'
    c.at(this.time - landed, this.pos, this.vel, this.acc)
  }

  /** Advances one step. If the state changes partway, the remaining time runs in the next state */
  update(dt: number): void {
    this.time += dt
    this.impact *= Math.exp(-dt / 0.11)
    if (this.mode === 'push') {
      const over = this.time - this.pushStart - this.push.T
      if (over < 0) {
        this.push.at(this.time - this.pushStart, this.pos, this.vel, this.acc)
      } else {
        this.push.at(this.push.T, this.pos, this.vel, this.acc)
        const t0 = this.pushStart + this.push.T
        this.acc.set(0, -GRAVITY, 0)
        if (this.pushNext === 'air') {
          this.mode = 'air'
          this.airStart = t0
          this.airP.copy(this.pos)
          this.airV.copy(this.vel)
          this.emit({ type: 'hop', time: t0, speed: this.vel.length() })
        } else {
          this.mode = 'flight'
          this.pos.addScaledVector(this.vel, over)
          this.emit({ type: 'takeoff', time: t0, speed: this.vel.length() })
          for (const s of SIDES) this.release(s)
          this.perch = null
        }
      }
    }
    if (this.mode === 'air') this.air()
    if (this.mode === 'stand') this.stand(dt)
    if (this.spin) {
      const u = clamp((this.time - this.spin.start) / this.spin.time)
      const y = this.spin.from + wrapAngle(this.spin.to - this.spin.from) * step(0, 1, u)
      this.yawRate = (y - this.yaw) / dt
      this.yaw = y
      if (u >= 1) this.spin = null
    } else if (this.mode === 'stand') {
      // With the feet planted, the body can turn only by a small angle
      const d = wrapAngle(this.stance.yaw - this.yaw) * (1 - Math.exp(-dt * 14))
      this.yaw += d
      this.yawRate = d / dt
    }
    this.reaction.set(0, 0, 0)
    if (this.mode === 'stand' || this.mode === 'push') this.reaction.copy(this.acc).setY(this.acc.y + GRAVITY)
    this.moveFeet(dt)
  }

  /** Position in the air depends only on gravity and the velocity at liftoff */
  private air(): void {
    const t = this.time - this.airStart,
      h = this.hop!
    if (t < this.airTime) {
      this.pos.copy(this.airP).addScaledVector(this.airV, t)
      this.pos.y -= 0.5 * GRAVITY * t * t
      this.vel.copy(this.airV)
      this.vel.y -= GRAVITY * t
      this.acc.set(0, -GRAVITY, 0)
      this.yaw = h.yaw0 + wrapAngle(h.plan.yaw - h.yaw0) * step(0.05, 0.95, t / this.airTime)
      this.stance.yaw = h.plan.yaw
      return
    }
    // Landing. From the position and velocity at the moment of touchdown, the leg springs take over
    this.pos.copy(this.airP).addScaledVector(this.airV, this.airTime)
    this.pos.y -= 0.5 * GRAVITY * this.airTime ** 2
    this.vel.copy(this.airV)
    this.vel.y -= GRAVITY * this.airTime
    const at = this.airStart + this.airTime
    this.land(h.left, h.plan.perch, h.plan.yaw, at)
    this.hop = null
    // During consecutive hops, do not go back to standing. Push off the next stride from the dip
    if (this.next) {
      this.yaw = h.plan.yaw
      const o = this.next()
      if (o) return this.stride(o, at)
    }
    this.late = t - this.airTime
  }
  private late = 0

  /** The feet have touched the support. Keeps the position and switches to the state where the legs absorb the velocity */
  land(anchors: { L: Anchor; R: Anchor }, perch: Perch | null, yaw: number, time: number): void {
    this.mode = 'stand'
    this.perch = perch
    this.stance.yaw = yaw
    for (const s of SIDES) {
      const f = this.feet[s]
      f.anchor = anchors[s]
      f.planted = true
      // At touchdown the foot is at its planned contact point. From then on it bears load and does not move
      anchorAt(f.anchor, this.time, f.position)
      f.quat.copy(f.anchor.quat)
      f.contact = Math.max(f.contact, 0.6)
    }
    this.impact = clamp(this.vel.length() / 0.8, 0.2, 1.6)
    this.emit({ type: 'touchdown', time, speed: this.vel.length() })
  }

  private readonly goal = new Vector3()
  private stand(dt: number): void {
    let t = dt
    if (this.late > 0) {
      t = this.late
      this.late = 0
    }
    this.target(this.goal)
    // Right after landing the body dips softly, then firms up as it settles
    const hot = clamp(this.impact),
      w = lerp(30, 40, hot),
      z = lerp(0.95, 0.62, hot),
      wd = w * Math.sqrt(1 - z * z),
      e = Math.exp(-z * w * t),
      c = Math.cos(wd * t),
      n = Math.sin(wd * t)
    for (const k of ['x', 'y', 'z'] as const) {
      const d = this.pos[k] - this.goal[k],
        v = this.vel[k],
        b = (v + z * w * d) / wd
      this.pos[k] = this.goal[k] + e * (d * c + b * n)
      this.vel[k] = e * (v * c - ((z * w * v + w * w * d) / wd) * n)
      this.acc[k] = (this.vel[k] - v) / Math.max(t, 1e-5)
    }
  }

  /** Lifts the foot off its support and moves it in body coordinates */
  release(s: Side): void {
    const f = this.feet[s]
    if (!f.planted) return
    f.planted = false
    f.aim.identity()
    this.toLocal(f.position, f.local)
  }
  /** Puts a raised foot back on its anchor */
  replant(s: Side): void {
    const f = this.feet[s]
    f.planted = true
  }
  /** Converts a world point to body coordinates. Body tilt differs little between standing and flight, so heading and tilt are enough */
  toLocal(p: Vector3, out: Vector3): Vector3 {
    return out.subVectors(p, this.pos).applyQuaternion(_q.copy(this.bodyQ).invert())
  }
  /** Current body tilt, written by the animation */
  readonly bodyQ = new Quaternion()
  setTilt(pitch: number, roll: number): void {
    bodyQuat(this.yaw, pitch, roll, this.bodyQ)
  }

  /** How far the feet are blended toward their support positions just before landing */
  approach: { anchors: { L: Anchor; R: Anchor }; weight: number } | null = null
  /** Leg posture in the air. 0 = tucked against the belly, 1 = out front and down */
  reach = 0

  private moveFeet(dt: number): void {
    for (const s of SIDES) {
      const f = this.feet[s],
        k = signOf(s)
      if (this.mode === 'push') {
        // The load comes off toward the end of the push, and the hind toe leaves first
        anchorAt(f.anchor, this.time, f.position)
        f.quat.copy(f.anchor.quat)
        if (this.hop?.running) {
          // When running, the heel lifts first and the foot rolls onto the toe tips. The toes stay straight and push to the very end
          const u = this.pushProgress
          f.contact = Math.min(f.contact + dt * 40, Math.max(0.02, 1 - step(0.5, 0.68, u)))
          f.curl = lerp(f.curl, -0.16 * step(0.45, 0.6, u), 0.5)
          this.tip(f, TOE_OFF * step(0.55, 1, u), 1)
        } else {
          f.contact = Math.min(f.contact + dt * 40, 1 - 0.75 * step(0.72, 1, this.pushProgress))
          f.curl = lerp(f.curl, 0.1, 0.3)
        }
        f.spread += ((this.perch ? 0 : 0.25) - f.spread) * (1 - Math.exp(-dt * 18))
        continue
      }
      if (this.mode === 'air' && this.hop) {
        const h = this.hop,
          u = clamp((this.time - this.airStart) / this.airTime),
          m = footSwing(u, h.running)
        anchorAt(h.from[s], this.time, _v)
        anchorAt(h.left[s], this.time, _w)
        f.position.lerpVectors(_v, _w, m)
        // The feet rise with the center of mass and are also drawn up toward the belly
        f.position.y = footHeight(u, _v.y, _w.y, this.pos.y, h.running)
        f.quat.copy(h.from[s].quat).slerp(h.left[s].quat, m)
        f.contact = Math.max(h.running ? 0 : 1 - step(0, 0.16, u), step(0.93, 1, u)) * 0.6
        f.curl =
          0.75 * step(h.running ? 0.16 : 0.08, h.running ? 0.36 : 0.3, u) * (1 - step(0.5, 0.85, u)) -
          (h.running ? 0.16 * (1 - step(0.08, 0.24, u)) : 0)
        f.spread = step(0.6, 0.95, u) * 0.8
        // The trailing foot lets its toes hang, levels out as it swings forward, and lands with the toes slightly raised
        if (h.running)
          this.tip(
            f,
            TOE_OFF * (1 - step(0.22, 0.6, u)) +
              0.4 * step(0, 0.2, u) * (1 - step(0.2, 0.55, u)) -
              0.22 * step(0.5, 0.75, u) * (1 - step(0.8, 1, u)),
            1 - step(0, 0.4, u),
          )
        if (h.running) {
          // Keep the foot within reach of the leg even going down a step. The hips sit slightly behind the center of mass, one on each side
          const back = -0.0175 * this.scale,
            side = 0.0075 * this.scale * k
          _v.set(Math.sin(this.yaw) * back + Math.cos(this.yaw) * side, 0, Math.cos(this.yaw) * back - Math.sin(this.yaw) * side).add(
            this.pos,
          )
          f.position
            .sub(_v)
            .clampLength(0, 0.0565 * this.scale)
            .add(_v)
        }
        continue
      }
      if (this.mode === 'flight') {
        _v.copy(TUCK).lerp(REACH, this.reach).multiplyScalar(this.scale)
        _v.x *= k
        f.local.lerp(_v, 1 - Math.exp(-dt * lerp(16, 30, this.reach)))
        _a.copy(f.local).applyQuaternion(this.bodyQ).add(this.pos)
        _q.copy(this.bodyQ).multiply(bodyQuat(0, lerp(-0.5, 0.35, this.reach), 0, _t))
        f.contact = Math.max(0, f.contact - dt * 26)
        f.curl += (lerp(1.05, 0.05, step(0.2, 0.8, this.reach)) - f.curl) * (1 - Math.exp(-dt * 22))
        f.spread += (step(0.5, 1, this.reach) - f.spread) * (1 - Math.exp(-dt * 26))
        if (this.approach) {
          const a = this.approach
          _a.lerp(anchorAt(a.anchors[s], this.time, _w), a.weight)
          _q.slerp(a.anchors[s].quat, a.weight)
        }
        f.position.copy(_a)
        f.quat.copy(_q)
        continue
      }
      if (f.planted) {
        anchorAt(f.anchor, this.time, _w)
        const d = f.position.distanceTo(_w)
        // A raised foot eases back to its place
        if (d > 0.0004 && f.contact < 0.5) {
          f.position.lerp(_w, 1 - Math.exp(-dt * 26))
          f.quat.slerp(f.anchor.quat, 1 - Math.exp(-dt * 26))
          if (d < 0.003) f.contact = 0.5
        } else {
          f.position.copy(_w)
          f.quat.copy(f.anchor.quat)
          f.contact = Math.min(1, f.contact + dt * 24)
        }
        f.curl *= Math.exp(-dt * 12)
        f.spread += ((this.perch ? 0 : 0.25) - f.spread) * (1 - Math.exp(-dt * 10))
      } else {
        // This foot is raised
        f.contact = Math.max(0, f.contact - dt * 18)
        _a.copy(f.local).applyQuaternion(this.bodyQ).add(this.pos)
        f.position.lerp(_a, 1 - Math.exp(-dt * 34))
        f.quat.slerp(_q.copy(this.bodyQ).multiply(f.aim), 1 - Math.exp(-dt * 20))
      }
    }
  }

  /** Tips the foot forward by angle about the toe tips. onToe is how much the toe tips stay on the ground */
  private tip(f: Foot, angle: number, onToe: number): void {
    const r = TOE * this.scale * onToe
    f.position.add(_a.set(0, Math.sin(angle) * r, (1 - Math.cos(angle)) * r).applyQuaternion(f.quat))
    // Limit the angle so the hanging toe tips do not go into the ground
    if (this.mode === 'air') {
      const room = f.position.y - SOLE - this.world.height(f.position.x, f.position.z)
      angle = Math.min(angle, Math.asin(clamp(room / (TOE * this.scale))))
    }
    f.quat.multiply(_q.setFromAxisAngle(_a.set(1, 0, 0), angle))
  }

  /** Turns the body over time (used together with stepping the feet around) */
  turnTo(yaw: number, time: number): void {
    this.spin = { from: this.yaw, to: yaw, start: this.time, time }
    this.stance.yaw = yaw
  }
  /** Height of the center of mass above the support */
  get clearance() {
    return this.pos.y - this.world.height(this.pos.x, this.pos.z) - SOLE
  }
}

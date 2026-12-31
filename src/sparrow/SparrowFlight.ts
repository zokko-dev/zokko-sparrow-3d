import { Vector3 } from 'three'
import { DIM, GRAVITY } from './SparrowConfig.ts'
import { clamp, lerp, step, wrapAngle, type Rng } from './math.ts'
import { Curve, STANCE, type SparrowLocomotion } from './SparrowLocomotion.ts'
import { blocked, chooseLanding, groundLanding, type Anchor, type Landing } from './SparrowPerch.ts'
import type { Perch } from './SparrowWorld.ts'

export type FlightPhase = 'ready' | 'push' | 'climb' | 'cruise' | 'bound' | 'approach' | 'away'
export type TakeOff = 'ground' | 'startle' | 'perch' | 'drop'

/** Command for free flight, passed in from outside (user control or autonomous behavior) every step */
export interface FlightIntent {
  /** Desired horizontal direction. Zero length means no input */
  direction: Vector3
  climb: number
  boost: boolean
}

/** Limit on the acceleration the bird can produce (multiples of gravity). A starting value chosen from observed short flights */
const LIMIT = 2.7
/** Forward and vertical velocity at the moment of touchdown (m/s) */
const TOUCH = { perch: [0.42, -0.24], ground: [0.5, -0.36] } as const

const _a = new Vector3(),
  _b = new Vector3(),
  _f = new Vector3(),
  _g = new Vector3(0, -GRAVITY, 0)

/**
 * Takeoff, flight, braking and landing.
 * The aerodynamic force is the required acceleration minus gravity, capped at a limit. Flapping strength follows that force.
 */
export class SparrowFlight {
  phase: FlightPhase = 'ready'
  active = false
  target: Landing | null = null
  intent: FlightIntent = { direction: new Vector3(), climb: 0, boost: false }
  /** Time left until landing (seconds). Infinity when not on approach */
  remaining = Infinity
  /** Aerodynamic force (N) and its components (lift, thrust, drag) */
  readonly force = new Vector3()
  readonly lift = new Vector3()
  readonly thrust = new Vector3()
  readonly drag = new Vector3()
  /** Flapping strength 0 to 1, and slowness 0 to 1 (close to 1 around takeoff and landing) */
  power = 0
  slow = 0
  phaseTime = 0
  kind: TakeOff = 'ground'
  /** Time left in free flight. When it runs out, the bird looks for a support */
  free = 0
  /** Whether to use bounding flight */
  bounding = false
  private readonly curve = new Curve()
  private readonly command = new Vector3()
  private readyTime = 0.16
  private readonly launch = new Vector3()
  private boundTime = 0
  private idle = 0
  private level = 0
  private readonly want = new Vector3()
  private waypoint: Vector3 | null = null
  private exclude: Perch | null = null
  retries = 0

  constructor(
    private readonly loco: SparrowLocomotion,
    private readonly rng: Rng,
  ) {}

  /** Takes off from the support. kind sets the length of the preparatory crouch and the direction and magnitude of the launch velocity */
  takeOff(kind: TakeOff, target: Landing | null, direction: Vector3 | null): void {
    const { loco } = this
    this.active = true
    this.phase = 'ready'
    this.phaseTime = 0
    this.kind = kind
    this.target = target
    this.retries = 0
    this.exclude = loco.perch
    this.remaining = Infinity
    this.waypoint = null
    this.bounding = false
    const to = _a.set(Math.sin(loco.yaw), 0, Math.cos(loco.yaw))
    let rise = 0,
      dist = 1
    if (target) {
      to.subVectors(target.point, loco.pos)
      rise = to.y
      dist = Math.hypot(to.x, to.z)
      to.setY(0)
    } else if (direction && direction.lengthSq() > 1e-6) to.copy(direction).setY(0)
    if (to.lengthSq() < 1e-6) to.set(Math.sin(loco.yaw), 0, Math.cos(loco.yaw))
    to.normalize()
    const [ready, speed, base] = { ground: [0.17, 1.45, 56], startle: [0.055, 1.85, 63], perch: [0.13, 1.25, 38], drop: [0.12, 1.0, 12] }[
      kind
    ]
    // The higher the target, the more steeply the bird pushes off
    const up = clamp(base + (target ? (Math.atan2(rise, Math.max(0.1, dist)) * 57.3 - 15) * 0.45 : 0), 5, 76) * (Math.PI / 180)
    this.readyTime = ready
    this.launch
      .copy(to)
      .multiplyScalar(Math.cos(up) * speed)
      .setY(Math.sin(up) * speed)
    loco.stance.yaw = Math.atan2(to.x, to.z)
    this.level = target ? target.point.y + 0.12 : loco.pos.y + 0.5
    if (target && blocked(loco.world, loco.pos, target.point)) {
      const o = loco.world.obstacles.reduce((p, q) => (q.center.distanceTo(loco.pos) < p.center.distanceTo(loco.pos) ? q : p))
      this.waypoint = o.center.clone().setY(o.center.y + o.radius + 0.16)
    }
  }
  /** Sets a landing point in mid-flight and heads for it */
  landAt(l: Landing): void {
    this.target = l
    this.free = 0
    this.retries = 0
    this.waypoint = null
  }
  /** Keeps flying without a landing point */
  roam(seconds: number, bounding = false): void {
    this.target = null
    this.free = seconds
    this.bounding = bounding
    this.idle = 0
  }

  update(dt: number): void {
    if (!this.active) return
    const { loco } = this
    this.phaseTime += dt
    if (this.phase === 'ready') {
      if (this.phaseTime >= this.readyTime) {
        const m = loco.middle(_b)
        // Push along the launch direction until the legs are fully extended
        const n = _f.copy(this.launch).normalize()
        const end = m.clone().addScaledVector(n, 0.041 * loco.scale)
        end.y = Math.max(end.y, m.y + 0.034 * loco.scale)
        loco.startPush(end, this.launch, 'flight', this.kind === 'startle' ? 0.028 : 0.036)
        this.go('push')
      }
      return
    }
    if (this.phase === 'push') {
      if (loco.mode === 'flight') this.go('climb')
      else return
    }
    this.steer(dt)
  }
  private go(p: FlightPhase): void {
    this.phase = p
    this.phaseTime = 0
  }

  /** Position and velocity of the center of mass at the landing point */
  private touchdown(l: Landing, x: Vector3, v: Vector3): void {
    const [f, d] = l.perch ? TOUCH.perch : TOUCH.ground
    const s = Math.sin(l.yaw),
      c = Math.cos(l.yaw)
    if (l.perch) l.perch.offset(this.loco.time + (Number.isFinite(this.remaining) ? this.remaining : 0), x).add(l.point)
    else x.copy(l.point)
    const back = l.perch ? -0.015 : -0.013
    x.x += s * back
    x.z += c * back
    x.y += (STANCE.height + 0.004) * this.loco.scale
    v.set(s * f, d, c * f)
  }

  private steer(dt: number): void {
    const { loco, command } = this,
      { pos, vel } = loco,
      speed = vel.length()
    if (this.phase === 'approach') {
      this.approach(dt)
      return
    }
    const want = this.want
    let ground = loco.world.height(pos.x, pos.z)
    ground = Math.max(ground, loco.world.height(pos.x + vel.x * 0.3, pos.z + vel.z * 0.3))
    const l = this.target
    if (l) {
      const goal = this.waypoint ?? l.point,
        dx = goal.x - pos.x,
        dz = goal.z - pos.z,
        d = Math.hypot(dx, dz)
      if (this.waypoint) {
        if (d < 0.22) this.waypoint = null
      } else {
        // Decide when to start braking from the remaining distance and the speed
        const look = 0.42 + speed * speed * 0.055 + Math.max(0, pos.y - l.point.y) * 0.35
        if ((d < look || (d < 1.15 && speed < 2.4)) && this.phase !== 'away' && this.begin(l)) {
          this.approach(dt)
          return
        }
        if (this.phase === 'away' && this.phaseTime > 0.75 && d > 0.45) this.go('cruise')
      }
      const cruise = clamp(1.5 + d * 1.1, 1.6, 4.6)
      // Come in slightly high on the near side, then descend
      const aim = goal.y + (this.waypoint ? 0.05 : Math.min(0.3, d * 0.1) + 0.05)
      if (this.phase === 'away') want.set(Math.sin(loco.yaw) * 1.9, 0.9, Math.cos(loco.yaw) * 1.9)
      else want.set((dx / Math.max(d, 1e-4)) * cruise, clamp((aim - pos.y) * 2.6, -1.5, 1.7), (dz / Math.max(d, 1e-4)) * cruise)
      this.bounding = this.phase !== 'away' && d > 2.0
      if (this.bounding) this.level = Math.max(aim, l.point.y + 0.1)
    } else {
      const { direction, climb, boost } = this.intent,
        input = direction.lengthSq() > 1e-4
      if (input || climb) this.idle = 0
      else this.idle += dt
      this.free -= dt
      const cruise = boost ? 5.4 : climb < 0 ? 2.6 : 3.4
      if (input) {
        _a.copy(direction).setY(0).normalize()
        // When the input points backward, slow down while turning
        const turn = Math.abs(wrapAngle(Math.atan2(_a.x, _a.z) - Math.atan2(vel.x, vel.z)))
        want.copy(_a).multiplyScalar(cruise * lerp(1, 0.62, step(1.2, 2.6, turn)))
      } else {
        _a.copy(vel).setY(0)
        want
          .copy(_a.lengthSq() > 0.01 ? _a.normalize() : _a.set(Math.sin(loco.yaw), 0, Math.cos(loco.yaw)))
          .multiplyScalar(Math.max(2.4, Math.min(speed, cruise)))
      }
      if (climb) {
        want.y = climb > 0 ? 1.7 : -1.5
        this.level = pos.y + want.y * 0.12
      } else want.y = clamp((this.level - pos.y) * 2.2, -1.2, 1.2)
      // Avoid flying too low. If the input keeps descending, land on the ground ahead
      const low = pos.y - ground
      if (low < 0.28 && climb >= 0) want.y = Math.max(want.y, 0.9)
      if (low < 0.3 && climb < 0) this.landAhead()
      if (this.free <= 0 && this.idle > 0.7) this.seek()
      if (!this.bounding && !climb && !boost && input && this.idle === 0 && this.phaseTime > 1.2 && this.phase === 'cruise')
        this.bounding = true
      const out = Math.hypot(pos.x, pos.z)
      if (out > 11) want.addScaledVector(_a.set(-pos.x / out, 0, -pos.z / out), (out - 11) * 3)
    }
    // Close the wings briefly and coast, only when there is enough speed
    if (this.phase === 'bound') {
      this.ballisticBound(dt, speed)
      return
    }
    if (this.phase === 'climb' && this.phaseTime > 0.24) this.go('cruise')
    if (this.phase === 'cruise' && this.bounding && speed > 2.7 && this.phaseTime > this.boundTime && vel.y > -0.15) {
      const turning = Math.abs(wrapAngle(Math.atan2(want.x, want.z) - Math.atan2(vel.x, vel.z)))
      if (turning < 0.35 && pos.y - ground > 0.3) {
        this.go('bound')
        this.boundTime = this.rng.range(0.15, 0.23)
        this.ballisticBound(dt, speed)
        return
      }
    }
    const gain = this.phase === 'climb' ? 5 : 3.6
    command.subVectors(want, vel).multiplyScalar(gain)
    // The flapping phase of bounding flight regains the height lost with the wings closed
    if (this.bounding && this.phase === 'cruise') command.y += 3.2
    this.integrate(command, dt)
  }

  /** Phase with the wings closed. It starts at the current velocity, and only gravity, drag and a little lift change the path */
  private ballisticBound(dt: number, speed: number): void {
    const { loco } = this
    this.drag.copy(loco.vel).multiplyScalar(-0.0009 * speed)
    this.lift.set(0, 0.1 * DIM.mass * GRAVITY, 0)
    this.thrust.set(0, 0, 0)
    this.force.copy(this.drag).add(this.lift)
    loco.acc.copy(this.force).divideScalar(DIM.mass).add(_g)
    loco.vel.addScaledVector(loco.acc, dt)
    loco.pos.addScaledVector(loco.vel, dt)
    this.power += (0 - this.power) * (1 - Math.exp(-dt * 30))
    this.slow = 0
    if (
      this.phaseTime > this.boundTime ||
      (this.target && Math.hypot(this.target.point.x - loco.pos.x, this.target.point.z - loco.pos.z) < 1.3)
    ) {
      this.go('cruise')
      this.boundTime = this.rng.range(0.28, 0.42)
    }
  }

  /** Limits the required acceleration to the available force, then integrates */
  private integrate(a: Vector3, dt: number): void {
    const { loco } = this
    _a.copy(a).sub(_g)
    const need = _a.length() / GRAVITY
    if (need > LIMIT) _a.multiplyScalar(LIMIT / need)
    loco.acc.copy(_a).add(_g)
    loco.pos.addScaledVector(loco.vel, dt).addScaledVector(loco.acc, 0.5 * dt * dt)
    loco.vel.addScaledVector(loco.acc, dt)
    this.account(dt)
    // The heading follows the direction of travel with a short lag
    const h = Math.hypot(loco.vel.x, loco.vel.z)
    if (h > 0.35) {
      const d = wrapAngle(Math.atan2(loco.vel.x, loco.vel.z) - loco.yaw) * (1 - Math.exp(-dt * 13))
      loco.yaw += d
      loco.yawRate = d / dt
      loco.stance.yaw = loco.yaw
    }
  }

  /** Derives the aerodynamic force from the acceleration and splits it into lift, thrust and drag */
  private account(dt: number): void {
    const { loco } = this,
      m = DIM.mass,
      speed = loco.vel.length()
    this.force.copy(loco.acc).sub(_g).multiplyScalar(m)
    this.drag.copy(loco.vel).multiplyScalar(-0.0016 * speed - 0.0018)
    _b.copy(this.force).sub(this.drag)
    _f.set(loco.vel.x, 0, loco.vel.z)
    if (_f.lengthSq() > 1e-4) _f.normalize()
    else _f.set(Math.sin(loco.yaw), 0, Math.cos(loco.yaw))
    this.thrust.copy(_f).multiplyScalar(_b.dot(_f))
    this.lift.copy(_b).sub(this.thrust)
    const need = _b.length() / (m * GRAVITY),
      slow = 1 - step(1.3, 3.4, speed),
      k = 1 - Math.exp(-dt * 26)
    this.slow += (slow - this.slow) * k
    this.power += (clamp((need - 0.55) / 1.5 + 0.35 * slow, 0.12, 1) - this.power) * k
  }

  /** Starts the approach. If that would take too much acceleration, it does not start and the bird lines up again */
  private begin(l: Landing): boolean {
    const { loco, curve } = this
    if (l.perch && !loco.world.perches.includes(l.perch)) {
      this.lost()
      return false
    }
    const d = loco.pos.distanceTo(l.point)
    let best = 0,
      cost = Infinity
    for (let T = clamp(d / 2.4, 0.2, 0.6); T < 1.6; T *= 1.07) {
      this.remaining = T
      this.touchdown(l, curve.p1, curve.v1)
      const c = this.effort(T)
      // Pick the shortest time that stays within the available force and does not dip below the ground or the perch on the way
      const v = c.peak + 1.2 * T + (c.low < -0.012 ? 9 : 0) + (c.peak > LIMIT ? 4 * (c.peak - LIMIT) : 0)
      if (v < cost) {
        cost = v
        best = T
      }
    }
    if (cost > 7 && this.retries < 3) {
      this.remaining = Infinity
      return false
    }
    this.remaining = best
    this.retries = cost > 7 ? this.retries : 0
    this.go('approach')
    this.landing = this.prepare(l)
    return true
  }
  private prepare(l: Landing): { L: Anchor; R: Anchor } {
    return this.loco.anchors(l.perch, l.point, l.along, l.yaw)
  }
  private landing: { L: Anchor; R: Anchor } | null = null

  /** For the curve that lands in T seconds: peak force (ratio to gravity) and lowest clearance over the support (negative = below it) */
  private effort(T: number): { peak: number; low: number } {
    const { curve, loco } = this,
      l = this.target!
    curve.p0.copy(loco.pos)
    curve.v0.copy(loco.vel)
    curve.T = T
    let peak = 0,
      low = Infinity
    for (let i = 0; i <= 8; i++) {
      curve.at((i / 8) * T, _a, _b, _f)
      peak = Math.max(peak, _f.sub(_g).length() / GRAVITY)
      const floor = l.perch && _a.distanceTo(curve.p1) < 0.16 ? curve.p1.y : loco.world.height(_a.x, _a.z) + 0.034
      low = Math.min(low, _a.y - floor)
    }
    return { peak, low }
  }

  private approach(dt: number): void {
    const { loco, curve } = this,
      l = this.target
    if (!l || (l.perch && !loco.world.perches.includes(l.perch))) {
      this.lost()
      return
    }
    this.touchdown(l, curve.p1, curve.v1)
    if (this.remaining > 0.12) {
      // If the perch moves or the landing point is changed from outside, extend the time or start over while there is still time
      if (this.effort(this.remaining).peak > 3.6) {
        if (this.remaining < 0.45 && this.effort(this.remaining * 1.35).peak > 3.6) {
          this.away()
          return
        }
        this.remaining *= 1.04
      }
    }
    curve.p0.copy(loco.pos)
    curve.v0.copy(loco.vel)
    curve.T = this.remaining
    const t = Math.min(dt, this.remaining)
    curve.at(t, loco.pos, loco.vel, loco.acc)
    this.remaining -= t
    this.account(dt)
    const turn = wrapAngle(l.yaw - loco.yaw),
      d = turn * clamp(dt / Math.max(dt, this.remaining * 0.55))
    loco.yaw += d
    loco.yawRate = d / dt
    // The legs reach forward and down before contact, and the toes meet the support at the last moment
    loco.reach = step(0.26, 0.1, this.remaining)
    loco.approach = { anchors: this.landing!, weight: step(0.11, 0, this.remaining) }
    if (this.remaining <= 1e-6) {
      // Jumping the value by a full turn would make the render interpolation show a wrong heading for an instant
      loco.yaw += wrapAngle(l.yaw - loco.yaw)
      loco.land(this.landing!, l.perch, loco.yaw, loco.time - (dt - t))
      loco.approach = null
      loco.emit({ type: 'land', time: loco.time - (dt - t), speed: loco.vel.length() })
      this.active = false
      this.remaining = Infinity
      this.target = null
      this.slow = 1
    }
  }
  /** Breaks off the approach, moves away and climbs */
  private away(): void {
    this.retries++
    this.remaining = Infinity
    this.loco.approach = null
    this.go('away')
  }
  /** The support is gone. Picks another one nearby, or the ground ahead */
  private lost(): void {
    this.loco.approach = null
    this.remaining = Infinity
    this.go('cruise')
    this.target = null
    this.seek()
  }
  private seek(): void {
    const { loco } = this,
      l = chooseLanding(loco.world, loco.pos, loco.yaw, this.exclude)
    this.exclude = null
    if (l && loco.pos.distanceTo(l.point) < 2.6) this.landAt(l)
    else this.landAhead()
  }
  private landAhead(): void {
    const { loco } = this,
      d = 0.55 + loco.vel.length() * 0.3
    this.landAt(groundLanding(loco.world, loco.pos.x + Math.sin(loco.yaw) * d, loco.pos.z + Math.cos(loco.yaw) * d, loco.yaw))
  }
  get readyProgress() {
    return this.phase === 'ready' ? clamp(this.phaseTime / this.readyTime) : 1
  }
  cancel(): void {
    this.active = false
    this.target = null
    this.remaining = Infinity
    this.loco.approach = null
  }
}

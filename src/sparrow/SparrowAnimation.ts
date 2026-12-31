import { Quaternion, Vector3 } from 'three'
import { DEG } from './SparrowConfig.ts'
import { clamp, lerp, step, wrapAngle, type Rng } from './math.ts'
import type { SparrowFlight } from './SparrowFlight.ts'
import type { SparrowLocomotion } from './SparrowLocomotion.ts'
import { C, CHANNELS, makePose, setFootPos, setFootQuat, type Channel, type Pose } from './SparrowPose.ts'
import { SIDES } from './SparrowSkeleton.ts'

/** Mood. Each value runs from 0 to 1, independent of the others. */
export interface Mood {
  alert: number
  sleepy: number
  rest: number
  curious: number
}
export type StateName = 'normal' | 'curious' | 'alert' | 'rest' | 'sleepy'
export const MOODS: Record<StateName, Mood> = {
  normal: { alert: 0.1, sleepy: 0, rest: 0.1, curious: 0.2 },
  curious: { alert: 0.25, sleepy: 0, rest: 0, curious: 1 },
  alert: { alert: 1, sleepy: 0, rest: 0, curious: 0.3 },
  rest: { alert: 0, sleepy: 0.15, rest: 1, curious: 0 },
  sleepy: { alert: 0, sleepy: 1, rest: 1, curious: 0 },
}

/** How fast each channel approaches its target (1/s). Slow for the heavy parts of the body, fast for the head and bill. */
const RATE: Partial<Record<Channel, number>> = {
  pitch: 17, roll: 20, chest: 16,
  headYaw: 46, headPitch: 42, headRoll: 40, neckX: 26, neckY: 22, neckZ: 22,
  jaw: 95, upper: 60, tongue: 60, throat: 70, lidUpper: 26, lidLower: 26, pupil: 3, breath: 60,
  fluffHead: 7, fluffNeck: 6, fluffBack: 5, fluffBreast: 5, fluffFlank: 5, fluffBelly: 5, fluffRump: 5, fluffThigh: 5,
  ruffle: 16, wet: 4, flutter: 20, flap: 42, stroke: 24, strokeCenter: 20, plane: 16, power: 20, flex: 20,
  tailPitch: 20, tailYaw: 16, tailRoll: 16, tailSpread: 18,
  foldL: 26, foldR: 26, elbowL: 32, elbowR: 32, wristL: 34, wristR: 34, elevationL: 26, elevationR: 26, sweepL: 24, sweepR: 24,
  twistL: 24, twistR: 24, alulaL: 30, alulaR: 30, amplitudeL: 18, amplitudeR: 18,
} // prettier-ignore

/**
 * Head of a sleeping bird. The head joint from the base of the neck (mm, x toward the side the face is turned to) while the head swings
 * around above the shoulder, and once it has come down with the bill in the back feathers. Angles are for a level body.
 */
const TUCK = { over: [0, 19, 7.5], down: [-2.5, 13, 6], yaw: 2.8, pitch: -0.3, roll: 0.1 } as const

const _v = new Vector3(),
  _w = new Vector3(),
  _q = new Quaternion()

/** Gaze. Turns the head quickly, then holds it still the next instant. */
export class Gaze {
  yaw = 0
  pitch = 0
  roll = 0
  /** What to look at. If null, look around. */
  point: Vector3 | null = null
  /** 'eye' = turn the face slightly aside and look with one eye, 'bill' = face the target head-on */
  mode: 'eye' | 'bill' = 'bill'
  side = 1
  /** Seconds until the gaze moves to a new spot */
  timer = 0.5
  hold = false
  private last = 0
  constructor(private readonly rng: Rng) {}

  reset(): void {
    this.point = null
    this.mode = 'bill'
    this.side = 1
    this.yaw = this.pitch = this.roll = this.last = 0
    this.hold = false
    this.timer = 0.6
  }
  look(point: Vector3 | null, mode: 'eye' | 'bill' = 'bill'): void {
    this.point = point ? (this.point ?? new Vector3()).copy(point) : null
    this.mode = mode
    this.side = 0
  }
  /** Sets the gaze directly, as a direction relative to the body */
  to(yaw: number, pitch: number, roll: number): boolean {
    const d = Math.hypot(wrapAngle(yaw - this.yaw), pitch - this.pitch)
    this.yaw = yaw
    this.pitch = pitch
    this.roll = roll
    return d > 0.4
  }
  /** Advances the gaze. Returns true after a large turn (a cue for the nictitating membrane to blink). */
  update(dt: number, head: Vector3, bodyYaw: number, mood: Mood): boolean {
    this.last += dt
    if (this.point) {
      _v.subVectors(this.point, head)
      const flat = Math.hypot(_v.x, _v.z),
        yaw = wrapAngle(Math.atan2(_v.x, _v.z) - bodyYaw),
        pitch = Math.atan2(_v.y, flat)
      if (this.mode === 'bill') return this.settle(clamp(yaw, -1.9, 1.9), clamp(pitch, -1, 0.8), 0)
      // Look with one eye. The eyes are on the sides of the head, so turn the bill about 58° off target, and tilt the head to look down.
      if (!this.side) this.side = Math.abs(yaw) < 0.12 ? this.rng.sign() : -Math.sign(yaw)
      const away = this.side * 58 * DEG
      return this.settle(clamp(yaw + away, -2, 2), pitch * 0.25, clamp(-this.side * pitch * 0.72, -0.8, 0.8))
    }
    if (this.hold) return false
    this.timer -= dt
    if (this.timer > 0) return false
    // The more alert the bird, the more often it looks elsewhere. The more rested, the longer it holds still.
    const r = this.rng,
      calm = lerp(lerp(1.5, 0.55, mood.alert), 3.6, Math.max(mood.rest, mood.sleepy) * 0.85)
    this.timer = calm * r.range(0.35, 1.9)
    // Sometimes make only a tiny adjustment
    if (r.next() < 0.3) return this.to(this.yaw + r.range(-0.18, 0.18), this.pitch + r.range(-0.08, 0.08), this.roll * 0.4)
    const up = r.next() < 0.1,
      wide = lerp(0.75, 1.35, mood.alert)
    return this.to(
      r.range(-wide, wide),
      up ? r.range(0.05, 0.25) : r.range(-0.2, 0.1),
      up ? r.sign() * r.range(0.4, 0.75) : r.range(-0.14, 0.14) + (r.next() < mood.curious * 0.35 ? r.sign() * 0.4 : 0),
    )
  }
  /** Does not chase small movements of the target. Turns again only once the offset has built up. */
  private settle(yaw: number, pitch: number, roll: number): boolean {
    const d = Math.hypot(yaw - this.yaw, pitch - this.pitch)
    if (d < 0.05 && this.last < 0.5) return false
    this.last = 0
    return this.to(yaw, pitch, roll)
  }
}

/** A value with second-order lag. Used for the flex of the feather tips and tail. */
class Spring3 {
  readonly x = new Vector3()
  private readonly v = new Vector3()
  reset(): void {
    this.x.set(0, 0, 0)
    this.v.set(0, 0, 0)
  }
  step(target: Vector3, omega: number, zeta: number, dt: number): void {
    // The step is fixed, so semi-implicit integration is enough
    const n = 2
    for (let i = 0; i < n; i++) {
      const h = dt / n
      this.v.addScaledVector(_w.subVectors(target, this.x), omega * omega * h).multiplyScalar(1 / (1 + 2 * zeta * omega * h))
      this.x.addScaledVector(this.v, h)
    }
  }
}

/** Pose composition. Each step layers the base pose, gaze, actions, breathing and so on in order, then eases toward the target. */
export class SparrowAnimation {
  readonly pose: Pose = makePose()
  readonly previous: Pose = makePose()
  readonly target: Pose = makePose()
  private readonly velocity = new Float64Array(CHANNELS.length)
  private readonly rate = new Float64Array(CHANNELS.length)
  private readonly base = new Float64Array(CHANNELS.length)
  readonly gaze: Gaze
  readonly mood: Mood = { ...MOODS.normal }
  state: StateName = 'normal'
  /** Requested feather fluffing. If null, the mood decides. */
  fluff: number | null = null
  wet = 0
  /** How far the face is tucked into the back feathers (0 to 1), and the side it turns to. An action that raises it also sets tucking */
  tuck = 0
  tuckSide = 1
  tucking = false
  /** Current vocalization: elapsed time, length and strength */
  private voice: { t: number; length: number; strength: number } | null = null
  private blink = -1
  private nextBlink = 2
  private breathPhase = 0
  /** Highest right after exertion. Affects the breathing rate. */
  effort = 0
  private readonly lag = new Spring3()
  private readonly tail = new Spring3()
  private lastYawRate = 0
  private tick = 0

  constructor(private readonly rng: Rng) {
    this.gaze = new Gaze(rng)
    for (const n of CHANNELS) this.base[C[n]] = RATE[n] ?? 0
  }

  set(name: Channel, value: number, rate?: number): void {
    this.target[C[name]] = value
    if (rate !== undefined) this.rate[C[name]] = rate
  }
  add(name: Channel, value: number): void {
    this.target[C[name]] += value
  }
  both(
    name: 'fold' | 'elbow' | 'wrist' | 'elevation' | 'sweep' | 'twist' | 'alula' | 'amplitude' | 'bend',
    value: number,
    rate?: number,
  ): void {
    this.set(`${name}L`, value, rate)
    this.set(`${name}R`, value, rate)
  }
  get(name: Channel): number {
    return this.pose[C[name]]
  }

  /** Writes the base pose for the current mood into the target */
  begin(dt: number, loco: SparrowLocomotion, baseFluff: number): void {
    this.rate.set(this.base)
    const m = this.mood,
      to = MOODS[this.state],
      k = 1 - Math.exp(-dt * (to.alert > m.alert ? 14 : 2.2))
    for (const n of ['alert', 'sleepy', 'rest', 'curious'] as const) m[n] += (to[n] - m[n]) * k
    this.target.fill(0)
    // Once the action stops, gradually release the command that brings the bill to a point
    this.put('reach', this.pose[C.reach] < 0.002 ? 0 : this.pose[C.reach] * Math.exp(-dt * 15))
    const calm = Math.max(m.rest, m.sleepy),
      fluff = this.fluff ?? clamp(baseFluff + calm * 0.45 + this.wet * 0.15) * (1 - m.alert) - m.alert * 0.62,
      puff = clamp(fluff),
      on = loco.perch ? 1 : 0
    this.set('pitch', 0.02 + 0.13 * on + m.alert * 0.27 - puff * 0.04)
    loco.stance.height = 0.0372 + m.alert * 0.0068 - puff * 0.0052 - calm * 0.002
    loco.stance.lead = -0.0048 + (on ? 0.0012 : 0)
    loco.stance.side = 0
    // Neck. Retracted at rest, stretched straight up when alert.
    this.set('neckY', lerp(lerp(16.4, 11.2, puff), 27, m.alert))
    this.set('neckZ', lerp(lerp(6.8, 4.4, puff), 5.0, m.alert))
    this.set('pupil', 0.45 + 0.2 * m.alert)
    const f = fluff
    this.set('fluffHead', f * 0.75)
    this.set('fluffNeck', f)
    this.set('fluffBack', f * 0.8)
    this.set('fluffBreast', f)
    this.set('fluffFlank', f)
    this.set('fluffBelly', f * 1.05)
    this.set('fluffRump', f * 0.7)
    this.set('fluffThigh', f * 0.9)
    this.set('wet', this.wet)
    this.both('fold', 1)
    this.both('amplitude', 1)
    this.set('tailPitch', on ? 0.02 : 0.16 - puff * 0.04)
    this.set('tailSpread', 0.03)
    this.set('stroke', 1.6)
    this.set('flex', 1)
    // The sleepier the bird, the higher the lower eyelid rises
    this.set('lidLower', m.sleepy * 0.42, 5)
    this.set('lidUpper', m.sleepy * 0.2, 5)
  }

  /** Applies the gaze to the head direction. Actions where reach takes priority override this. */
  look(dt: number, loco: SparrowLocomotion, headPos: Vector3): void {
    const big = this.gaze.update(dt, headPos, loco.yaw, this.mood)
    if (big && this.rng.next() < 0.5) this.wink()
    this.set('headYaw', this.gaze.yaw)
    this.set('headPitch', this.gaze.pitch)
    this.set('headRoll', this.gaze.roll)
    // When looking down, push the neck forward instead of burying the chin in the chest
    const low = Math.max(0, -this.gaze.pitch)
    this.add('neckZ', low * 9)
    this.add('neckY', -low * 2.5)
    // Absorb part of the body's vertical motion with the neck, so the head stays steadier while looking
    const bob = clamp((loco.pos.y - this.restHeight) * 1000, -9, 9)
    this.restHeight += (loco.pos.y - this.restHeight) * (1 - Math.exp(-dt * 7))
    if (loco.mode !== 'flight') this.add('neckY', -bob * 0.42)
  }
  private restHeight = 0

  /**
   * Layers the tucked head over the pose. The neck rises, the head turns, and only then does the bill come down onto the back.
   * Once no action holds the head there, it comes out along the same path at the given speed (1/s), so it never cuts through the body.
   */
  tuckHead(dt: number, speed: number): void {
    if (!this.tucking) this.tuck = Math.max(0, this.tuck - dt * speed)
    this.tucking = false
    const q = this.tuck
    if (!q) return
    const { target, pose } = this,
      rise = step(0, 0.35, q),
      turn = step(0.05, 0.75, q),
      down = step(0.55, 1, q),
      pitch = pose[C.pitch],
      joint = (n: 'neckX' | 'neckY' | 'neckZ', i: number, k: number) =>
        this.set(n, lerp(target[C[n]], lerp(TUCK.over[i], TUCK.down[i], down) * k, rise))
    joint('neckX', 0, this.tuckSide)
    joint('neckY', 1, 1)
    joint('neckZ', 2, 1)
    // The back slopes with the body, so the head leans along with it
    this.carryNeck(pitch * down)
    this.set('headYaw', lerp(target[C.headYaw], this.tuckSide * TUCK.yaw, turn))
    this.set('headPitch', lerp(target[C.headPitch], (TUCK.pitch - pitch) * down, turn))
    this.set('headRoll', lerp(target[C.headRoll], this.tuckSide * TUCK.roll * down, turn))
    // A bill target would pull the head through the shoulder while the face still points away from it
    this.put('reach', pose[C.reach] * (1 - turn))
  }

  wink(): void {
    if (this.blink < 0) this.blink = 0
  }
  /** Moves the bill, throat and chest with the voice */
  sing(length: number, strength: number): void {
    this.voice = { t: 0, length, strength }
  }
  get singing() {
    return this.voice !== null
  }

  /** Pose in flight and just after landing */
  fly(flight: SparrowFlight, loco: SparrowLocomotion, sinceLand: number): void {
    const { power, slow, remaining } = flight
    if (loco.mode === 'flight') {
      const bound = flight.phase === 'bound',
        flare = step(0.34, 0.1, remaining),
        speed = loco.vel.length()
      // Body pitch. Closer to level when fast, more upright when slow.
      const cruise = lerp(-0.44, 0.2, slow) + clamp(loco.vel.y * 0.09, -0.16, 0.22) * (1 - slow * 0.5)
      // When descending to the ground, raise the body less than for a perch so the tail does not hit the floor
      this.set('pitch', lerp(cruise, flight.target && !flight.target.perch ? 0.24 : 0.5, flare))
      // Bank toward the inside of a turn, based on the lateral acceleration
      const side = loco.acc.x * Math.cos(loco.yaw) - loco.acc.z * Math.sin(loco.yaw),
        roll = clamp(Math.atan2(-side, 9.81 + loco.acc.y * 0.4) * 0.95, -1.15, 1.15) * (1 - flare)
      this.set('roll', roll, 13)
      this.neckWithBody(this.pose[C.pitch], 0.85)
      this.set('headRoll', roll * 0.18)
      this.set('flap', bound ? 0 : 1, bound ? 34 : 60)
      this.set('stroke', lerp(1.45, 2.55, power))
      this.set('strokeCenter', lerp(0.1, 0.2, slow))
      this.set('plane', lerp(0.12, 0.62, slow) + 0.3 * flare)
      this.set('power', power)
      this.set('flex', lerp(1, 0.86, slow))
      // Beat the outer wing with a larger amplitude
      this.set('amplitudeL', 1 + clamp(roll, -1, 1) * 0.16)
      this.set('amplitudeR', 1 - clamp(roll, -1, 1) * 0.16)
      this.set('twistL', -roll * 0.1)
      this.set('twistR', roll * 0.1)
      this.both('alula', step(0.45, 0.9, slow) * (0.35 + 0.65 * flare))
      if (bound) {
        this.both('fold', 0.94)
        this.both('elbow', 0.06)
        this.both('wrist', 0.05)
      }
      this.set('tailSpread', bound ? 0.02 : lerp(0.06, 0.4, slow) + 0.22 * Math.min(1, Math.abs(roll)) + 0.75 * flare, 20)
      this.set('tailPitch', lerp(0.02, -0.22, slow) - 0.5 * flare)
      this.set('tailRoll', -roll * 0.45)
      this.set('tailYaw', clamp(loco.yawRate * 0.05, -0.3, 0.3))
      this.set('flutter', bound ? 0.2 : clamp(speed * 0.12 + power * 0.3), 10)
      for (const n of ['fluffHead', 'fluffNeck', 'fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffRump'] as const)
        this.set(n, -0.55, 14)
      this.effort = Math.min(1, this.effort + 0.004)
      return
    }
    if (flight.active) {
      // Just before takeoff. Sleek the feathers and raise the wings during the crouch.
      const r = flight.readyProgress,
        startle = flight.kind === 'startle'
      loco.stance.height -= (startle ? 0.006 : 0.0115) * step(0, 0.8, r)
      loco.stance.lead += (flight.kind === 'drop' ? 0.007 : 0.004) * step(0.1, 0.9, r)
      this.set('pitch', lerp(this.target[C.pitch], flight.kind === 'drop' ? -0.35 : -0.12, step(0.1, 0.9, r)), 24)
      for (const n of ['fluffNeck', 'fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly'] as const) this.set(n, -0.6, 20)
      this.neckWithBody(this.pose[C.pitch], 0.7)
      const open = step(startle ? 0.1 : 0.55, 1, r)
      if (open > 0) {
        this.set('flap', open, 75)
        this.set('power', 1, 60)
        this.set('stroke', 2.5, 60)
        this.set('strokeCenter', 0.2, 60)
        this.set('plane', flight.kind === 'drop' ? 0.2 : 0.42, 40)
        this.set('tailSpread', 0.35 * open)
      }
      if (loco.mode === 'push') this.set('pitch', 0.12, 30)
      return
    }
    if (sinceLand < 1.6) {
      // After landing. Flap lightly for balance, stack the flight feathers, and tuck the wings against the sides.
      const t = sinceLand,
        still = 1 - step(0.03, 0.2, t)
      this.set('flap', still, 26)
      this.set('stroke', lerp(1.0, 1.7, still), 30)
      this.set('plane', 0.6)
      // On the ground, raise the stroke center so the wingtips do not hit the floor during these small flaps
      this.set('strokeCenter', loco.perch ? 0 : 0.22)
      this.set('power', still * 0.7)
      this.both('fold', step(0.12, 0.5, t), 22)
      this.both('elbow', 0.75 * (1 - step(0.1, 0.36, t)), 24)
      this.both('wrist', 0.8 * (1 - step(0.14, 0.44, t)), 24)
      this.both(
        'elevation',
        (loco.perch ? 0.35 : 0.5) * (1 - step(0.2, 0.56, t)) + 0.05 * step(0.4, 0.55, t) * (1 - step(0.62, 0.85, t)),
        20,
      )
      this.set('tailSpread', 0.95 * (1 - step(0.12, 0.62, t)) + 0.03, 16)
      this.set('tailPitch', lerp(-0.34, this.target[C.tailPitch], step(0.05, 0.5, t)), 16)
      this.add('pitch', 0.16 * (1 - step(0.05, 0.45, t)))
      // The breast and flank feathers settle last
      const settle = step(0.45, 0.75, t) * (1 - step(1.0, 1.6, t))
      for (const n of ['fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffNeck'] as const) this.add(n, 0.34 * settle)
      this.set('ruffle', 0.16 * settle)
    }
  }
  /** Moves the neck forward of the body to match the body pitch */
  neckWithBody(pitch: number, k: number): void {
    const a = pitch * k,
      y = 17.5,
      z = 8.5
    this.set('neckY', y * Math.cos(a) + z * Math.sin(a))
    this.set('neckZ', z * Math.cos(a) - y * Math.sin(a))
  }
  /** Turns the neck target along with the body pitch, so the head keeps its place on the chest as the body tips over */
  carryNeck(pitch: number, rate?: number): void {
    const y = this.target[C.neckY],
      z = this.target[C.neckZ]
    this.set('neckY', y * Math.cos(pitch) + z * Math.sin(pitch), rate)
    this.set('neckZ', z * Math.cos(pitch) - y * Math.sin(pitch), rate)
  }

  /** Breathing, nictitating membrane, vocalization, and follow-through of the feather tips. These continue during every action. */
  layers(dt: number, loco: SparrowLocomotion, dynamicsEvery: number): void {
    const m = this.mood
    this.effort *= Math.exp(-dt / 9)
    const hz = lerp(lerp(1.7, 1.05, Math.max(m.rest * 0.6, m.sleepy)), 3.8, Math.max(this.effort, m.alert * 0.35))
    this.breathPhase = (this.breathPhase + hz * dt) % 1
    // Inhaling is shorter, exhaling longer
    const b = this.breathPhase < 0.42 ? step(0, 0.42, this.breathPhase) : 1 - step(0.42, 1, this.breathPhase)
    let breath = (b * 2 - 1) * lerp(0.55, 1.1, this.effort)
    if (this.voice) {
      const v = this.voice
      v.t += dt
      const e = Math.sin(Math.PI * clamp(v.t / v.length)) * v.strength
      this.set('jaw', Math.max(this.target[C.jaw], 0.3 * e), 160)
      this.set('upper', e, 120)
      this.set('throat', e, 120)
      this.add('fluffNeck', 0.12 * e)
      breath = lerp(breath, -1.3, e)
      if (v.t >= v.length) this.voice = null
    }
    this.set('breath', breath)
    this.nextBlink -= dt
    if (this.nextBlink <= 0) {
      this.wink()
      this.nextBlink = this.rng.range(1.8, 6.5)
    }
    let nict = 0
    if (this.blink >= 0) {
      this.blink += dt
      nict = Math.sin(Math.PI * clamp(this.blink / 0.095))
      if (this.blink >= 0.095) this.blink = -1
    }
    this.target[C.nict] = this.pose[C.nict] = nict
    // Lag of the feather tips and tail. Convert the body's acceleration to body coordinates and feed it to the springs.
    if (this.tick++ % dynamicsEvery === 0) {
      const h = dt * dynamicsEvery
      _v.copy(loco.acc)
      if (loco.mode === 'air' || loco.mode === 'flight') _v.multiplyScalar(0.35)
      _v.applyQuaternion(_q.copy(loco.bodyQ).invert()).clampLength(0, 60)
      const spin = clamp((loco.yawRate - this.lastYawRate) / h, -400, 400) * 0.02
      this.lastYawRate = loco.yawRate
      this.lag.step(_w.copy(_v).multiplyScalar(-0.022), 52, 0.32, h)
      this.tail.step(_v.set(-spin * 0.16 - loco.yawRate * 0.09, -_v.y * 0.075, 0), 74, 0.24, h)
    }
    const l = this.lag.x,
      t = this.tail.x
    this.put('lagX', clamp(l.x, -1.4, 1.4))
    this.put('lagY', clamp(l.y, -1.4, 1.4))
    this.put('lagZ', clamp(l.z, -1.4, 1.4))
    this.put('tailBendUp', clamp(t.y, -9, 9))
    this.put('tailBendSide', clamp(t.x, -9, 9))
  }
  /** Writes directly to the pose, bypassing the smoothing */
  put(name: Channel, v: number): void {
    this.pose[C[name]] = this.target[C[name]] = v
  }

  /** Eases toward the target and writes the body and foot positions */
  finish(dt: number, loco: SparrowLocomotion, heave: number): void {
    const { pose, target, velocity, rate } = this
    for (let i = 0; i < pose.length; i++) {
      const w = rate[i]
      if (!w) continue
      if (!Number.isFinite(w)) {
        velocity[i] = (target[i] - pose[i]) / dt
        pose[i] = target[i]
        continue
      }
      const d = pose[i] - target[i],
        e = Math.exp(-w * dt),
        c = velocity[i] + w * d
      pose[i] = target[i] + (d + c * dt) * e
      velocity[i] = (velocity[i] - c * w * dt) * e
    }
    this.clearTail(loco)
    pose[C.x] = loco.pos.x
    pose[C.y] = loco.pos.y + heave
    pose[C.z] = loco.pos.z
    pose[C.yaw] = loco.yaw
    for (const s of SIDES) {
      const f = loco.feet[s]
      setFootPos(pose, s, f.position)
      setFootQuat(pose, s, f.quat)
      pose[C[`contact${s}`]] = f.contact
      pose[C[`curl${s}`]] = f.curl
      pose[C[`spread${s}`]] = f.spread
      pose[C[`grip${s}`]] = f.grip
    }
  }
  /**
   * Raises the tail so its tip does not stab into the floor.
   * Works out the angle at which the feather tips touch the floor from the tail base height and body pitch, and keeps the tail above it.
   */
  private clearTail(loco: SparrowLocomotion): void {
    const { pose } = this,
      p = pose[C.pitch],
      k = loco.scale,
      // Tail base relative to the center of mass, and tail length (m)
      up = (-0.0113 * Math.cos(p) - 0.04 * Math.sin(p)) * k,
      back = (0.04 * Math.cos(p) - 0.0113 * Math.sin(p)) * k,
      long = 0.0592 * k,
      reach = back + long * 0.8,
      floor = loco.world.height(loco.pos.x - Math.sin(loco.yaw) * reach, loco.pos.z - Math.cos(loco.yaw) * reach),
      room = loco.pos.y + up - floor - 0.0036 - Math.max(0, -pose[C.tailBendUp]) * 0.0011
    if (room > long) return
    // In the bind pose, the tail points 33° below horizontal
    const least = 0.577 + p - Math.asin(clamp(room / long, -0.5, 1))
    if (pose[C.tailPitch] < least) pose[C.tailPitch] = Math.min(least, 1.25)
  }

  /** Returns to the initial state */
  reset(wet: number): void {
    this.pose.set(makePose())
    this.state = 'normal'
    Object.assign(this.mood, MOODS.normal)
    this.fluff = null
    this.wet = wet
    this.effort = this.tick = this.lastYawRate = this.restHeight = 0
    this.voice = null
    this.tuck = 0
    this.tuckSide = 1
    this.tucking = false
    this.gaze.reset()
    this.snap()
  }
  /** Makes the settled pose the starting point, and resets the phase of periodic motion to match */
  snap(): void {
    this.velocity.fill(0)
    this.previous.set(this.pose)
    this.gaze.reset()
    this.lag.reset()
    this.tail.reset()
    this.blink = -1
    this.nextBlink = 2
    this.breathPhase = 0
  }
}

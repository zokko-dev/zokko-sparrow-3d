import { type Object3D, Vector3, type WebGLRenderer } from 'three'
import { ACTIONS, chain, flying, hopNear, hopBy, wait, type Act, type ActionName } from './SparrowActions.ts'
import { SparrowAnimation, type StateName } from './SparrowAnimation.ts'
import { SparrowBehavior } from './SparrowBehavior.ts'
import { MM, PLUMAGE, QUALITY, STEP, type Plumage, type PlumageName, type Quality } from './SparrowConfig.ts'
import { SparrowFlight, type TakeOff } from './SparrowFlight.ts'
import { SparrowLocomotion } from './SparrowLocomotion.ts'
import { clamp, lerp, Rng, step, wrapAngle } from './math.ts'
import { SparrowModel } from './SparrowModel.ts'
import { BILL_HOLD } from './SparrowParts.ts'
import { groundLanding, perchLanding, PerchSupport, type Landing } from './SparrowPerch.ts'
import { C, makePose, mixPose, type Channel } from './SparrowPose.ts'
import { SparrowPosture } from './SparrowPosture.ts'
import { firstStride, leapUp, level, lookAround, planLeap, planStride, RUN, runOn, strideOnce } from './SparrowRun.ts'
import { flatWorld, type Perch, type Seed, type SparrowEvent, type SparrowWorld, type Zone } from './SparrowWorld.ts'

export interface SparrowOptions {
  world?: SparrowWorld
  quality?: Quality
  plumage?: PlumageName | Partial<Plumage>
  seed?: number
  position?: Vector3
  yaw?: number
  autonomous?: boolean
}
/** Actions that can take over directly in mid-flight */
const AIR = new Set<ActionName>([
  'TakeOffGround',
  'TakeOffPerch',
  'EscapeFlight',
  'ShortFlight',
  'ClimbFlight',
  'FlapFlight',
  'BoundFlight',
  'BankLeft',
  'BankRight',
  'Approach',
  'Flare',
  'LandGround',
  'LandPerch',
])

/**
 * A single sparrow, independent of the screen, keyboard and camera.
 * Add object to the scene and call update every frame with the elapsed time in seconds. Lengths are in m, speeds in m/s.
 */
export class Sparrow {
  readonly model: SparrowModel
  readonly posture: SparrowPosture
  readonly loco: SparrowLocomotion
  readonly flight: SparrowFlight
  readonly anim: SparrowAnimation
  readonly behavior: SparrowBehavior
  readonly rng: Rng
  world: SparrowWorld
  time = 0
  /** The seed held in the bill, and how far it has rolled inside the bill (-1 to 1) */
  held: Seed | null = null
  roll = 0
  wake = false
  sinceLand = 1e9
  current: ActionName | 'move' | 'script' | null = null
  /** Wingbeat phase set from outside. null means automatic */
  phaseOverride: number | null = null
  /** Pose channels set from outside for inspection. They change only the drawn pose, not the motion simulation */
  readonly overrides: Partial<Record<Channel, number>> = {}
  /** Crouch shared by hopping and taking off, held before the bird picks one (0 to 1) */
  brace = 0
  private act: Act | null = null
  private actTime = 0
  private pending: { name: ActionName | 'move' | 'script'; make: () => Act } | null = null
  private readonly listeners = new Set<(e: SparrowEvent) => void>()
  private rest = 0
  private readonly shown = makePose()
  private readonly support: { L: PerchSupport; R: PerchSupport }
  private readonly moving = { direction: new Vector3(), speed: 0, climb: 0 }
  private seedId = 1e6
  private readonly start: { position: Vector3; yaw: number; seed: number }

  constructor(o: SparrowOptions = {}) {
    this.world = o.world ?? flatWorld()
    const plumage = typeof o.plumage === 'string' ? PLUMAGE[o.plumage] : { ...PLUMAGE.adultSpring, ...o.plumage }
    this.model = new SparrowModel(o.quality ?? 'high', plumage)
    this.posture = new SparrowPosture(this.model)
    this.start = { position: o.position?.clone() ?? new Vector3(), yaw: o.yaw ?? 0, seed: o.seed ?? 1 }
    this.rng = new Rng(this.start.seed)
    this.loco = new SparrowLocomotion(this.world, (e) => this.emit(e))
    this.flight = new SparrowFlight(this.loco, this.rng)
    this.anim = new SparrowAnimation(this.rng)
    this.behavior = new SparrowBehavior(this)
    this.behavior.enabled = o.autonomous ?? false
    this.support = { L: new PerchSupport(this.world), R: new PerchSupport(this.world) }
    this.reset()
  }

  /** The object to add to the scene */
  get object(): Object3D {
    return this.model.group
  }
  /** Call once before the first draw to prepare the feather textures */
  prepare(renderer: WebGLRenderer): void {
    this.model.prepare(renderer)
  }
  on(f: (e: SparrowEvent) => void): () => void {
    this.listeners.add(f)
    return () => this.listeners.delete(f)
  }
  emit(e: SparrowEvent): void {
    for (const f of this.listeners) f(e)
  }

  /** Returns to the same initial conditions. Pass a seed for the random numbers to replay the same behavior from there */
  reset(o: { position?: Vector3; yaw?: number; seed?: number; perch?: Perch } = {}): void {
    this.act?.end?.()
    this.act = this.pending = null
    this.current = null
    this.rng.state = o.seed ?? this.start.seed
    this.time = this.rest = this.roll = 0
    this.held = null
    this.wake = false
    this.sinceLand = 1e9
    this.moving.direction.set(0, 0, 0)
    this.moving.climb = this.brace = this.perchHops = 0
    this.flight.cancel()
    this.flight.intent.direction.set(0, 0, 0)
    this.flight.intent.climb = 0
    this.loco.world = this.world
    this.loco.time = 0
    this.loco.scale = this.model.plumage.build
    this.loco.reset(o.position ?? this.start.position, o.yaw ?? this.start.yaw, o.perch ?? null)
    this.behavior.reset()
    const a = this.anim
    a.reset(this.model.plumage.wet)
    // Let the bird settle into its standing pose before showing it
    const on = this.behavior.enabled
    this.behavior.enabled = false
    for (let i = 0; i < 90; i++) this.tick(STEP)
    this.behavior.enabled = on
    this.rng.state = o.seed ?? this.start.seed
    this.time = 0
    a.snap()
    this.manual = false
    this.solve(1)
  }

  // ---- Controls called from outside ----

  /**
   * Direction and speed of travel (m/s). A zero-length direction stops the bird.
   * On the ground it alternates about three hops with a look around. Below 0.22 m/s it stops after every hop, and at 0.9 m/s or more
   * it is in a hurry and runs without stopping (capped at 1.1 m/s). In the air this sets the course, and 0.9 m/s or more adds speed.
   */
  move(direction: Vector3, speed = 0.35, climb = 0): void {
    this.moving.direction.copy(direction).setY(0)
    this.moving.speed = speed
    this.moving.climb = climb
  }
  hop(target?: Vector3): void {
    if (!target) this.play('Hop')
    else this.run('move', () => hopNear(this, () => target, 0.004))
  }
  lookAt(target: Vector3 | null, mode: 'eye' | 'bill' = 'eye'): void {
    this.anim.gaze.look(target, mode)
  }
  peck(seed?: Seed): void {
    if (!seed) this.play('Peck')
    else {
      // Treat the given seed as the nearest one
      this.favorite = seed
      this.play('Peck')
    }
  }
  private favorite: Seed | null = null
  chirp(): void {
    this.anim.sing(0.13, 1)
    this.emit({ type: 'chirp', time: this.time })
  }
  alarm(): void {
    this.anim.sing(0.15, 0.75)
    this.emit({ type: 'alarm', time: this.time })
  }
  takeOff(direction?: Vector3): void {
    const d = direction?.clone() ?? null
    this.run('script', () =>
      flying(this, () => {
        this.flight.takeOff(this.loco.perch ? 'perch' : 'ground', null, d)
        this.flight.free = 1.2
      }),
    )
  }
  flyTo(target: Vector3 | Perch, kind?: TakeOff): void {
    this.run('ShortFlight', () =>
      flying(this, () => {
        const l = this.landing(target)
        if (this.loco.mode === 'flight') this.flight.landAt(l)
        else this.flight.takeOff(kind ?? (this.loco.perch ? (l.point.y < this.loco.pos.y - 0.15 ? 'drop' : 'perch') : 'ground'), l, null)
      }),
    )
  }
  landOn(perch: Perch): void {
    this.flyTo(perch)
  }
  private landing(target: Vector3 | Perch): Landing {
    const from = this.loco.pos
    if (!(target instanceof Vector3)) return perchLanding(target, from, from)
    // A point right next to a perch means landing on that perch
    let best: Perch | null = null,
      d = 0.07
    for (const p of this.world.perches) {
      const l = perchLanding(p, target, from).point.distanceTo(target)
      if (l < d) {
        d = l
        best = p
      }
    }
    return best
      ? perchLanding(best, target, from)
      : groundLanding(this.world, target.x, target.z, Math.atan2(target.x - from.x, target.z - from.z))
  }
  preen(part: 'chest' | 'wing' = 'chest'): void {
    this.play(part === 'wing' ? 'PreenWing' : 'PreenChest')
  }
  /** Feather fluff, from -1 (pressed flat) to 1 (fully fluffed). null leaves it to the bird's mood */
  setFluff(v: number | null): void {
    this.anim.fluff = v
  }
  setState(s: StateName): void {
    this.anim.state = s
  }
  setPlumage(p: PlumageName | Partial<Plumage>): void {
    const v = typeof p === 'string' ? PLUMAGE[p] : p
    this.model.setPlumage(v)
    if (v.wet !== undefined) this.anim.wet = v.wet
  }
  setQuality(q: Quality): void {
    this.model.setQuality(q)
  }
  /**
   * Picks the level of detail from the body's height on screen (pixels), never finer than the chosen quality.
   * A 25% margin at each threshold keeps it from flipping back and forth.
   */
  setScreenHeight(pixels: number): void {
    const { detail, quality } = this.model,
      now = LEVELS.indexOf(detail),
      top = LEVELS.indexOf(quality)
    let next = now
    while (next < LEVELS.length - 1 && pixels < LIMITS[next] / 1.25) next++
    while (next > 0 && pixels > LIMITS[next - 1] * 1.0) next--
    next = Math.max(next, top)
    if (next !== now) this.model.setDetail(LEVELS[next])
  }
  /**
   * Whether the bird is on screen. While false, only position, contacts, phase and behavior advance, and the bones are not posed.
   * When the bird comes back on screen, the pose is solved from the current state, so the feathers and pose do not jump.
   */
  visible = true
  sleep(): void {
    this.play('Sleep')
  }
  wakeUp(): void {
    if (this.current === 'Sleep' || this.current === 'Doze') this.wake = true
    this.run('WakeUp', () => ACTIONS.WakeUp.make(this))
  }
  /** Tells the bird about a noise nearby */
  startled(point: Vector3, loud = 1): void {
    if (this.current === 'script') this.anim.gaze.look(point, 'eye')
    else this.behavior.hear(point, loud)
  }
  get busy() {
    return this.act !== null || this.pending !== null || this.loco.mode !== 'stand' || this.flight.active
  }

  /** Starts an action. If the bird is in the wrong place, short actions get it ready first. Returns false if it cannot start */
  play(name: ActionName): boolean {
    const spec = ACTIONS[name],
      zone = name === 'WaterBathe' ? 'water' : name === 'DustBathe' ? 'dust' : null,
      place = zone ? this.zoneNear(zone, 4) : null
    // Do not start a bath with no water or dust nearby
    if (zone && !place) return false
    this.run(name, () => {
      const steps: (() => Act)[] = [],
        ground = !this.loco.perch
      if (spec.where === 'ground' && !ground) steps.push(() => ACTIONS.LandGround.make(this))
      if (spec.where === 'perch' && ground && this.world.perches.length) steps.push(() => ACTIONS.LandPerch.make(this))
      if (place) {
        const d = Math.hypot(place.center.x - this.loco.pos.x, place.center.z - this.loco.pos.z)
        if (d > 0.5 || !ground)
          steps.push(() =>
            flying(this, () => {
              const p = this.loco.pos,
                yaw = Math.atan2(place.center.x - p.x, place.center.z - p.z),
                back = place.radius + 0.06
              this.flight.takeOff(
                this.loco.perch ? 'perch' : 'ground',
                groundLanding(this.world, place.center.x - Math.sin(yaw) * back, place.center.z - Math.cos(yaw) * back, yaw),
                null,
              )
            }),
          )
        steps.push(
          () => hopNear(this, () => place.center, 0.002),
          () => wait(0.25),
        )
      }
      steps.push(() => spec.make(this))
      return steps.length > 1 ? chain(...steps) : steps[0]()
    })
    return true
  }
  /** Runs a prepared sequence of actions, such as the opening scene */
  script(make: () => Act): void {
    this.run('script', make)
  }
  /** Stops the current action. The pose eases back from wherever it is */
  stop(): void {
    this.act?.end?.()
    this.dropSeed()
    this.act = this.pending = null
    this.current = null
    for (const s of ['L', 'R'] as const) if (this.loco.mode === 'stand') this.loco.replant(s)
  }
  private run(name: ActionName | 'move' | 'script', make: () => Act): void {
    this.pending = { name, make }
  }
  private launch(): void {
    const p = this.pending
    if (!p) return
    // Mid-hop, wait for the landing before moving on. In flight, only flight actions take over directly
    if (this.loco.mode === 'push' || this.loco.mode === 'air') return
    const air = this.loco.mode === 'flight' || this.flight.active
    if (air && !(p.name === 'script' || AIR.has(p.name as ActionName))) {
      if (this.loco.mode === 'flight' && !this.flight.target) this.flight.free = Math.min(this.flight.free, 0)
      return
    }
    if (air && this.loco.mode !== 'flight') return
    this.pending = null
    this.act?.end?.()
    this.act = null
    // If pecking is cut short, do not leave the held seed hanging in the air
    if (this.held && p.name !== 'HandleSeed') this.dropSeed()
    if (p.name === 'script') this.anim.fluff = null
    this.act = p.make()
    this.actTime = 0
    this.current = p.name
    this.emit({ type: 'action', time: this.time, name: p.name })
  }

  // ---- Seeds ----
  nearestSeed(radius: number): Seed | null {
    const f = this.favorite
    if (f && f.state === 'ground') return f
    this.favorite = null
    let best: Seed | null = null,
      d = radius
    for (const s of this.world.seeds) {
      if (s.state !== 'ground') continue
      const e = Math.hypot(s.position.x - this.loco.pos.x, s.position.z - this.loco.pos.z)
      if (e < d && Math.abs(s.position.y - this.loco.pos.y) < 0.08) {
        d = e
        best = s
      }
    }
    return best
  }
  zoneNear(kind: Zone['kind'], radius: number): Zone | null {
    let best: Zone | null = null,
      d = radius
    for (const z of this.world.zones) {
      const e = Math.hypot(z.center.x - this.loco.pos.x, z.center.z - this.loco.pos.z)
      if (z.kind === kind && e < d) {
        d = e
        best = z
      }
    }
    return best
  }
  take(seed: Seed): void {
    seed.state = 'bill'
    this.held = seed
    this.favorite = null
    this.emit({ type: 'pick', time: this.time, seed, position: seed.position.clone() })
  }
  /** Puts a test seed in the bill, for when the bird is not holding one */
  give(): void {
    const seed: Seed = { id: this.seedId++, position: new Vector3(), state: 'bill' }
    this.world.seeds.push(seed)
    this.held = seed
  }
  dropHusk(): void {
    if (this.held) this.emit({ type: 'husk', time: this.time, seed: this.held, position: this.held.position.clone() })
  }
  swallow(): void {
    if (!this.held) return
    this.held.state = 'eaten'
    this.emit({ type: 'swallow', time: this.time, seed: this.held, position: this.held.position.clone() })
    this.held = null
  }
  dropSeed(): void {
    if (!this.held) return
    const p = this.held.position
    p.y = this.world.height(p.x, p.z) + 0.0008
    this.held.state = 'ground'
    this.held = null
  }

  // ---- Advancing time ----

  /** Advances by deltaTime seconds, always in steps of 1/120 s. The remainder is used to interpolate the drawn pose */
  update(deltaTime: number): void {
    // Do not catch up on time spent away from the tab
    this.rest += clamp(deltaTime, 0, 0.1)
    while (this.rest >= STEP - 1e-9) {
      this.rest -= STEP
      this.tick(STEP)
    }
    if (this.visible) this.solve(Math.max(0, this.rest) / STEP)
  }
  /** Solves the current pose onto the bones. alpha is the position between the last two steps */
  private solve(alpha: number): void {
    const { shown, anim, loco } = this
    mixPose(anim.previous, anim.pose, alpha, shown)
    if (this.phaseOverride !== null) shown[C.phase] = this.phaseOverride
    for (const [n, v] of Object.entries(this.overrides)) shown[C[n as Channel]] = v
    const time = loco.time - (1 - alpha) * STEP,
      f = loco.feet
    this.support.L.set(this.world, f.L.planted || loco.mode === 'flight' ? (loco.perch ?? f.L.anchor.perch) : null, time)
    this.support.R.set(this.world, f.R.planted || loco.mode === 'flight' ? (loco.perch ?? f.R.anchor.perch) : null, time)
    this.posture.solve(shown, this.support, this.time)
    this.carrySeed()
  }
  private carrySeed(): void {
    if (!this.held) return
    const { rig } = this.model,
      p = this.held.position
    this.posture.carry(rig.id('billUpper'), _h.copy(BILL_HOLD).multiplyScalar(MM), p)
    this.posture.carry(rig.id('jaw'), _h, _k)
    p.lerp(_k, 0.5)
    p.addScaledVector(_k.set(1, 0, 0).applyQuaternion(rig.quat[rig.id('head')]), this.roll * 0.0007)
  }
  /** The pose being drawn (for debug display) */
  get displayed() {
    return this.shown
  }

  private tick(dt: number): void {
    const { anim, loco, flight } = this
    anim.previous.set(anim.pose)
    this.time += dt
    // Solve the head and trunk positions used for decisions every step, so the result does not depend on the frame rate
    this.posture.core(anim.pose)
    this.carrySeed()
    this.behavior.update(dt)
    this.launch()
    loco.scale = this.model.plumage.build
    // Wet feathers dry slowly even without shaking
    if (!this.model.plumage.wet) anim.wet = Math.max(0, anim.wet - dt / 110)
    anim.begin(dt, loco, this.model.plumage.fluff)
    anim.look(dt, loco, this.posture.at(this.model.rig.id('head'), _k))
    this.leapPose()
    if (this.brace > 0 && loco.mode === 'stand' && !flight.active) {
      loco.stance.height -= 0.0085 * this.brace
      anim.add('pitch', -0.1 * this.brace)
    }
    if (this.act) {
      this.actTime += dt
      if (this.act.update(this.actTime, dt)) {
        this.act.end?.()
        this.act = null
        this.current = null
      }
    } else if (!this.pending) this.drive()
    anim.tuckHead(dt, this.current === 'WakeUp' ? 1.1 : 2.8)
    this.sinceLand += dt
    this.steerFlight()
    anim.fly(flight, loco, this.sinceLand)
    loco.setTilt(anim.pose[C.pitch], anim.pose[C.roll])
    const was = loco.mode
    flight.update(dt)
    loco.update(dt)
    if (was === 'flight' && loco.mode === 'stand') this.sinceLand = 0
    if (loco.mode !== 'flight') loco.reach = 0
    const heave = this.beat(dt)
    anim.layers(dt, loco, this.visible ? QUALITY[this.model.detail].dynamicsEvery : 8)
    anim.finish(dt, loco, heave)
  }

  /** Advances the wingbeat phase and returns the rise and fall of the body in time with the downstroke */
  private beat(dt: number): number {
    const { anim, loco, flight } = this,
      p = anim.pose,
      flap = p[C.flap]
    if (loco.mode !== 'flight' && flight.active) {
      // Go into the first downstroke at the end of the push-off
      p[C.phase] = Math.ceil(p[C.phase] - 0.5) - 0.06 + 0.12 * loco.pushProgress
      return 0
    }
    if (flap < 0.02) {
      p[C.phase] = Math.ceil(p[C.phase])
      return 0
    }
    p[C.phase] += lerp(14.5, 22.5, p[C.power]) * dt
    const fade = step(0.04, 0.2, flight.remaining) * (loco.mode === 'flight' ? 1 : 0)
    return -0.0008 * p[C.power] * flap * fade * Math.cos(2 * Math.PI * (p[C.phase] - 0.26))
  }

  /** Body tilt, tail movement and small wing movements during a hop */
  private leapPose(): void {
    const { anim, loco } = this
    // While running, the running action sets the tilt
    if (loco.next) {
      if (loco.mode === 'air') anim.both('fold', 0.985)
      return
    }
    if (loco.mode === 'push' && !this.flight.active) {
      anim.add('pitch', 0.13)
      anim.add('tailPitch', -0.14)
    } else if (loco.mode === 'air') {
      anim.add('pitch', 0.05 + clamp(loco.vel.y * 0.09, -0.08, 0.08))
      anim.add('tailPitch', clamp(-loco.vel.y * 0.24, -0.16, 0.2))
      anim.both('elevation', 0.05)
      anim.both('fold', 0.985)
    } else if (loco.mode === 'stand' && loco.impact > 0.05) {
      anim.add('pitch', -0.09 * loco.impact)
      anim.add('tailPitch', 0.16 * loco.impact)
    }
  }

  /** Turns the move command into a series of hops or a flight course */
  private drive(): void {
    const { loco, moving, flight } = this
    if (loco.mode !== 'stand' || flight.active || moving.direction.lengthSq() < 1e-4) return
    const slow = moving.speed < RUN.slowest,
      calm = !slow && moving.speed < RUN.hurry,
      yaw = Math.atan2(moving.direction.x, moving.direction.z),
      turn = wrapAngle(yaw - loco.yaw)
    // Go into the next push-off before the dip from the last landing has fully settled
    if (loco.impact > (slow ? 0.12 : loco.perch && calm ? 0.3 : 0.6)) return
    if (loco.perch || slow) {
      // On a perch too, look around after about three hops
      if (calm && this.perchHops >= 3) {
        const look = lookAround(this)
        this.perchHops = 0
        this.begin({ update: (_t, dt) => look.update(dt) })
        return
      }
      this.perchHops++
      this.begin(
        Math.abs(turn) > 1.0
          ? hopBy(this, 0.01, clamp(turn, -1.35, 1.35), { crouch: 0.055 })
          : hopBy(this, 0.03, turn, { crouch: slow ? 0.12 : 0.045, rise: slow ? 0.008 : undefined }),
      )
      return
    }
    // Right after landing from flight, do not start running until the wings are folded
    if (this.sinceLand < 0.3) return
    this.perchHops = 0
    if (!firstStride(loco, yaw, Math.min(moving.speed, RUN.top))) {
      if (Math.abs(turn) < 0.3) {
        if (this.hurdle(yaw)) return
        // Near a wall or an edge, try slightly different headings to find a way forward
        for (const a of [0.4, -0.4, 0.8, -0.8, 1.3, -1.3]) {
          const o = planStride(loco, loco.yaw + a, 0.3, false)
          if (o) return this.begin(strideOnce(this, o))
        }
        // The feet may be caught on a narrow edge. Hop free: a little forward if the way is open, backward if there is a wall
        const from = loco.middle(_k)
        let wall = false
        for (let d = 0.01; d <= 0.08; d += 0.01)
          wall ||= this.world.height(from.x + Math.sin(yaw) * d, from.z + Math.cos(yaw) * d) - from.y > RUN.up
        this.begin(hopBy(this, wall ? -0.028 : 0.045, turn, { crouch: 0.045 }))
      } else this.begin(hopBy(this, 0.002, clamp(turn, -1.2, 1.2), { crouch: 0.045 }))
      return
    }
    this.begin(
      runOn(this, () => {
        const { direction: d, speed } = this.moving
        if (this.pending || d.lengthSq() < 1e-4 || speed < RUN.slowest) return null
        return { yaw: Math.atan2(d.x, d.z), speed: Math.min(speed, RUN.top) }
      }),
    )
  }
  /** Hops made in a row on a perch since the last look around */
  private perchHops = 0
  private begin(act: Act): void {
    this.current = 'move'
    this.actTime = 0
    this.act = act
  }
  /** A height change too big to run over. The bird hops up if its legs can reach, and uses its wings to go higher or to go down */
  private hurdle(yaw: number): boolean {
    const { loco, world } = this,
      from = loco.middle(new Vector3()),
      to = new Vector3(),
      ahead = (d: number) => {
        to.set(from.x + Math.sin(yaw) * d, 0, from.z + Math.cos(yaw) * d)
        return (to.y = world.height(to.x, to.z)) - from.y
      }
    let edge = 0.02
    while (edge < 0.2 && ahead(edge) < RUN.up && ahead(edge) > -RUN.down) edge += 0.01
    const h = ahead(edge)
    if (edge >= 0.2 || h > 0.3) return false
    if (h > 0 && h < RUN.leap) {
      const plan = planLeap(loco, yaw)
      if (plan) {
        this.begin(leapUp(this, plan))
        return true
      }
      // Too close to hop up, so back off a little to make room
      if (edge < 0.085) {
        this.begin(hopBy(this, -0.028, wrapAngle(yaw - loco.yaw), { crouch: 0.045 }))
        return true
      }
    }
    // Look past the edge for a spot where both feet can rest flat
    for (let on = edge + (h > 0 ? 0.04 : 0.09); on < edge + 0.3; on += 0.02) {
      ahead(on)
      if (!level(loco, yaw, to) || this.hemmed(to, yaw)) continue
      const l = groundLanding(world, to.x, to.z, yaw),
        { fluff } = this.anim
      this.script(() => {
        // The bird is still on its way, so keep the current fluff setting
        this.anim.fluff = fluff
        const fly = flying(this, () => this.flight.takeOff(h > 0 ? 'ground' : 'drop', l, null))
        // After landing, move on without waiting for the wings to finish folding
        return {
          ...fly,
          update: (t, dt) => fly.update(t, dt) || (t > 0.2 && !this.flight.active && this.sinceLand > 0.3 && this.sinceLand < t),
        }
      })
      return true
    }
    return false
  }
  /** Whether there is a wall right around the landing spot. If the body would touch it, the bird cannot get close and hangs in the air */
  private hemmed(at: Vector3, yaw: number): boolean {
    const h = this.world.height(at.x, at.z),
      [s, c] = [Math.sin(yaw), Math.cos(yaw)]
    for (let f = -0.07; f <= 0.071; f += 0.01)
      for (const l of [-0.02, 0, 0.02]) if (this.world.height(at.x + s * f + c * l, at.z + c * f - s * l) - h > 0.02) return true
    return false
  }
  /** Whether there was movement input as of the previous step */
  private manual = false
  private steerFlight(): void {
    const { flight, loco, moving } = this
    if (loco.mode !== 'flight' || this.current === 'BankLeft' || this.current === 'BankRight') return
    const manual = moving.direction.lengthSq() > 1e-4 || moving.climb !== 0
    if (!manual) {
      // When the input is released, clear only the command. The speed carries on
      if (this.manual || !this.act || this.current === 'move') {
        flight.intent.direction.set(0, 0, 0)
        flight.intent.climb = 0
        flight.intent.boost = false
      }
      this.manual = false
      return
    }
    this.manual = true
    // Except just before landing, any input breaks off the approach and sets the course
    if (flight.target && flight.remaining > 0.3 && this.current !== 'script') flight.roam(0.4)
    flight.intent.direction.copy(moving.direction)
    flight.intent.climb = moving.climb
    flight.intent.boost = moving.speed >= RUN.hurry
  }

  dispose(): void {
    this.stop()
    this.listeners.clear()
    this.model.dispose()
  }
}
const LEVELS: readonly Quality[] = ['ultra', 'high', 'medium', 'low'],
  /** Heights on screen (pixels) below which the detail drops one level */
  LIMITS = [520, 210, 70],
  _h = new Vector3(),
  _k = new Vector3()

import { Vector2, Vector3 } from 'three'
import type { Sparrow } from '../sparrow/Sparrow.ts'
import type { Perch, Seed } from '../sparrow/SparrowWorld.ts'

/** Time until a press counts as a hold (s) */
const HOLD = 0.28
/** Movement speed (m/s). Normal looks around after about three hops, fast runs on without stopping, slow stops after every hop. */
const PACE = { normal: 0.8, fast: 1.05, slow: 0.15 } as const
/** Tilt of the on-screen pad: ignored below `dead`, careful below `slow`, and in a hurry past the edge of the ring at `fast` */
const TILT = { dead: 0.16, slow: 0.5, fast: 1.3 } as const

export interface Selection {
  perch: Perch | null
  seed: Seed | null
  point: Vector3 | null
}
export interface ControllerHost {
  /** Horizontal direction of the camera (radians). Keeps the last direction even when looking straight down. */
  azimuth(): number
  selection: Selection
  nextView(): void
  notice(text: string): void
}

/**
 * Turns key input into commands for the sparrow.
 * Movement directions are relative to the camera's horizontal direction, so they do not change when the bird turns.
 */
export class SparrowController {
  enabled = true
  /** On-screen pad. x is right, y is toward the viewer, and a length of 1 is the edge of the ring. */
  readonly stick = new Vector2()
  /** Tilt of the pad when a landing was asked for. Until the thumb moves on, it no longer steers, or the bird would never come down. */
  private landing: Vector2 | null = null
  /** Called when all input is dropped, so that on-screen controls can go back too */
  onClear: () => void = () => {}
  private readonly down = new Set<string>()
  private readonly since = new Map<string, number>()
  private readonly used = new Set<string>()
  private readonly direction = new Vector3()
  private boost = 0
  private preen = 0
  private readonly off: (() => void)[] = []

  constructor(
    private readonly sparrow: Sparrow,
    private readonly host: ControllerHost,
    target: Window = window,
  ) {
    const on = <K extends keyof WindowEventMap>(n: K, f: (e: WindowEventMap[K]) => void) => {
      target.addEventListener(n, f)
      this.off.push(() => target.removeEventListener(n, f))
    }
    on('keydown', (e) => {
      // Keep the bird still while a field in the settings panel is in use
      if (!this.enabled || e.metaKey || (e.target as HTMLElement | null)?.closest?.('input, select, textarea, [data-panel]')) return
      const k = CODES[e.code]
      if (!k) return
      e.preventDefault()
      if (!e.repeat) this.press(k)
    })
    on('keyup', (e) => {
      const k = CODES[e.code]
      if (k) this.release(k)
    })
    on('blur', () => this.clear())
    const hide = () => document.hidden && this.clear()
    document.addEventListener('visibilitychange', hide)
    this.off.push(() => document.removeEventListener('visibilitychange', hide))
  }

  /** Releases every key that is still down */
  clear(): void {
    this.down.clear()
    this.since.clear()
    this.used.clear()
    this.stick.set(0, 0)
    this.landing = null
    this.onClear()
    this.sparrow.brace = 0
    this.sparrow.move(this.direction.set(0, 0, 0))
  }

  press(k: Key): void {
    if (this.down.has(k)) return
    this.down.add(k)
    this.since.set(k, 0)
    this.used.delete(k)
    const s = this.sparrow,
      sel = this.host.selection
    const act: Partial<Record<Key, () => void>> = {
      land: () => {
        this.landing = this.stick.length() >= TILT.dead ? this.stick.clone() : null
        const l = sel.perch ?? sel.point
        if (l) s.flyTo(l)
        else s.play('ShortFlight')
      },
      chirp: () => s.chirp(),
      groom: () => s.preen(this.preen++ % 2 ? 'wing' : 'chest'),
      stretch: () => s.play('StretchWingLeg'),
      shake: () => s.play('ShakeBody'),
      sleep: () => (s.current === 'Sleep' || s.current === 'Doze' ? s.wakeUp() : s.sleep()),
      fluff: () => s.setFluff(s.anim.fluff !== null && s.anim.fluff > 0.3 ? null : 0.9),
      bathe: () => {
        // Choose whichever is closer to the bird. A water bath never starts away from water.
        const w = s.zoneNear('water', 1.2),
          d = s.zoneNear('dust', 1.2),
          far = (z: typeof w) => (z ? Math.hypot(z.center.x - s.loco.pos.x, z.center.z - s.loco.pos.z) : 99)
        if (!w && !d) this.host.notice('No water or dust bath nearby')
        else s.play(far(w) <= far(d) ? 'WaterBathe' : 'DustBathe')
      },
      view: () => this.host.nextView(),
    }
    act[k]?.()
  }
  release(k: Key): void {
    if (!this.down.delete(k)) return
    const held = this.since.get(k) ?? 0,
      s = this.sparrow,
      long = this.used.has(k)
    this.since.delete(k)
    this.used.delete(k)
    if (long) return
    if (k === 'jump') {
      s.brace = 0
      if (s.loco.mode === 'flight') this.boost = 0.3
      else if (held < HOLD) s.play('Hop')
    } else if (k === 'peck') {
      const seed = this.host.selection.seed
      if (seed?.state === 'ground') s.peck(seed)
      else s.peck()
    } else if (k === 'alert') s.play('Alert')
  }

  /** Called every frame. Passes on how long keys are held and the movement direction. */
  update(dt: number): void {
    const s = this.sparrow,
      fly = s.loco.mode === 'flight'
    for (const k of this.down) this.since.set(k, (this.since.get(k) ?? 0) + dt)
    const long = (k: Key, t: number) => this.down.has(k) && !this.used.has(k) && (this.since.get(k) ?? 0) >= t
    // Space starts the same crouch as soon as it is pressed, then resolves to either a tap or a hold, never both
    if (this.down.has('jump') && !this.used.has('jump') && !fly) s.brace = Math.min(1, (this.since.get('jump') ?? 0) / 0.1)
    if (long('jump', HOLD)) {
      this.used.add('jump')
      s.brace = 0
      if (!fly) s.takeOff(this.heading().lengthSq() ? this.direction : undefined)
    }
    if (long('peck', 0.42)) {
      this.used.add('peck')
      s.play('Forage')
    }
    if (long('alert', 0.42)) {
      this.used.add('alert')
      s.play('AlarmCall')
    }
    this.boost = Math.max(0, this.boost - dt)
    const climb = fly ? (this.down.has('jump') || this.boost > 0 ? 1 : this.down.has('slow') ? -1 : 0) : 0
    s.move(this.heading(), PACE[this.down.has('fast') ? 'fast' : this.down.has('slow') ? 'slow' : this.pace(this.stick.length())], climb)
  }
  /** Pace for a tilt of the on-screen pad. Keys use the normal pace, which is also the answer for no tilt. */
  pace(tilt: number): keyof typeof PACE {
    return tilt >= TILT.fast ? 'fast' : tilt >= TILT.dead && tilt < TILT.slow ? 'slow' : 'normal'
  }
  private heading(): Vector3 {
    const a = this.host.azimuth(),
      { stick } = this
    if (this.landing && (stick.length() < TILT.dead || stick.distanceTo(this.landing) > 0.6)) this.landing = null
    const tilted = +(stick.length() >= TILT.dead && !this.landing),
      f = +this.down.has('forward') - +this.down.has('back') - stick.y * tilted,
      r = +this.down.has('right') - +this.down.has('left') + stick.x * tilted
    // The camera looks at the bird, so forward is away from the camera
    this.direction.set(-Math.sin(a) * f + Math.cos(a) * r, 0, -Math.cos(a) * f - Math.sin(a) * r)
    if (this.direction.lengthSq() > 0) this.direction.normalize()
    return this.direction
  }
  dispose(): void {
    for (const f of this.off) f()
  }
}
export type Key =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'fast'
  | 'slow'
  | 'jump'
  | 'land'
  | 'chirp'
  | 'peck'
  | 'groom'
  | 'stretch'
  | 'shake'
  | 'sleep'
  | 'alert'
  | 'fluff'
  | 'bathe'
  | 'view'
/** Ctrl clashes with browser shortcuts, so N does the same */
const CODES: Record<string, Key> = {
  KeyW: 'forward', KeyS: 'back', KeyA: 'left', KeyD: 'right', ArrowUp: 'forward', ArrowDown: 'back', ArrowLeft: 'left', ArrowRight: 'right',
  ShiftLeft: 'fast', ShiftRight: 'fast', ControlLeft: 'slow', ControlRight: 'slow', KeyN: 'slow', Space: 'jump', KeyE: 'land', KeyQ: 'chirp', KeyF: 'peck',
  KeyG: 'groom', KeyR: 'stretch', KeyT: 'shake', KeyZ: 'sleep', KeyX: 'alert', KeyC: 'fluff', KeyB: 'bathe', KeyV: 'view',
} // prettier-ignore

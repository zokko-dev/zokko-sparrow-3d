import { Vector3 } from 'three'
import type { ActionName } from './SparrowActions.ts'
import { clamp } from './math.ts'
import type { Sparrow } from './Sparrow.ts'

/** What the bird wants to do next. Values run from 0 to 1 and change over time */
export interface Needs {
  hunger: number
  sleep: number
  itch: number
  restless: number
}
/** Cooldown before the same action can repeat (seconds) */
const COOL: Partial<Record<ActionName, number>> = {
  WaterBathe: 45, DustBathe: 40, StretchWingLeg: 28, ScratchHead: 16, PreenChest: 9, PreenWing: 14, ShakeBody: 14, Ruffle: 10, WipeBill: 12,
  Chirp: 4, Doze: 30, ShortFlight: 9, LandGround: 9, FanTail: 14, FoldWings: 9, LookUp: 7, TiltHead: 5,
} // prettier-ignore

const _v = new Vector3()

/** Picks the next possible action based on support, distance to food, alertness, sleepiness, wetness and the previous action */
export class SparrowBehavior {
  enabled = true
  readonly needs: Needs = { hunger: 0.6, sleep: 0.05, itch: 0.2, restless: 0.3 }
  private readonly last = new Map<ActionName, number>()
  private pause = 1.2
  private previous: ActionName | null = null
  /** Fear left over from a noise. Closer noises raise it more, and it takes a while to fade */
  fear = 0
  private flee = -1
  constructor(private readonly s: Sparrow) {}

  /** Called when the bird hears a noise. It flies off if the noise is close, or stops to check if it is far */
  hear(point: Vector3, loud = 1): void {
    const { s } = this,
      d = _v.subVectors(point, s.loco.pos).length(),
      level = clamp((loud * 0.7) / Math.max(0.25, d))
    this.fear = Math.max(this.fear, level)
    if (level < 0.12) {
      s.anim.gaze.look(point, 'eye')
      this.pause = Math.max(this.pause, 0.8)
      return
    }
    // Interrupt foraging or whatever it is doing, straighten up and freeze
    if (s.loco.mode !== 'flight' && !s.flight.active) s.stop()
    s.anim.state = 'alert'
    s.anim.gaze.look(point, 'eye')
    this.pause = 1.1 + 1.4 * level
    if (level > 0.62 && s.loco.mode !== 'flight') this.flee = s.rng.range(0.1, 0.32)
  }

  update(dt: number): void {
    const { s, needs } = this
    this.fear *= Math.exp(-dt / 5)
    if (this.flee >= 0 && (this.flee -= dt) < 0) {
      s.play('EscapeFlight')
      return
    }
    const busy = s.busy
    needs.hunger = clamp(needs.hunger + dt * 0.006)
    needs.sleep = clamp(needs.sleep + dt * (this.fear > 0.2 ? -0.02 : 0.0016))
    needs.itch = clamp(needs.itch + dt * (0.009 + 0.05 * s.anim.wet))
    needs.restless = clamp(needs.restless + dt * 0.008)
    if (busy || !this.enabled) return
    this.pause -= dt * (0.5 + 0.8 * s.anim.mood.alert)
    if (this.pause > 0) return
    if (s.anim.state === 'alert' && this.fear < 0.15) {
      s.anim.state = 'normal'
      s.anim.gaze.look(null)
    }
    const next = this.choose()
    if (next) {
      this.last.set(next, s.time)
      this.previous = next
      s.play(next)
    }
    this.pause = s.rng.next() < 0.3 ? s.rng.range(0.1, 0.5) : s.rng.range(0.7, 3.2)
  }

  /** Lists the possible actions with their weights */
  candidates(): [ActionName, number][] {
    const { s, needs } = this,
      ground = !s.loco.perch,
      calm = 1 - this.fear,
      wet = s.anim.wet,
      seed = ground ? s.nearestSeed(0.7) : null,
      out: [ActionName, number][] = [],
      add = (n: ActionName, w: number) => {
        if (w <= 0) return
        const since = s.time - (this.last.get(n) ?? -1e9),
          cool = COOL[n] ?? 2
        // Make the previous action less likely, and leave out actions still in cooldown
        if (since < cool) return
        out.push([n, w * (n === this.previous ? 0.3 : 1)])
      }
    add('LookAround', 0.6 + this.fear)
    add('TiltHead', 0.35)
    add('LookUp', 0.18)
    add('Chirp', 0.5 * calm)
    add('Alert', this.fear * 1.6)
    if (ground) {
      add('Forage', (seed ? 1.7 : 0.45) * (0.3 + needs.hunger) * calm)
      add('Peck', seed ? 0.8 * needs.hunger * calm : 0)
      add('Hop', 0.8)
      add('HopSeries', 0.28)
      add('TurnHopLeft', 0.24)
      add('TurnHopRight', 0.24)
      const water = s.zoneNear('water', 0.9),
        dust = s.zoneNear('dust', 0.9)
      add('WaterBathe', water ? 0.4 * calm * (wet < 0.2 ? 1 : 0) : 0)
      // After a water bath the bird tends to move on to the dust bath. Sometimes it does only one of the two
      const bathed = s.time - (this.last.get('WaterBathe') ?? -1e9)
      add('DustBathe', dust ? (bathed < 40 ? 1.9 : 0.16) * calm : 0)
    } else {
      add('WipeBill', 0.4)
      add('Hop', 0.25)
      add('LandGround', 0.25 * needs.hunger + 0.25 * needs.restless)
      add('Regrip', 0.2)
    }
    add('ShortFlight', s.world.perches.length ? 0.2 + 0.5 * needs.restless + this.fear * 0.8 : 0)
    add('PreenChest', (0.2 + needs.itch + wet) * calm)
    add('PreenWing', (0.15 + needs.itch + wet) * calm)
    add('ScratchHead', 0.45 * needs.itch * calm)
    add('ShakeBody', 0.14 + wet * 1.6)
    add('Ruffle', 0.22)
    add('FoldWings', 0.18)
    add('FanTail', 0.08)
    add('StretchWingLeg', (0.12 + 0.4 * needs.sleep) * calm)
    add('Doze', needs.sleep > 0.35 && calm > 0.8 ? needs.sleep * (ground ? 0.15 : 0.8) : 0)
    return out
  }
  private choose(): ActionName | undefined {
    const { needs } = this,
      n = this.s.rng.pick(this.candidates())
    if (n === 'Forage' || n === 'Peck') needs.hunger = Math.max(0, needs.hunger - 0.18)
    if (n === 'PreenChest' || n === 'PreenWing' || n === 'ScratchHead') needs.itch = Math.max(0, needs.itch - 0.4)
    if (n === 'ShortFlight' || n === 'LandGround') needs.restless = 0
    if (n === 'Doze') needs.sleep = Math.max(0, needs.sleep - 0.3)
    return n
  }
  reset(): void {
    Object.assign(this.needs, { hunger: 0.6, sleep: 0.05, itch: 0.2, restless: 0.3 })
    this.last.clear()
    this.pause = 1.2
    this.previous = null
    this.fear = 0
    this.flee = -1
  }
}

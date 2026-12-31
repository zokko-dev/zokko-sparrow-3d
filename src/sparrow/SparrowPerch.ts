import { Quaternion, Vector3 } from 'three'
import { clamp, frame } from './math.ts'
import type { Support } from './SparrowFootIK.ts'
import type { Perch, SparrowWorld } from './SparrowWorld.ts'

/** A point where a foot is planted. On a perch it is stored in coordinates that move with the perch */
export interface Anchor {
  perch: Perch | null
  /** Position and orientation of the toe base, excluding the perch's sway offset */
  position: Vector3
  quat: Quaternion
}
const _o = new Vector3(),
  _d = new Vector3(),
  _n = new Vector3(),
  _f = new Vector3(),
  _s = new Vector3()
/** Height of the toe base above the surface (m) */
export const SOLE = 0.0019
/** Half the distance between the feet (m) */
export const HALF_STANCE = 0.0093

export const anchorAt = (a: Anchor, time: number, out: Vector3) =>
  a.perch ? a.perch.offset(time, out).add(a.position) : out.copy(a.position)

/** Plants a foot on the ground */
export function onGround(world: SparrowWorld, x: number, z: number, yaw: number): Anchor {
  world.normal(x, z, _n)
  _f.set(Math.sin(yaw), 0, Math.cos(yaw))
  _f.addScaledVector(_n, -_f.dot(_n)).normalize()
  _s.crossVectors(_n, _f)
  const q = frame(_n, _f, new Quaternion())
  return { perch: null, position: new Vector3(x, world.height(x, z), z).addScaledVector(_n, SOLE), quat: q }
}

/**
 * Plants a foot on a perch. along runs from 0 to 1, measured from a to b, and yaw is the body heading.
 * The foot goes slightly off the top, toward the side the body faces, so the three front toes and toe 1 behind can clasp the perch.
 */
export function onPerch(perch: Perch, along: number, yaw: number): Anchor {
  _d.subVectors(perch.b, perch.a).normalize()
  _f.set(Math.sin(yaw), 0, Math.cos(yaw))
  // The toes sit at right angles to the perch
  _s.crossVectors(_d, _n.set(0, 1, 0)).normalize()
  if (_s.dot(_f) < 0) _s.negate()
  _n.crossVectors(_s, _d).normalize()
  if (_n.y < 0) _n.negate()
  const lean = 0.1
  _f.copy(_n).multiplyScalar(Math.cos(lean)).addScaledVector(_s, Math.sin(lean))
  const position = new Vector3().lerpVectors(perch.a, perch.b, along).addScaledVector(_f, perch.radius + SOLE),
    forward = _s.clone().multiplyScalar(Math.cos(lean)).addScaledVector(_n, -Math.sin(lean))
  return { perch, position, quat: frame(_f, forward, new Quaternion()) }
}

/** Distance to the surface, for the toe-bending solver */
export class PerchSupport implements Support {
  perch: Perch | null = null
  private world: SparrowWorld
  private readonly shift = new Vector3()
  private readonly dir = new Vector3()
  private length = 1
  constructor(world: SparrowWorld) {
    this.world = world
  }
  set(world: SparrowWorld, perch: Perch | null, time: number): this {
    this.world = world
    this.perch = perch
    if (perch) {
      perch.offset(time, this.shift)
      this.dir.subVectors(perch.b, perch.a)
      this.length = this.dir.length()
      this.dir.divideScalar(this.length)
    }
    return this
  }
  distance(p: Vector3): number {
    if (!this.perch) {
      const h = this.world.height(p.x, p.z)
      this.world.normal(p.x, p.z, _n)
      return (p.y - h) * _n.y
    }
    _o.copy(p).sub(this.shift).sub(this.perch.a)
    const t = clamp(_o.dot(this.dir), 0, this.length)
    return _o.addScaledVector(this.dir, -t).length() - this.perch.radius
  }
}

export interface Landing {
  perch: Perch | null
  /** Position along the perch (0 to 1), or a point on the ground */
  along: number
  point: Vector3
  yaw: number
}
/** Margin from each end of a perch where feet cannot be placed (m) */
const MARGIN = 0.028

/** Landing spot on a perch closest to the given point. The body sits at right angles to the perch, facing the direction of approach */
export function perchLanding(perch: Perch, near: Vector3, from: Vector3): Landing {
  _d.subVectors(perch.b, perch.a)
  const len = _d.length(),
    m = Math.min(0.45, MARGIN / len),
    along = clamp(_o.subVectors(near, perch.a).dot(_d) / (len * len), m, 1 - m),
    point = new Vector3().lerpVectors(perch.a, perch.b, along)
  _s.set(_d.z, 0, -_d.x).normalize()
  _f.subVectors(point, from).setY(0)
  if (_f.dot(_s) < 0) _s.negate()
  point.y += perch.radius
  return { perch, along, point, yaw: Math.atan2(_s.x, _s.z) }
}
export const groundLanding = (world: SparrowWorld, x: number, z: number, yaw: number): Landing => ({
  perch: null,
  along: 0,
  point: new Vector3(x, world.height(x, z), z),
  yaw,
})

/** Whether an obstacle blocks the path. Stretches near the ends are ignored because they are the support itself */
export function blocked(world: SparrowWorld, from: Vector3, to: Vector3, clearance = 0.06): boolean {
  _d.subVectors(to, from)
  const len = _d.length()
  if (len < 1e-6) return false
  _d.divideScalar(len)
  return world.obstacles.some((o) => {
    const t = clamp(_o.subVectors(o.center, from).dot(_d), 0.05, Math.max(0.05, len - 0.05))
    return _n.copy(from).addScaledVector(_d, t).distanceTo(o.center) < o.radius + clearance
  })
}

/** Picks a nearby landing spot, favoring ones that are not too close, lie ahead and have a clear path */
export function chooseLanding(world: SparrowWorld, from: Vector3, yaw: number, exclude: Perch | null): Landing | null {
  let best: Landing | null = null,
    score = -Infinity
  for (const p of world.perches) {
    if (p === exclude) continue
    const l = perchLanding(p, from, from),
      dx = l.point.x - from.x,
      dz = l.point.z - from.z,
      d = Math.hypot(dx, l.point.y - from.y, dz)
    if (d < 0.12 || d > 3 || blocked(world, from, l.point)) continue
    const ahead = (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / Math.max(0.01, Math.hypot(dx, dz)),
      v = 1.2 * ahead - Math.abs(d - 0.55)
    if (v > score) {
      score = v
      best = l
    }
  }
  return best
}

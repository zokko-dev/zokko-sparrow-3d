import { Matrix4, Quaternion, Vector3 } from 'three'

export const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** Maps a to b onto 0 to 1, with smooth ends */
export const step = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const gauss = (x: number, s: number) => Math.exp((-x * x) / (2 * s * s))
export const wrapAngle = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2))

/** Random numbers that repeat the same sequence for a given seed (mulberry32) */
export class Rng {
  state: number
  constructor(seed: number) {
    this.state = seed | 0
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  range(a: number, b: number) {
    return a + (b - a) * this.next()
  }
  sign() {
    return this.next() < 0.5 ? -1 : 1
  }
  /** Picks one item by weight. Returns undefined if the weights sum to 0 */
  pick<T>(items: readonly (readonly [T, number])[]): T | undefined {
    let sum = 0
    for (const [, w] of items) sum += Math.max(0, w)
    if (sum <= 0) return undefined
    let r = this.next() * sum
    for (const [v, w] of items) if (w > 0 && (r -= w) <= 0) return v
    return items[items.length - 1][0]
  }
}

/** Catmull-Rom curve through evenly spaced knots */
export function spline(v: readonly number[], t: number): number {
  const n = v.length - 1,
    i = Math.min(n - 1, Math.max(0, Math.floor(t))),
    f = clamp(t - i),
    b = v[i],
    c = v[i + 1],
    a = i > 0 ? v[i - 1] : 2 * b - c,
    d = i + 2 <= n ? v[i + 2] : 2 * c - b
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
}

/** Curve with a period of 1. keys are [phase, value], with phases in ascending order, at least 0 and less than 1 */
export function cycle(keys: readonly (readonly [number, number])[], phase: number): number {
  const n = keys.length,
    p = phase - Math.floor(phase)
  let i = n - 1
  while (i > 0 && keys[i][0] > p) i--
  if (keys[0][0] > p) i = n - 1
  const at = (k: number): [number, number] => {
    const w = Math.floor(k / n),
      q = keys[k - w * n]
    return [q[0] + w, q[1]]
  }
  const x = p < keys[0][0] ? p + 1 : p,
    [t0, v0] = at(i - 1),
    [t1, v1] = at(i),
    [t2, v2] = at(i + 1),
    [t3, v3] = at(i + 2),
    h = t2 - t1,
    f = (x - t1) / h,
    m1 = ((v2 - v0) / (t2 - t0)) * h,
    m2 = ((v3 - v1) / (t3 - t1)) * h,
    f2 = f * f,
    f3 = f2 * f
  return (2 * f3 - 3 * f2 + 1) * v1 + (f3 - 2 * f2 + f) * m1 + (3 * f2 - 2 * f3) * v2 + (f3 - f2) * m2
}

const _x = new Vector3(),
  _y = new Vector3(),
  _z = new Vector3(),
  _m = new Matrix4()
/** Rotation that points the Y axis along dir and the Z axis as close to ref as possible */
export function frame(dir: Vector3, ref: Vector3, out = new Quaternion()): Quaternion {
  _y.copy(dir).normalize()
  _x.crossVectors(_y, ref)
  if (_x.lengthSq() < 1e-12) _x.crossVectors(_y, Math.abs(_y.x) < 0.9 ? _z.set(1, 0, 0) : _z.set(0, 0, 1))
  _x.normalize()
  _z.crossVectors(_x, _y)
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z))
}

/** Mirrors a left-side shape across the midplane to get the right side */
export const mirrorQ = (q: Quaternion) => q.set(q.x, -q.y, -q.z, q.w)
export const mirrorV = (v: Vector3) => v.set(-v.x, v.y, v.z)

/** Spring at or near critical damping. Advanced with the analytic solution, so it is stable at any step size. */
export function springTo(s: { x: number; v: number }, target: number, omega: number, dt: number, zeta = 1): void {
  const d = s.x - target
  if (zeta >= 1) {
    const e = Math.exp(-omega * dt),
      c = s.v + omega * d
    s.x = target + (d + c * dt) * e
    s.v = (s.v - c * omega * dt) * e
    return
  }
  const wd = omega * Math.sqrt(1 - zeta * zeta),
    e = Math.exp(-zeta * omega * dt),
    cs = Math.cos(wd * dt),
    sn = Math.sin(wd * dt),
    b = (s.v + zeta * omega * d) / wd
  s.x = target + e * (d * cs + b * sn)
  s.v = e * (s.v * cs - ((zeta * omega * s.v + omega * omega * d) / wd) * sn)
}

const AX = new Vector3(1, 0, 0),
  AY = new Vector3(0, 1, 0),
  AZ = new Vector3(0, 0, 1),
  _t = new Quaternion()
/** Body orientation. yaw (positive = left), pitch (positive = front up), roll (positive = right wing down) */
export const bodyQuat = (yaw: number, pitch: number, roll: number, out: Quaternion) =>
  out.setFromAxisAngle(AY, yaw).multiply(_t.setFromAxisAngle(AX, -pitch)).multiply(_t.setFromAxisAngle(AZ, roll))

/**
 * Body size factor. The skeleton is solved at the reference bird's dimensions, then scaled about the center of mass into the world.
 * Foot contacts and bill targets are converted back to rig coordinates before solving, so they stay in place when the build changes.
 */
export class BodySpace {
  readonly origin = new Vector3()
  scale = 1
  toRig(v: Vector3): Vector3 {
    return v.sub(this.origin).divideScalar(this.scale).add(this.origin)
  }
  toWorld(v: Vector3): Vector3 {
    return v.sub(this.origin).multiplyScalar(this.scale).add(this.origin)
  }
}

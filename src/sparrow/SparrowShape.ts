import { Vector3 } from 'three'
import { clamp, gauss, spline, step } from './math.ts'

/**
 * Outer shape of the plumage. Cross sections join the upper and lower contours, read from profile photos,
 * into one surface from the forehead to the base of the tail.
 * Coordinates are in mm, written as (z, y) in the side view and shifted so that the center of mass is at the origin.
 */
export const COM: readonly [number, number] = [6, -3]
/** Converts drawing coordinates (x, y, z) to mm with the center of mass at the origin */
export const raw = (x: number, y: number, z: number, out = new Vector3()) => out.set(x, y - COM[1], z - COM[0])

/** Cross sections. [upper z, upper y, lower z, lower y, half width, vertical offset of the widest point, side fullness] */
const RIBS: readonly (readonly number[])[] = [
  [41.4, 37.9, 37.8, 27.7, 4.75, -0.05, 2.0], // 0 base of the bill
  [39.4, 39.4, 38.8, 26.2, 6.6, -0.1, 2.0],
  [35.8, 41.4, 39.0, 23.2, 9.6, -0.14, 2.1], // 2 lores
  [30.0, 42.8, 38.2, 19.0, 12.0, -0.18, 2.15], // 3 eye
  [24.2, 41.4, 37.2, 14.6, 13.1, -0.18, 2.2], // 4 behind the cheek
  [18.9, 37.8, 36.4, 10.2, 13.5, -0.12, 2.2],
  [14.7, 33.0, 35.2, 6.0, 14.3, -0.06, 2.15], // 6 nape
  [11.4, 28.4, 32.9, 1.8, 15.6, 0, 2.1],
  [7.3, 24.6, 29.8, -3.2, 17.0, 0, 2.1], // 8 shoulder
  [1.4, 20.4, 24.8, -9.4, 18.0, -0.02, 2.1],
  [-5.8, 15.0, 17.0, -15.8, 18.1, -0.04, 2.1], // 10 belly
  [-13.2, 9.2, 7.6, -21.8, 17.3, -0.05, 2.1],
  [-20.6, 3.4, -3.0, -25.8, 15.2, -0.05, 2.1], // 12 thigh
  [-27.6, -2.0, -12.8, -25.2, 12.0, -0.04, 2.05],
  [-33.4, -7.6, -22.6, -23.0, 9.0, 0, 2.0], // 14 tail coverts
  [-38.4, -12.6, -30.8, -23.6, 6.9, 0, 2.0],
  [-43.0, -16.8, -38.2, -24.6, 5.2, 0, 2.0],
  [-47.0, -20.4, -44.6, -25.4, 3.6, 0, 2.0], // 17 end hidden among the tail feathers
]
const column = RIBS[0].map((_, i) => RIBS.map((r) => r[i]))
export const T_MAX = RIBS.length - 1

/** Center (drawing coordinates) and radius (mm) of the eyeball */
export const EYE = { y: 34.3, z: 31.4, r: 3.55, open: 2.55 } as const

/** Eye direction (left side). Derived from the surrounding face surface so that the eyeball and eyelid ring sit flush with the feathers */
export function eyeFrame(): { center: Vector3; axis: Vector3 } {
  const p = Array.from({ length: 4 }, (_, i) => {
      const a = (i * Math.PI) / 2,
        [t, th] = fromSide(EYE.z + Math.cos(a) * 2.9, EYE.y + Math.sin(a) * 2.9)
      return body.point(t, th, new Vector3())
    }),
    axis = p[0].clone().sub(p[2]).cross(p[1].clone().sub(p[3])).normalize()
  if (axis.x < 0) axis.negate()
  const center = p.reduce((s, v) => s.add(v), new Vector3()).multiplyScalar(0.25)
  return { center: center.addScaledVector(axis, -2.3), axis }
}

/** Surface with a direction. t runs along the feather flow; θ is 0 at the top, π/2 on the left and π at the bottom. */
export interface Surface {
  tMax: number
  point(t: number, theta: number, out: Vector3): Vector3
}
const power = (x: number, e: number) => Math.sign(x) * Math.pow(Math.abs(x), e)

function basePoint(t: number, theta: number, out: Vector3): Vector3 {
  const uz = spline(column[0], t),
    uy = spline(column[1], t),
    lz = spline(column[2], t),
    ly = spline(column[3], t),
    w = spline(column[4], t),
    skew = spline(column[5], t),
    e = 2 / spline(column[6], t),
    c = power(Math.cos(theta), e),
    v = c + skew * (1 - c * c)
  return out.set(w * power(Math.sin(theta), e), (uy + ly) / 2 + ((uy - ly) / 2) * v, (uz + lz) / 2 + ((uz - lz) / 2) * v)
}

export const body: Surface = {
  tMax: T_MAX,
  point(t, theta, out) {
    basePoint(t, theta, out)
    if (t < 7.5) {
      const s = Math.sign(out.x),
        ax = Math.abs(out.x),
        dz = out.z - EYE.z,
        dy = out.y - EYE.y,
        side = step(2, 6, ax),
        d = Math.hypot(dz, dy)
      // Hollow of the eye socket, brow ridge, cheek bulge, and the plane from the forehead to the lores
      let k = -1.5 * gauss(d, 2.3) * side
      k += 0.55 * gauss(Math.hypot(dz * 0.55, dy - 4.4), 1.5) * side
      k += 0.75 * gauss(Math.hypot(dz + 7.5, dy + 7), 4.4) * side
      k -= 0.5 * gauss(Math.hypot(dz - 5, dy + 0.5), 2.0) * side
      out.x += s * k
    } else {
      // Fullness on both sides of the breast, and the shallow groove along the breastbone
      const front = gauss(t - 9.2, 1.7) * step(1.75, 2.5, Math.abs(theta > Math.PI ? theta - 2 * Math.PI : theta))
      out.y += 0.5 * front * gauss(out.x, 1.7)
    }
    return raw(out.x, out.y, out.z, out)
  },
}

const _a = new Vector3(),
  _b = new Vector3(),
  _c = new Vector3(),
  _d = new Vector3()
/** Computes the outward surface normal and the direction of feather flow (increasing t) */
export function surfaceFrame(s: Surface, t: number, theta: number, normal: Vector3, flow: Vector3): void {
  const h = 0.04,
    t0 = Math.max(0, t - h),
    t1 = Math.min(s.tMax, t + h)
  s.point(t0, theta, _a)
  s.point(t1, theta, _b)
  s.point(t, theta - h, _c)
  s.point(t, theta + h, _d)
  flow.subVectors(_b, _a).normalize()
  _d.sub(_c)
  normal.crossVectors(_d, flow).normalize()
}

/** Finds the (t, θ) on the left side that lines up with the point (z, y) seen from the left. Outside the outline, returns the nearest edge. */
export function fromSide(z: number, y: number): [number, number] {
  let best = 0,
    param = 0,
    last = 0,
    found = false
  const at = (t: number): [number, number] => {
    const uz = spline(column[0], t),
      uy = spline(column[1], t),
      lz = spline(column[2], t),
      ly = spline(column[3], t),
      dz = uz - lz,
      dy = uy - ly,
      l2 = dz * dz + dy * dy
    return [((z - lz) * dy - (y - ly) * dz) / Math.sqrt(l2), ((z - lz) * dz + (y - ly) * dy) / l2]
  }
  let prev = at(0)
  for (let t = 0.1; t <= T_MAX; t += 0.1) {
    const cur = at(t)
    if (prev[0] >= 0 !== cur[0] >= 0) {
      const f = prev[0] / (prev[0] - cur[0])
      const k = prev[1] + (cur[1] - prev[1]) * f
      if (!found || Math.abs(k - 0.5) < Math.abs(param - 0.5)) {
        best = t - 0.1 + 0.1 * f
        param = k
        found = true
      }
    }
    prev = cur
    last = cur[1]
  }
  if (!found) {
    best = z > 0 ? 0 : T_MAX
    param = last
  }
  const v = clamp(param * 2 - 1, -1, 1),
    skew = spline(column[5], best)
  // Solve v = c + skew (1 - c²) for c
  let c = v
  for (let i = 0; i < 6; i++) c = v - skew * (1 - c * c)
  return [best, Math.acos(power(clamp(c, -1, 1), spline(column[6], best) / 2))]
}

/**
 * Surface that the folded wing lies on. a is the distance (mm) from the wrist toward the wingtip,
 * and b is the distance perpendicular to it, toward the back.
 * The a line is projected onto the side of the body and b is measured as arc length along the cross section,
 * so the upper feathers wrap around onto the back.
 */
export const WRIST = { y: 6, z: 18.5 } as const
const _e = new Vector3()
const AXIS = { z: -0.947, y: -0.321 }
const A_END = 38
export function onFoldedWing(a: number, b: number, lift: number, out: Vector3, normal: Vector3): Vector3 {
  if (a > A_END) {
    // The body tapers beyond this point, so leave the surface and continue to the wingtip at the slope just before it
    onFoldedWing(A_END - 5, b, lift, _e, normal)
    onFoldedWing(A_END, b, lift, out, normal)
    return out.addScaledVector(_e.subVectors(out, _e), (a - A_END) / 5)
  }
  // Cross sections are not perpendicular to the wing axis, so moving along one by b also shifts a. Take that shift back out of a
  const a1 = a - b * 0.16,
    at = fromSide(WRIST.z + AXIS.z * a1, WRIST.y + AXIS.y * a1),
    t = at[0]
  let th = at[1]
  body.point(t, th, out)
  const n = Math.max(1, Math.ceil(Math.abs(b) / 0.7)),
    ds = b / n
  for (let i = 0; i < n; i++) {
    body.point(t, th - 0.02, _a)
    th = clamp(th - ds / Math.max(_a.distanceTo(out) / 0.02, 1.5), -0.35, 3)
    body.point(t, th, out)
  }
  surfaceFrame(body, t, th, normal, _b)
  return out.addScaledVector(normal, lift)
}

/** Feathers of the lower leg, from below the knee to the ankle. Coordinates are local to the bone, with +Y toward the ankle. */
export const shank: Surface = {
  tMax: 6,
  point(t, theta, out) {
    const u = t / 6,
      r = spline([2.6, 3.5, 3.5, 2.9, 2.2, 1.65, 1.2], t),
      len = 27
    // Fill out the rear (gastrocnemius) slightly
    const back = 1 + 0.18 * (1 - u) * Math.max(0, Math.cos(theta))
    return out.set(-Math.sin(theta) * r * 0.86, 8.5 + u * (len - 8.9), -Math.cos(theta) * r * back)
  },
}

import { Quaternion, Vector3 } from 'three'
import { cycle, lerp } from './math.ts'
import type { Side } from './SparrowSkeleton.ts'
import type { WingPose } from './SparrowWingRig.ts'

/**
 * A pose packed into an array of numbers. The simulation makes these at 120 Hz; rendering interpolates between two, then solves the bones.
 * Angles are in radians, the root and feet in m, the neck and feather tips in mm, and amounts such as spread run from 0 to 1.
 */
const SHARED = [
  // Center of mass position and body orientation. pitch is relative to the bind pose (body axis at 35°), and positive raises the front
  'x', 'y', 'z', 'yaw', 'pitch', 'roll', 'chest',
  // Head orientation (relative to the body heading, 0 is level), and head position from the base of the neck (mm)
  'headYaw', 'headPitch', 'headRoll', 'neckX', 'neckY', 'neckZ',
  // How far to bring the bill tip to a point in the world (0 to 1), and that point
  'reach', 'billX', 'billY', 'billZ',
  'jaw', 'upper', 'tongue', 'throat', 'lidUpper', 'lidLower', 'nict', 'pupil', 'breath',
  'fluffHead', 'fluffNeck', 'fluffBack', 'fluffBreast', 'fluffFlank', 'fluffBelly', 'fluffRump', 'fluffThigh',
  'ruffle', 'wet', 'flutter', 'lagX', 'lagY', 'lagZ',
  // Wingbeat. phase 0 is the start of the downstroke
  'phase', 'flap', 'stroke', 'strokeCenter', 'plane', 'power', 'flex',
  'tailPitch', 'tailYaw', 'tailRoll', 'tailSpread', 'tailBendUp', 'tailBendSide',
] as const // prettier-ignore
const SIDED = [
  'fold', 'elbow', 'wrist', 'elevation', 'sweep', 'twist', 'alula', 'bend', 'amplitude',
  // Toe base position and foot orientation. contact is how much the toes follow the surface, curl is toe bend in the air, grip is grip force
  'footX', 'footY', 'footZ', 'footQx', 'footQy', 'footQz', 'footQw', 'contact', 'curl', 'spread', 'grip',
] as const // prettier-ignore
type Shared = (typeof SHARED)[number]
type Sided = (typeof SIDED)[number]
export type Channel = Shared | `${Sided}${Side}`
export const CHANNELS: readonly Channel[] = [...SHARED, ...SIDED.map((n) => `${n}L` as Channel), ...SIDED.map((n) => `${n}R` as Channel)]
/** Maps a channel name to its index in the array */
export const C = Object.fromEntries(CHANNELS.map((n, i) => [n, i])) as Record<Channel, number>
export const FLUFF: readonly Channel[] = [
  'fluffHead',
  'fluffNeck',
  'fluffBack',
  'fluffBreast',
  'fluffFlank',
  'fluffBelly',
  'fluffRump',
  'fluffThigh',
]

export type Pose = Float64Array
/** Head joint position from the base of the neck, in the bind pose (mm) */
export const NECK_REST = [0, 18.5, 7] as const

export function makePose(): Pose {
  const p = new Float64Array(CHANNELS.length)
  p[C.neckY] = NECK_REST[1]
  p[C.neckZ] = NECK_REST[2]
  p[C.pupil] = 0.5
  for (const s of ['L', 'R'] as const) {
    p[C[`fold${s}`]] = 1
    p[C[`footQw${s}`]] = 1
    p[C[`contact${s}`]] = 1
    p[C[`amplitude${s}`]] = 1
    p[C[`grip${s}`]] = 0.5
  }
  return p
}

const QUATS = [C.footQxL, C.footQxR]
/** Interpolates between two poses. Orientations take the shorter arc */
export function mixPose(a: Pose, b: Pose, t: number, out: Pose): Pose {
  for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * t
  for (const q of QUATS) {
    let d = 0
    for (let i = 0; i < 4; i++) d += a[q + i] * b[q + i]
    const s = d < 0 ? -1 : 1
    let len = 0
    for (let i = 0; i < 4; i++) {
      out[q + i] = a[q + i] * s + (b[q + i] - a[q + i] * s) * t
      len += out[q + i] ** 2
    }
    len = Math.sqrt(len) || 1
    for (let i = 0; i < 4; i++) out[q + i] /= len
  }
  return out
}

export const footQuat = (p: Pose, s: Side, out: Quaternion) => {
  const i = C[`footQx${s}`]
  return out.set(p[i], p[i + 1], p[i + 2], p[i + 3])
}
export const setFootQuat = (p: Pose, s: Side, q: Quaternion) => {
  const i = C[`footQx${s}`]
  p[i] = q.x
  p[i + 1] = q.y
  p[i + 2] = q.z
  p[i + 3] = q.w
}
export const footPos = (p: Pose, s: Side, out: Vector3) => {
  const i = C[`footX${s}`]
  return out.set(p[i], p[i + 1], p[i + 2])
}
export const setFootPos = (p: Pose, s: Side, v: Vector3) => {
  const i = C[`footX${s}`]
  p[i] = v.x
  p[i + 1] = v.y
  p[i + 2] = v.z
}

/** Fraction of the cycle taken by the downstroke */
export const DOWN = 0.52
/**
 * One wingbeat. Shoulder elevation, sweep, leading edge angle, elbow and wrist use separate curves so that the up and down paths differ.
 * Phase 0 is the top, DOWN is the bottom. Values are angles (degrees) or 0 to 1.
 */
type Keys = readonly (readonly [number, number])[]
const STROKE: Record<'elevation' | 'sweep' | 'twist' | 'elbow' | 'wrist' | 'hand' | 'roll' | 'bend' | 'slots', Keys> = {
  // 1 at the top, -1 at the bottom. Slows just before the bottom, then reverses without a pause
  elevation: [[0, 1], [0.12, 0.72], [0.26, 0.02], [0.4, -0.72], [0.52, -1], [0.62, -0.84], [0.76, -0.08], [0.9, 0.78]],
  // Moves forward on the downstroke and back on the upstroke
  sweep: [[0, -0.55], [0.16, -0.25], [0.32, 0.35], [0.48, 0.95], [0.58, 0.9], [0.72, 0.1], [0.86, -0.6]],
  // The leading edge drops on the downstroke and lifts on the upstroke
  twist: [[0, 0.1], [0.12, -0.75], [0.28, -1], [0.44, -0.55], [0.54, 0.35], [0.68, 1], [0.84, 0.75]],
  elbow: [[0, 0.72], [0.1, 0.94], [0.24, 1], [0.42, 1], [0.54, 0.84], [0.68, 0.46], [0.82, 0.38], [0.93, 0.52]],
  wrist: [[0, 0.66], [0.1, 0.96], [0.22, 1], [0.44, 1], [0.55, 0.86], [0.68, 0.4], [0.8, 0.28], [0.92, 0.44]],
  // The hand lags behind the shoulder. It stays up as the downstroke starts and stays down as the upstroke starts
  hand: [[0, 0.1], [0.12, 0.55], [0.28, 0.45], [0.44, 0.1], [0.56, -0.75], [0.7, -1], [0.86, -0.45]],
  roll: [[0, 0.1], [0.14, -0.7], [0.3, -0.8], [0.46, -0.3], [0.58, 0.6], [0.72, 1], [0.88, 0.5]],
  bend: [[0, 0.1], [0.1, 0.7], [0.24, 1], [0.4, 0.6], [0.52, 0.05], [0.62, -0.75], [0.76, -0.8], [0.9, -0.3]],
  slots: [[0, 0.3], [0.25, 0.9], [0.5, 0.4], [0.75, 1], [0.9, 0.6]],
} // prettier-ignore
const D = Math.PI / 180

/** Computes one wing's joint values from the pose and wingbeat phase. Phase is continuous, so slow motion still gets in-between poses */
export function wingPose(p: Pose, s: Side, out: WingPose): WingPose {
  const g = (n: Sided) => p[C[`${n}${s}`]],
    k = p[C.flap],
    ph = p[C.phase],
    amp = (p[C.stroke] * g('amplitude')) / 2
  out.fold = g('fold')
  out.elbow = g('elbow')
  out.wrist = g('wrist')
  out.elevation = g('elevation')
  out.sweep = g('sweep')
  out.twist = g('twist')
  out.alula = g('alula')
  out.bend = g('bend')
  out.handElevation = 0
  out.handTwist = 0
  out.washout = 0
  out.slots = 0
  if (k <= 0.001) return out
  const at = (n: keyof typeof STROKE) => cycle(STROKE[n], ph),
    power = p[C.power],
    flex = p[C.flex]
  const e = at('elevation'),
    sw = at('sweep')
  // Tilt of the stroke plane. With a positive plane the downstroke moves forward (braking with the body upright, takeoff)
  const tilt = p[C.plane]
  out.elevation += k * (p[C.strokeCenter] + amp * e * Math.cos(tilt))
  out.sweep += k * (amp * -e * Math.sin(tilt) + sw * 13 * D * power)
  out.twist += k * at('twist') * lerp(9, 20, power) * D
  out.elbow = lerp(out.elbow, 1 - (1 - at('elbow')) * flex, k)
  out.wrist = lerp(out.wrist, 1 - (1 - at('wrist')) * flex, k)
  out.handElevation = k * at('hand') * lerp(10, 26, power) * D
  out.handTwist = k * at('roll') * 13 * D * power
  out.bend += k * at('bend') * lerp(3, 7.5, power)
  out.washout = k * at('roll') * 0.3 * power
  out.slots = k * at('slots') * 0.8
  out.fold = lerp(out.fold, 0, k)
  return out
}

import { Quaternion, Vector3 } from 'three'
import { DEG, FLIGHT, MM } from './SparrowConfig.ts'
import type { CellName } from './SparrowFeatherAtlas.ts'
import { frame, lerp } from './math.ts'
import { raw } from './SparrowShape.ts'
import { SIDES, signOf, type Side, type SparrowSkeleton } from './SparrowSkeleton.ts'
import type { RigFeather } from './SparrowWingRig.ts'

/** Tail pose. Direction, spread and bend are kept separate */
export interface TailPose {
  /** Pitch (positive = up), yaw (positive = left) and roll of the tail base (radians) */
  pitch: number
  yaw: number
  roll: number
  /** 0 = closed, 1 = fully fanned */
  spread: number
  /** Bend at the feather tips (mm). Positive = up, left */
  bendUp: number
  bendSide: number
  /** Fraction of full tail length (for juveniles still growing) */
  length: number
}
export const restTail = (): TailPose => ({ pitch: 0, yaw: 0, roll: 0, spread: 0, bendUp: 0, bendSide: 0, length: 1 })

/** Tail direction in the bind pose (sloping down toward the rear), and the normal of its upper surface */
const BACK = new Vector3(0, -0.545, -0.838),
  UP = new Vector3(0, 0.838, -0.545)
/** Angle of the outermost feather, R6, when fully spread (degrees) */
const FAN = 50

const _q = new Quaternion(),
  _r = new Quaternion(),
  _x = new Vector3(1, 0, 0),
  _d = new Vector3(),
  _u = new Vector3(),
  _p = new Vector3()

/** Orientation of the tail base, opening and closing of the 6 feathers on each side, and shaft bend */
export class SparrowTail {
  readonly feathers: RigFeather[] = []
  constructor(
    private readonly rig: SparrowSkeleton,
    nextId: () => number,
  ) {
    for (const side of SIDES)
      FLIGHT.R.forEach((length, i) => {
        const k = i + 1,
          cell: CellName = k === 1 ? 'R1' : k <= 4 ? 'R24' : 'R56',
          f: RigFeather = {
            id: nextId(),
            name: `R${k}${side}`,
            row: 'R',
            order: k,
            side,
            bone: -1,
            cell,
            length,
            width: [9.2, 9.2, 9.1, 9.0, 8.8, 8.4][i],
            curve: -0.9 - i * 0.25,
            camber: 0.55,
            sag: [1.2, 1.2],
          }
        this.place(k, side, 0, _p, _q)
        const root = rig.id(`tailRoot${side}`),
          pos = _p.clone().sub(rig.restPos[root])
        f.bone = rig.addLocal(f.name, `tailRoot${side}`, pos, _q.clone())
        this.feathers.push(f)
      })
  }

  /** Position and orientation of a feather's base (world, bind pose, m) */
  private place(k: number, side: Side, spread: number, pos: Vector3, quat: Quaternion): void {
    const s = signOf(side),
      f = (k - 1) / 5,
      // Even in a closed tail, each feather sits slightly farther out than the last, so the feather edges show side by side
      angle = s * DEG * (lerp(0.7, 2.6, f) + spread * lerp(3.2, FAN - 2, Math.pow(f, 0.96))),
      roll = -s * DEG * (3 + 5 * f + 8 * spread * f)
    _d.copy(BACK).applyAxisAngle(UP, -angle)
    _u.copy(UP).applyAxisAngle(_d, roll)
    frame(_d, _u, quat)
    // The central R1 is on top, and feathers farther out lie lower in the stack
    raw(s * (0.45 + 0.42 * (k - 1)), -14.3, -34, pos)
      .addScaledVector(UP, 0.75 - 0.3 * (k - 1))
      .addScaledVector(_d, -1.5)
      .multiplyScalar(MM)
  }

  solve(t: TailPose, state: Float32Array): void {
    const { rig } = this,
      caudal = rig.id('caudal'),
      pygo = rig.id('pygostyle')
    // The short movable section and the pygostyle share the rotation
    _r.setFromAxisAngle(UP, -t.yaw * 0.5).multiply(_q.setFromAxisAngle(_x, t.pitch * 0.45))
    rig.bones[caudal].quaternion.copy(_r)
    rig.follow(caudal)
    _r.setFromAxisAngle(UP, -t.yaw * 0.5)
      .multiply(_q.setFromAxisAngle(_x, t.pitch * 0.55))
      .multiply(_q.setFromAxisAngle(BACK, -t.roll))
    rig.bones[pygo].quaternion.copy(_r)
    rig.follow(pygo)
    for (const s of SIDES) rig.follow(rig.id(`tailRoot${s}`))
    for (const f of this.feathers) {
      this.place(f.order, f.side, t.spread, _p, _q)
      const root = rig.parent[f.bone],
        bone = rig.bones[f.bone],
        o = f.id * 4,
        out = (f.order - 1) / 5
      bone.position.copy(_p).sub(rig.restPos[root])
      // Pull the base of a growing feather in by the length still inside its sheath
      bone.position.addScaledVector(_d, -(1 - t.length) * f.length * 0.8 * MM)
      _q.premultiply(_r.setFromAxisAngle(UP, -t.bendSide * 0.004 * (1 + 0.3 * out)))
      bone.quaternion.copy(_q)
      state[o] = lerp(1.2, 0.5, t.spread) * MM
      state[o + 1] = t.bendUp * (0.85 + 0.3 * out) * MM
      state[o + 2] = 0
      state[o + 3] = lerp(1, 0.3, t.spread)
    }
  }
}

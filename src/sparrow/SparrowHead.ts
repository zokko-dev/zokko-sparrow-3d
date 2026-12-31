import { Quaternion, Vector3 } from 'three'
import { BONE, MM } from './SparrowConfig.ts'
import { clamp, lerp, step, type BodySpace } from './math.ts'
import { BILL_TIP } from './SparrowParts.ts'
import { C, type Pose } from './SparrowPose.ts'
import { raw } from './SparrowShape.ts'
import { HEAD, NECK_BASE, SIDES, signOf, type SparrowSkeleton } from './SparrowSkeleton.ts'

const X = new Vector3(1, 0, 0),
  Y = new Vector3(0, 1, 0),
  Z = new Vector3(0, 0, 1),
  NECK_DIR = new Vector3(0, HEAD.y - NECK_BASE.y, HEAD.z - NECK_BASE.z).normalize(),
  BASE = raw(0, NECK_BASE.y, NECK_BASE.z).multiplyScalar(MM),
  /** From the head joint to the bill tip (head coordinates, m) */
  TIP = BILL_TIP.clone()
    .multiplyScalar(MM)
    .sub(raw(0, HEAD.y, HEAD.z).multiplyScalar(MM)),
  /** Directions in which the neck leaves the chest and enters the head */
  LEAVE = new Vector3(0, 0.18, 0.98).normalize(),
  ENTER = new Vector3(0, 0.94, 0.33).normalize()

const _q = new Quaternion(),
  _r = new Quaternion(),
  _h = new Quaternion(),
  _b = new Vector3(),
  _t = new Vector3(),
  _a = new Vector3(),
  _p1 = new Vector3(),
  _p2 = new Vector3(),
  _v = new Vector3(),
  joints = Array.from({ length: BONE.neckJoints + 1 }, () => new Vector3())

/** Neck, head orientation, bill, eyelids and nictitating membrane */
export class SparrowHead {
  /** Actual position of the bill tip, and its distance from the target (m) */
  readonly billTip = new Vector3()
  billError = 0
  private readonly ids: Record<'thorax' | 'head' | 'upper' | 'jaw' | 'tongue' | 'throat', number>
  private readonly cervical: number[]
  private readonly plume: number[]
  constructor(
    private readonly rig: SparrowSkeleton,
    private readonly space: BodySpace,
  ) {
    this.ids = {
      thorax: rig.id('thorax'),
      head: rig.id('head'),
      upper: rig.id('billUpper'),
      jaw: rig.id('jaw'),
      tongue: rig.id('tongue'),
      throat: rig.id('throat'),
    }
    this.cervical = Array.from({ length: BONE.neckJoints }, (_, i) => rig.id(`cervical${i}`))
    this.plume = Array.from({ length: 4 }, (_, i) => rig.id(`plume${i}`))
  }

  solve(p: Pose): void {
    const { rig, ids } = this,
      heading = _h.setFromAxisAngle(Y, p[C.yaw])
    // Head orientation. Measured from level even when the body tilts
    const head = rig.quat[ids.head]
    head
      .copy(heading)
      .multiply(_q.setFromAxisAngle(Y, p[C.headYaw]))
      .multiply(_q.setFromAxisAngle(X, -p[C.headPitch]))
      .multiply(_q.setFromAxisAngle(Z, p[C.headRoll]))
    // Base of the neck, and the head target
    rig.carry(ids.thorax, BASE, _b)
    _t.set(p[C.neckX], p[C.neckY], p[C.neckZ]).multiplyScalar(MM).applyQuaternion(heading).add(_b)
    const reach = p[C.reach]
    if (reach > 0)
      _t.lerp(
        _v
          .copy(TIP)
          .applyQuaternion(head)
          .negate()
          .add(this.space.toRig(_a.set(p[C.billX], p[C.billY], p[C.billZ]))),
        reach,
      )
    // The neck does not stretch. If the target is out of reach, the head stops short and the error remains
    const len = BONE.neck * MM,
      d = _t.distanceTo(_b),
      far = len * 0.985,
      near = len * 0.3
    if (d > far)
      _t.sub(_b)
        .multiplyScalar(far / d)
        .add(_b)
    else if (d < near)
      _t.sub(_b)
        .multiplyScalar(near / Math.max(d, 1e-6))
        .add(_b)
    rig.place(ids.head, _t, _q.copy(head))
    this.curve(len)
    this.plumes(p)
    this.face(p)
    this.space.toWorld(this.billTip.copy(TIP).applyQuaternion(rig.quat[ids.head]).add(rig.pos[ids.head]))
    this.billError = reach > 0 ? this.billTip.distanceTo(_a.set(p[C.billX], p[C.billY], p[C.billZ])) : 0
  }

  /** Runs a neck of fixed length from chest to head in a gentle S */
  private curve(len: number): void {
    const { rig, ids } = this,
      out = _p1.copy(LEAVE).applyQuaternion(rig.quat[ids.thorax]),
      into = _p2.copy(ENTER).applyQuaternion(rig.quat[ids.head]),
      n = BONE.neckJoints,
      at = (k: number, u: number, v: Vector3) => {
        const a = 1 - u,
          c1 = 3 * a * a * u,
          c2 = 3 * a * u * u
        return v
          .copy(_b)
          .multiplyScalar(a * a * a + c1)
          .addScaledVector(out, c1 * k)
          .addScaledVector(_t, c2 + u * u * u)
          .addScaledVector(into, -c2 * k)
      }
    // Find the tangent strength that makes the curve as long as the neck
    let lo = 0,
      hi = len * 2.2
    for (let i = 0; i < 14; i++) {
      const k = (lo + hi) / 2
      let sum = 0
      _v.copy(_b)
      for (let j = 1; j <= 12; j++) {
        at(k, j / 12, _a)
        sum += _a.distanceTo(_v)
        _v.copy(_a)
      }
      if (sum > len) hi = k
      else lo = k
    }
    for (let i = 0; i <= n; i++) at(lo, i / n, joints[i])
    // Make the bones equal in length
    const bone = len / n
    for (let it = 0; it < 6; it++) {
      joints[n].copy(_t)
      for (let i = n - 1; i >= 0; i--)
        joints[i]
          .sub(joints[i + 1])
          .setLength(bone)
          .add(joints[i + 1])
      joints[0].copy(_b)
      for (let i = 1; i <= n; i++)
        joints[i]
          .sub(joints[i - 1])
          .setLength(bone)
          .add(joints[i - 1])
    }
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n
      _q.copy(rig.quat[ids.thorax]).slerp(rig.quat[ids.head], f)
      _v.copy(NECK_DIR).applyQuaternion(_q)
      _a.subVectors(joints[i + 1], joints[i]).normalize()
      _q.premultiply(_r.setFromUnitVectors(_v, _a))
      rig.place(this.cervical[i], joints[i], _q)
    }
  }

  /** Control points for the feather outline. They bunch up as the head pulls in and spread as it extends. Twist is shared along the neck */
  private plumes(p: Pose): void {
    const { rig, ids } = this,
      yaw = p[C.headYaw],
      // With the face turned over the back, keep the twist close to the head.
      // Shared evenly, it would drag the breast feathers off the bend of the wing
      behind = step(1.4, 2.5, Math.abs(yaw))
    this.plume.forEach((id, i) => {
      const u = (i + 1) / 5,
        s = lerp(u, step(0, 1, u), 0.5),
        twist = lerp(s, Math.pow(s, 2.6), behind)
      rig.carry(ids.thorax, rig.restPos[id], _a)
      rig.carry(ids.head, rig.restPos[id], _v)
      _a.lerp(_v, s)
      // Do not take the shortest path when the head turns left or right. Rotate progressively toward the side it turned to
      _r.copy(rig.quat[ids.head]).premultiply(_q.setFromAxisAngle(Y, -yaw))
      _r.copy(_q.copy(rig.quat[ids.thorax]).slerp(_r, s)).premultiply(_q.setFromAxisAngle(Y, yaw * twist))
      rig.place(id, _a, _r)
    })
  }

  private face(p: Pose): void {
    const { rig, ids } = this,
      jaw = clamp(p[C.jaw], 0, 0.62)
    rig.bones[ids.jaw].quaternion.setFromAxisAngle(X, jaw)
    rig.follow(ids.jaw)
    rig.bones[ids.upper].quaternion.setFromAxisAngle(X, -jaw * 0.16 - p[C.upper] * 0.1)
    rig.follow(ids.upper)
    rig.bones[ids.tongue].quaternion.setFromAxisAngle(X, -jaw * 0.35 - p[C.tongue] * 0.22)
    rig.follow(ids.tongue)
    const throat = rig.bones[ids.throat]
    throat.position
      .copy(rig.restPos[ids.throat])
      .sub(rig.restPos[ids.head])
      .add(_v.set(0, -0.5, 0.7).multiplyScalar(p[C.throat] * 1.6 * MM))
    rig.follow(ids.throat)
    const upper = clamp(p[C.lidUpper]),
      lower = clamp(p[C.lidLower])
    for (const s of SIDES) {
      const k = signOf(s),
        rot = (name: string, q: Quaternion) => {
          const i = rig.id(`${name}${s}`)
          rig.bones[i].quaternion.copy(rig.restQuat[i]).multiply(q)
          rig.follow(i)
        }
      // The lower lid moves farther, and the lids meet slightly above the pupil
      rot('lidUpper', _q.setFromAxisAngle(Z, k * lerp(0.98, 0.3, upper)))
      rot('lidLower', _q.setFromAxisAngle(Z, k * lerp(-0.98, 0.3, lower)))
      rot('nictitans', _q.setFromAxisAngle(Y, -k * 1.95 * (1 - clamp(p[C.nict]))))
      rig.follow(rig.id(`eye${s}`))
    }
  }
}

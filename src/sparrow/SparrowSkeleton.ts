import { Bone, Matrix4, Quaternion, Skeleton, Vector3 } from 'three'
import { BONE, DEG, MM, TOES } from './SparrowConfig.ts'
import { frame, mirrorQ, mirrorV } from './math.ts'
import { eyeFrame, raw } from './SparrowShape.ts'

export type Side = 'L' | 'R'
export const SIDES: readonly Side[] = ['L', 'R']
export const signOf = (s: Side) => (s === 'L' ? 1 : -1)

/** Base of the neck, and the head joint (drawing coordinates) */
export const NECK_BASE = { y: 12, z: 13.5 } as const
export const HEAD = { y: 30.5, z: 20.5 } as const
/** Shoulder, elbow and wrist. Left-side positions with the wing folded (drawing coordinates) */
export const FOLDED = { shoulder: [9, 13, 15], elbow: [13, 10.8, -1.9], wrist: [17, 6, 18.5] } as const
/** Leg in the bind pose (drawing coordinates). The ankle, and the base of the toes */
export const LEG = { hip: [6.2, -3, -6], ankle: [9.3, -31.5, -4.6], sole: -42.4, mtp: 1.9 } as const

/**
 * The list of bones and the solved pose.
 * Anatomical bones, the control points that smooth the feather outline (plume) and the per-feather bones (feather) share one list.
 * The pose is solved in world space (the coordinates of the whole sparrow's group) and written to the bones relative to their parents.
 */
export class SparrowSkeleton {
  readonly bones: Bone[] = []
  readonly parent: number[] = []
  readonly restPos: Vector3[] = []
  readonly restQuat: Quaternion[] = []
  /** Solved pose */
  readonly pos: Vector3[] = []
  readonly quat: Quaternion[] = []
  /** Feather bones. Their geometry is in bone coordinates, so the inverse bind matrix is the identity */
  private readonly local = new Set<number>()
  private readonly index = new Map<string, number>()
  skeleton!: Skeleton

  constructor() {
    this.torso()
    for (const s of SIDES) this.leg(s)
  }

  /** Adds a bone by its position (m) and orientation in the bind pose */
  add(name: string, parent: string | null, pos: Vector3, quat = new Quaternion()): number {
    const i = this.bones.length,
      p = parent === null ? -1 : this.id(parent),
      bone = new Bone()
    bone.name = name
    // Orientation is handled only as quaternions. Turn off the unused step that recomputes the Euler angles (rotation) on every write
    ;(bone.quaternion as Quaternion & { _onChange(f: () => void): void })._onChange(() => {})
    if (p >= 0) {
      const inv = this.restQuat[p].clone().invert()
      bone.position.copy(pos).sub(this.restPos[p]).applyQuaternion(inv)
      bone.quaternion.copy(inv).multiply(quat)
      this.bones[p].add(bone)
    } else {
      bone.position.copy(pos)
      bone.quaternion.copy(quat)
    }
    this.bones.push(bone)
    this.parent.push(p)
    this.restPos.push(pos.clone())
    this.restQuat.push(quat.clone())
    this.pos.push(pos.clone())
    this.quat.push(quat.clone())
    this.index.set(name, i)
    return i
  }

  /** Adds a bone in its parent's coordinates. Used for feather bones, whose geometry is in their own coordinates */
  addLocal(name: string, parent: string, pos: Vector3, quat: Quaternion): number {
    const p = this.id(parent),
      i = this.add(
        name,
        parent,
        pos.clone().applyQuaternion(this.restQuat[p]).add(this.restPos[p]),
        this.restQuat[p].clone().multiply(quat),
      )
    this.local.add(i)
    return i
  }

  id(name: string): number {
    const i = this.index.get(name)
    if (i === undefined) throw new Error(`No such bone: ${name}`)
    return i
  }
  has(name: string) {
    return this.index.has(name)
  }
  get names(): string[] {
    return [...this.index.keys()]
  }

  build(): Skeleton {
    const inverses = this.bones.map((_, i) =>
      this.local.has(i) ? new Matrix4() : new Matrix4().compose(this.restPos[i], this.restQuat[i], new Vector3(1, 1, 1)).invert(),
    )
    this.skeleton = new FeatherSkeleton(this.bones, inverses, this.local)
    return this.skeleton
  }

  /** Sets the orientation in world space. The position stays attached to the parent */
  turn(i: number, q: Quaternion): void {
    const p = this.parent[i],
      b = this.bones[i]
    if (p < 0) b.quaternion.copy(q)
    else b.quaternion.copy(this.quat[p]).invert().multiply(q)
    this.quat[i].copy(q)
    this.follow(i, true)
  }
  /** Sets the position and orientation in world space */
  place(i: number, x: Vector3, q: Quaternion): void {
    const p = this.parent[i],
      b = this.bones[i]
    this.pos[i].copy(x)
    this.quat[i].copy(q)
    if (p < 0) {
      b.position.copy(x)
      b.quaternion.copy(q)
      return
    }
    _q.copy(this.quat[p]).invert()
    b.position.copy(x).sub(this.pos[p]).applyQuaternion(_q)
    b.quaternion.copy(_q).multiply(q)
  }
  /** Computes the world values from the parent-relative ones (bone.position and bone.quaternion) */
  follow(i: number, onlyPosition = false): void {
    const p = this.parent[i],
      b = this.bones[i]
    if (p < 0) {
      this.pos[i].copy(b.position)
      if (!onlyPosition) this.quat[i].copy(b.quaternion)
      return
    }
    this.pos[i].copy(b.position).applyQuaternion(this.quat[p]).add(this.pos[p])
    if (!onlyPosition) this.quat[i].copy(this.quat[p]).multiply(b.quaternion)
  }
  /** Returns the world position of a point attached to bone i, given by its bind pose position (m) */
  carry(i: number, rest: Vector3, out: Vector3): Vector3 {
    return out
      .copy(rest)
      .sub(this.restPos[i])
      .applyQuaternion(_q.copy(this.restQuat[i]).invert())
      .applyQuaternion(this.quat[i])
      .add(this.pos[i])
  }

  private torso(): void {
    const at = (x: number, y: number, z: number) => raw(x, y, z).multiplyScalar(MM)
    this.add('root', null, new Vector3())
    // The synsacrum and pelvis are fused. The lower back does not stretch or compress
    this.add('synsacrum', 'root', at(0, 3.5, -10))
    this.add('pelvis', 'synsacrum', at(0, 2, -7))
    this.add('thorax', 'synsacrum', at(0, 8, 4))
    this.add('ribcage', 'thorax', at(0, 1, 9))
    this.add('sternum', 'thorax', at(0, -3, 14))
    this.add('keel', 'sternum', at(0, -9, 19))
    for (const s of SIDES) {
      const k = signOf(s)
      this.add(`scapula${s}`, 'thorax', at(k * 6, 15, 8))
      this.add(`coracoid${s}`, 'thorax', at(k * 4, 4, 18))
      this.add(`furcula${s}`, 'thorax', at(k * 6, 13, 18))
    }
    // Cervical vertebrae. In the bind pose they run straight to the head, and solving the pose bends them into a gentle S
    const n = BONE.neckJoints
    const base = at(0, NECK_BASE.y, NECK_BASE.z),
      dir = at(0, HEAD.y, HEAD.z).sub(base).normalize()
    for (let i = 0; i < n; i++)
      this.add(`cervical${i}`, i ? `cervical${i - 1}` : 'thorax', base.clone().addScaledVector(dir, ((i * BONE.neck) / n) * MM))
    this.add('head', 'thorax', at(0, HEAD.y, HEAD.z))
    this.add('billUpper', 'head', at(0, 36.2, 40.2))
    this.add('jaw', 'head', at(0, 31.4, 30.5))
    this.add('tongue', 'jaw', at(0, 30.2, 35.5))
    this.add('throat', 'head', at(0, 24, 35))
    const eye = eyeFrame(),
      turn = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), eye.axis)
    eye.center.multiplyScalar(MM)
    for (const s of SIDES)
      for (const part of ['eye', 'lidUpper', 'lidLower', 'nictitans'])
        this.add(`${part}${s}`, 'head', s === 'L' ? eye.center : mirrorV(eye.center.clone()), s === 'L' ? turn : mirrorQ(turn.clone()))
    // Control points for the feather outline. Separate from the cervical vertebrae, they join the chest and head smoothly
    for (let i = 0; i < 4; i++) {
      const f = (i + 1) / 5
      this.add(`plume${i}`, 'thorax', at(0, 12 + 18.5 * f, 13.5 + 10 * f))
    }
    this.add('caudal', 'synsacrum', at(0, -7.5, -27))
    this.add('pygostyle', 'caudal', at(0, -13.5, -33.5))
    for (const s of SIDES) this.add(`tailRoot${s}`, 'pygostyle', at(signOf(s) * 0.6, -14.5, -34.5))
  }

  private leg(s: Side): void {
    const k = signOf(s),
      at = (p: readonly number[]) => raw(k * p[0], p[1], p[2]).multiplyScalar(MM),
      hinge = new Vector3(1, 0, 0),
      hip = at(LEG.hip),
      ankle = at(LEG.ankle),
      toe = raw(k * 9.3, LEG.sole + LEG.mtp, 11).multiplyScalar(MM),
      down = toe.clone().sub(ankle).normalize()
    toe.copy(ankle).addScaledVector(down, BONE.tarsus * MM)
    const knee = bend(hip, ankle, BONE.femur * MM, BONE.tibia * MM, new Vector3(k * 0.42, 0, 1), new Vector3())
    this.add(`femur${s}`, 'pelvis', hip, frame(knee.clone().sub(hip), hinge))
    this.add(`tibia${s}`, `femur${s}`, knee, frame(ankle.clone().sub(knee), hinge))
    this.add(`tarsus${s}`, `tibia${s}`, ankle, frame(down, hinge))
    TOES.forEach((t, i) => {
      const yaw = t.yaw * DEG * k,
        d = new Vector3(Math.sin(yaw), 0, Math.cos(yaw)),
        p = toe
          .clone()
          .addScaledVector(d, (i ? 0.7 : 0.5) * MM)
          .add(new Vector3([-0.45, -0.95, 0, 0.95][i] * k * MM, 0, 0))
      t.bones.forEach((len, j) => {
        // Shape on a flat surface. Drops slightly from the base to the claw tip
        const drop = (j === t.bones.length - 1 ? 0.16 : j === 0 ? 0.12 : 0.02) + (i ? 0 : 0.03),
          e = d.clone().addScaledVector(up, -drop).normalize()
        this.add(`toe${i + 1}${'abcde'[j]}${s}`, j ? `toe${i + 1}${'abcde'[j - 1]}${s}` : `tarsus${s}`, p, frame(e, up))
        p.addScaledVector(e, len * MM)
      })
    })
  }
}
/** The inverse matrix of a feather bone is the identity, so copy the bone matrix without multiplying */
class FeatherSkeleton extends Skeleton {
  private readonly plain: boolean[]
  constructor(bones: Bone[], inverses: Matrix4[], local: ReadonlySet<number>) {
    super(bones, inverses)
    this.plain = bones.map((_, i) => local.has(i))
  }
  override update(): void {
    const { bones, boneInverses, plain } = this,
      boneMatrices = this.boneMatrices!
    for (let i = 0; i < bones.length; i++)
      (plain[i] ? bones[i].matrixWorld : _m.multiplyMatrices(bones[i].matrixWorld, boneInverses[i])).toArray(boneMatrices, i * 16)
    if (this.boneTexture) this.boneTexture.needsUpdate = true
  }
}
const _m = new Matrix4(),
  _q = new Quaternion(),
  up = new Vector3(0, 1, 0),
  _d = new Vector3(),
  _s = new Vector3()

/** Position of the joint between two bones, bent toward pole. If b is out of reach, returns the position on the straightened limb */
export function bend(a: Vector3, b: Vector3, la: number, lb: number, pole: Vector3, out: Vector3): Vector3 {
  _d.subVectors(b, a)
  const len = Math.min(_d.length(), (la + lb) * 0.9995)
  _d.normalize()
  _s.copy(pole).addScaledVector(_d, -pole.dot(_d)).normalize()
  const x = (la * la - lb * lb + len * len) / (2 * len),
    h = Math.sqrt(Math.max(0, la * la - x * x))
  return out.copy(a).addScaledVector(_d, x).addScaledVector(_s, h)
}

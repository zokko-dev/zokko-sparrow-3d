import { Quaternion, Vector3 } from 'three'
import { MM } from './SparrowConfig.ts'
import { BodySpace, bodyQuat } from './math.ts'
import { C, FLUFF, wingPose, type Pose } from './SparrowPose.ts'
import { SparrowFootIK, type Support } from './SparrowFootIK.ts'
import { SparrowHead } from './SparrowHead.ts'
import type { SparrowModel } from './SparrowModel.ts'
import { SIDES, signOf, type Side } from './SparrowSkeleton.ts'
import { restTail } from './SparrowTail.ts'
import { restWing } from './SparrowWingRig.ts'

const X = new Vector3(1, 0, 0),
  Z = new Vector3(0, 0, 1),
  _q = new Quaternion(),
  _v = new Vector3()

/** Solves the pose array into bone, feather and material states */
export class SparrowPosture {
  readonly head: SparrowHead
  readonly feet: SparrowFootIK
  readonly wing: Record<Side, ReturnType<typeof restWing>> = { L: restWing(), R: restWing() }
  readonly tailPose = restTail()
  /** Conversion between rig and world coordinates (build) */
  readonly space = new BodySpace()
  private readonly trunk: number[]
  constructor(private readonly model: SparrowModel) {
    const { rig } = model
    this.head = new SparrowHead(rig, this.space)
    this.feet = new SparrowFootIK(rig, this.space)
    this.trunk = [
      'pelvis',
      'thorax',
      'ribcage',
      'sternum',
      'keel',
      ...SIDES.flatMap((s) => [`scapula${s}`, `coracoid${s}`, `furcula${s}`]),
    ].map((n) => rig.id(n))
  }

  /** World position of a point attached to bone i (given in the bind pose, m) */
  carry(i: number, rest: Vector3, out: Vector3): Vector3 {
    return this.space.toWorld(this.model.rig.carry(i, rest, out))
  }
  /** World position of bone i */
  at(i: number, out: Vector3): Vector3 {
    return this.space.toWorld(out.copy(this.model.rig.pos[i]))
  }

  /** Solves only the trunk and head. The simulation uses this to make decisions */
  core(p: Pose): void {
    const { rig, group, plumage } = this.model,
      { space } = this
    space.origin.set(p[C.x], p[C.y], p[C.z])
    space.scale = plumage.build
    group.scale.setScalar(space.scale)
    group.position.copy(space.origin).multiplyScalar(1 - space.scale)
    rig.place(0, _v.copy(space.origin), bodyQuat(p[C.yaw], p[C.pitch], p[C.roll], _q))
    rig.follow(rig.id('synsacrum'))
    const thorax = rig.id('thorax')
    rig.bones[thorax].quaternion.setFromAxisAngle(X, -p[C.chest])
    // On an inhale the sternum moves slightly forward and down, and the ribs slightly outward. The trunk as a whole does not scale
    const sternum = rig.id('sternum'),
      breath = p[C.breath]
    rig.bones[sternum].position
      .copy(rig.restPos[sternum])
      .sub(rig.restPos[thorax])
      .add(_v.set(0, -0.62, 0.36).multiplyScalar(breath * 0.75 * MM))
    const rib = rig.bones[rig.id('ribcage')]
    rib.scale.set(1 + 0.02 * breath, 1 + 0.008 * breath, 1)
    for (const i of this.trunk) rig.follow(i)
    this.head.solve(p)
  }

  solve(p: Pose, support: Record<Side, Support | null>, time: number): void {
    const { rig, wings, tail, materials } = this.model
    this.core(p)
    for (const s of SIDES) {
      wingPose(p, s, this.wing[s])
      // The scapula rotates a little as the wing rises
      const i = rig.id(`scapula${s}`)
      rig.bones[i].quaternion.setFromAxisAngle(Z, signOf(s) * this.wing[s].elevation * 0.12)
      rig.follow(i)
    }
    wings.solve(this.wing, materials.state)
    const t = this.tailPose
    t.pitch = p[C.tailPitch]
    t.yaw = p[C.tailYaw]
    t.roll = p[C.tailRoll]
    t.spread = p[C.tailSpread]
    t.bendUp = p[C.tailBendUp]
    t.bendSide = p[C.tailBendSide]
    t.length = this.model.plumage.tail
    tail.solve(t, materials.state)
    materials.featherData.needsUpdate = true
    this.feet.solve(p, support)

    const u = materials.uniforms
    FLUFF.forEach((n, i) => (u.uFluff.value[i] = p[C[n]]))
    u.uRuffle.value = p[C.ruffle]
    u.uWet.value = p[C.wet]
    u.uFold.value.set(this.wing.L.fold, this.wing.R.fold)
    u.uTuck.value = Math.min(this.wing.L.fold, this.wing.R.fold)
    u.uFlutter.value = p[C.flutter]
    u.uTime.value = time
    u.uLag.value.set(p[C.lagX], p[C.lagY], p[C.lagZ]).multiplyScalar(MM)
    materials.eye.uPupil.value = p[C.pupil]
    for (const n of this.model.nictitans) n.visible = p[C.nict] > 0.02
  }
}

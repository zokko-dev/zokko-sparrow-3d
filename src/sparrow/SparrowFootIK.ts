import { Quaternion, Vector3 } from 'three'
import { BONE, DEG, MM, TOES } from './SparrowConfig.ts'
import { clamp, frame, lerp, type BodySpace } from './math.ts'
import { C, footPos, footQuat, type Pose } from './SparrowPose.ts'
import { bend, SIDES, signOf, type Side, type SparrowSkeleton } from './SparrowSkeleton.ts'

/** A surface the foot touches. For ground and perches alike, only the distance from a point to the surface is used */
export interface Support {
  /** Distance to the surface (m). Positive = outside */
  distance(p: Vector3): number
}

const Y = new Vector3(0, 1, 0),
  _hip = new Vector3(),
  _foot = new Vector3(),
  _ankle = new Vector3(),
  _knee = new Vector3(),
  _axis = new Vector3(),
  _back = new Vector3(),
  _pole = new Vector3(),
  _hinge = new Vector3(),
  _d0 = new Vector3(),
  _u = new Vector3(),
  _p = new Vector3(),
  _e = new Vector3(),
  _n = new Vector3(),
  _w = new Vector3(),
  _f = new Quaternion(),
  _q = new Quaternion(),
  LEN = (BONE.femur + BONE.tibia) * MM

/** Length of the scaly part of the leg, below the ankle */
const SHIN = BONE.tarsus * MM

/** Leg inverse kinematics, and toes wrapping around the support */
export class SparrowFootIK {
  /** Whether each toe touches the surface (left 1 to 4, right 1 to 4), and the claw tip positions */
  readonly touching: Record<Side, boolean[]> = { L: [false, false, false, false], R: [false, false, false, false] }
  readonly claws: Record<Side, Vector3[]> = { L: TOES.map(() => new Vector3()), R: TOES.map(() => new Vector3()) }
  constructor(
    private readonly rig: SparrowSkeleton,
    private readonly space: BodySpace,
  ) {
    const ids = (s: Side) => TOES.map((toe, t) => toe.bones.map((_, j) => rig.id(`toe${t + 1}${'abcde'[j]}${s}`)))
    this.toeIds = { L: ids('L'), R: ids('R') }
  }
  private readonly toeIds: Record<Side, number[][]>
  /** Distance from a point in rig coordinates to a surface in the world, as a length in rig coordinates */
  private gap(support: Support, p: Vector3): number {
    return support.distance(this.space.toWorld(_w.copy(p))) / this.space.scale
  }

  solve(p: Pose, support: Record<Side, Support | null>): void {
    for (const s of SIDES) {
      this.leg(p, s)
      this.toes(p, s, support[s])
    }
  }

  private leg(p: Pose, s: Side): void {
    const { rig } = this,
      femur = rig.id(`femur${s}`),
      tibia = rig.id(`tibia${s}`),
      tarsus = rig.id(`tarsus${s}`),
      bodyQ = rig.quat[rig.id('pelvis')]
    rig.follow(femur)
    _hip.copy(rig.pos[femur])
    this.space.toRig(footPos(p, s, _foot))
    footQuat(p, s, _f)
    // Tarsus lean. It lies flatter as the leg folds and stands up toward the hip as the leg extends
    _axis.subVectors(_hip, _foot)
    const d = Math.max(_axis.length(), 1e-6)
    _axis.divideScalar(d)
    const f = clamp((d / MM - 23) / (57 - 23)),
      lean = lerp(78, 5, f) * DEG
    _back.set(0, 0, -1).applyQuaternion(bodyQ)
    _back.lerp(_n.set(0, 0, -1).applyQuaternion(_f), 0.5)
    _back.addScaledVector(_axis, -_back.dot(_axis)).normalize()
    _ankle
      .copy(_foot)
      .addScaledVector(_axis, Math.cos(lean) * SHIN)
      .addScaledVector(_back, Math.sin(lean) * SHIN)
    // If the thigh and lower leg cannot reach the ankle, move the ankle toward the hip (bones never stretch)
    _p.subVectors(_ankle, _hip)
    if (_p.length() > LEN * 0.999) {
      _ankle.copy(_hip).addScaledVector(_p.normalize(), LEN * 0.999)
      _e.subVectors(_ankle, _foot).setLength(SHIN)
      _ankle.copy(_foot).add(_e)
    }
    _pole.set(signOf(s) * 0.42, 0, 1).applyQuaternion(bodyQ)
    bend(_hip, _ankle, BONE.femur * MM, BONE.tibia * MM, _pole, _knee)
    _hinge.set(1, 0, 0).applyQuaternion(bodyQ)
    rig.turn(femur, frame(_p.subVectors(_knee, _hip), _hinge, _q))
    rig.follow(tibia)
    rig.turn(tibia, frame(_p.subVectors(_ankle, _knee), _hinge, _q))
    rig.follow(tarsus)
    _hinge.lerp(_n.set(1, 0, 0).applyQuaternion(_f), 0.6)
    rig.turn(tarsus, frame(_p.subVectors(_foot, rig.pos[tarsus]), _hinge, _q))
  }

  /**
   * Toes. Bends the joints in order from the base, stopping each at the angle where the end of its segment touches the surface.
   * The toes do not share one angle, so they wrap tightly around a thin branch and spread flatter on a thick branch or the ground.
   */
  private toes(p: Pose, s: Side, support: Support | null): void {
    const { rig } = this,
      k = signOf(s),
      contact = support ? clamp(p[C[`contact${s}`]]) : 0,
      curl = p[C[`curl${s}`]],
      spread = p[C[`spread${s}`]],
      grip = clamp(p[C[`grip${s}`]])
    this.space.toRig(footPos(p, s, _foot))
    footQuat(p, s, _f)
    TOES.forEach((toe, t) => {
      const wide = t === 0 ? 1 : 1 + 0.4 * spread,
        yaw = (t === 0 ? toe.yaw : toe.yaw * wide) * DEG * k
      _d0.set(Math.sin(yaw), 0, Math.cos(yaw)).applyQuaternion(_f)
      _u.copy(Y).applyQuaternion(_f)
      _p.set([-0.45, -0.95, 0, 0.95][t] * k * MM, 0, 0)
        .applyQuaternion(_f)
        .add(_foot)
        .addScaledVector(_d0, (t ? 0.7 : 0.5) * MM)
      let held = 0,
        free = -0.12 * spread,
        touch = false
      toe.bones.forEach((lenMm, j) => {
        const claw = j === toe.bones.length - 1,
          len = lenMm * MM * (claw ? 0.93 : 1),
          droop = claw ? 0.44 : 0,
          r = claw ? 0.00016 : (toe.radius * (1 - 0.16 * grip) + 0.12 * (1 - grip)) * MM,
          end = (a: number, l: number) =>
            _e
              .copy(_p)
              .addScaledVector(_d0, Math.cos(a) * l)
              .addScaledVector(_u, -Math.sin(a) * l)
        free += claw ? 0.12 + curl * 0.35 : 0.1 + curl * (t ? 0.62 : 0.85)
        let angle = free
        if (contact > 0 && support) {
          const over = (a: number) => {
            const tip = this.gap(support, end(a + droop, len)) - r
            // The claw is curved, so also check that its middle does not sink into the surface
            return claw
              ? Math.min(tip, this.gap(support, end(a + droop * 0.42, len * 0.5)) - toe.radius * 0.42 * MM)
              : Math.min(tip, this.gap(support, end(a, len * 0.55)) - r * 0.92)
          }
          let lo = held - (j ? 0.4 : 0.75),
            hi = held + (claw ? 0.75 : 1.3)
          if (over(lo) <= 0) held = lo
          else if (over(hi) > 0) {
            // The surface is too far away. Curl slightly, depending on grip strength
            held += claw ? 0.1 : 0.18 + 0.3 * grip
          } else {
            for (let i = 0; i < 11; i++) {
              const m = (lo + hi) / 2
              if (over(m) > 0) lo = m
              else hi = m
            }
            held = lo
            touch = true
          }
          angle = lerp(free, held, contact)
        }
        const c = Math.cos(angle),
          n = Math.sin(angle),
          id = this.toeIds[s][t][j]
        _e.copy(_d0).multiplyScalar(c).addScaledVector(_u, -n)
        _n.copy(_u).multiplyScalar(c).addScaledVector(_d0, n)
        rig.place(id, _p, frame(_e, _n, _q))
        // The claw is curved, so add its droop to get the tip position
        if (claw) this.space.toWorld(this.claws[s][t].copy(end(angle + droop, len)))
        else _p.addScaledVector(_e, lenMm * MM)
      })
      // While the foot rolls over its extended toes, only the claw tips touch the ground
      this.touching[s][t] = contact > 0.5 ? touch : contact > 0 && t > 0 && !!support && support.distance(this.claws[s][t]) < 0.0012
    })
  }
}

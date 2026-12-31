import { Quaternion, Vector3 } from 'three'
import { BODY_TILT, BONE, DEG, FLIGHT, MM } from './SparrowConfig.ts'
import type { CellName } from './SparrowFeatherAtlas.ts'
import { clamp, frame, lerp, mirrorQ, mirrorV, Rng, step } from './math.ts'
import { FOLDED, SIDES, type Side, type SparrowSkeleton } from './SparrowSkeleton.ts'
import { onFoldedWing, raw } from './SparrowShape.ts'

/** Feather type. Sets the color in the debug view and how the feather bends */
export type Row = 'P' | 'S' | 'T' | 'PC' | 'GC' | 'MC' | 'LC' | 'AL' | 'SC' | 'R'
/** A feather with a bone of its own */
export interface RigFeather {
  id: number
  name: string
  row: Row
  /** Number within the row (from 1) */
  order: number
  side: Side
  bone: number
  cell: CellName
  /** Total length and width (mm) */
  length: number
  width: number
  /** In-plane curve of the shaft (mm, measured at the tip). Positive is backward */
  curve: number
  /** Camber across the width (mm) */
  camber: number
  /** Bulge at mid-length (mm), with the wing spread and folded */
  sag: [number, number]
}

interface Slot extends RigFeather {
  pos: Vector3
  posFold: Vector3
  ext: Quaternion
  fold: Quaternion
  /** Which joint's opening the feather follows. 0 = wrist, 1 = elbow, 2 = shoulder */
  follow: number
}

/** Pose of one wing. Angles are in radians with the same sign on both sides (positive = up, forward, leading edge up) */
export interface WingPose {
  /** Shoulder fold. 0 = in flight, 1 = against the body */
  fold: number
  /** Elbow and wrist extension. 1 = fully extended */
  elbow: number
  wrist: number
  elevation: number
  sweep: number
  twist: number
  handElevation: number
  handTwist: number
  alula: number
  /** Feather tip bend (mm, at the tip of a 60 mm feather). Positive = dorsal */
  bend: number
  /** Twist of the outer feathers */
  washout: number
  /** Extra spacing between feathers. 0 = normal */
  slots: number
}
export const restWing = (): WingPose => ({
  fold: 1, elbow: 0, wrist: 0, elevation: 0, sweep: 0, twist: 0, handElevation: 0, handTwist: 0, alula: 0, bend: 0, washout: 0, slots: 0,
}) // prettier-ignore

const T = BODY_TILT * DEG
/** Trunk axes: forward, dorsal, left */
export const FWD = new Vector3(0, Math.sin(T), Math.cos(T))
export const DORSAL = new Vector3(0, Math.cos(T), -Math.sin(T))
export const LEFT = new Vector3(1, 0, 0)
const inPlane = (deg: number, out = new Vector3()) =>
  out.copy(LEFT).multiplyScalar(Math.cos(deg * DEG)).addScaledVector(FWD, Math.sin(deg * DEG)) // prettier-ignore
/** Directions of the humerus, forearm and hand with the wing spread (degrees forward from straight sideways) */
const SPREAD = { humerus: -26, ulna: 20, hand: -7 } as const

/** Feather directions with the wing spread (degrees). P1 to P10, S1 to S9 */
const P_ANGLE = [-68, -61, -54, -47, -40, -33, -26.5, -20.5, -15, -10]
const S_ANGLE = [-75, -79, -82.5, -86, -89.5, -93, -98, -104, -112]
/** Feather roots, as distance from the wrist (mm) */
const P_ROOT = [0.6, 1.6, 2.6, 3.7, 4.8, 5.8, 6.8, 7.7, 8.6, 9.2]
const S_ROOT = [1, 3.8, 6.6, 9.4, 12.2, 14.8, 16.8, 18.8, 20.6]
/** Feather tips with the wing folded: distance a along the wing axis and distance b toward the back (mm) */
const P_TIP: readonly [number, number][] = [
  [53.6, 1.9], [56.5, 1.5], [58.8, 1.1], [61.4, 0.7], [64.4, 0.3], [66.6, -0.1], [67.4, -0.45], [67.6, -0.8], [66.2, -1.2], [19.5, -1.8],
] // prettier-ignore
const S_TIP: readonly [number, number][] = [
  [51.5, 2.3], [54, 2.7], [55.8, 3.1], [57.0, 3.6], [57.4, 4.2], [57.0, 4.9], [55.4, 6.0], [51.0, 7.8], [44.8, 9.8],
] // prettier-ignore

const _q = new Quaternion(),
  _r = new Quaternion(),
  _v = new Vector3()

/** Moves the shoulder, elbow, wrist, outer wing and alula together with the feathers attached to them */
export class SparrowWingRig {
  readonly feathers: RigFeather[] = []
  private readonly slots: Record<Side, Slot[]> = { L: [], R: [] }
  private readonly bones: Record<Side, Record<'humerus' | 'ulna' | 'radius' | 'hand' | 'digit' | 'alula' | 'patagium', number>>
  private readonly qExt: [Quaternion, Quaternion, Quaternion]
  private readonly qFold: [Quaternion, Quaternion, Quaternion]
  /** Feathers are registered in the coordinates of their own root, so that their inverse bind matrices are identity */
  constructor(
    private readonly rig: SparrowSkeleton,
    nextId: () => number,
  ) {
    // Solve the bone poses for the left side only and mirror them across the midplane for the right
    const at = (p: readonly number[]) => raw(p[0], p[1], p[2]),
      S = at(FOLDED.shoulder),
      n = new Vector3(),
      surf = (a: number, b: number, h: number, out = new Vector3()) => onFoldedWing(a, b, h, out, n)
    // Wing spread (bind pose)
    const dH = inPlane(SPREAD.humerus),
      dU = inPlane(SPREAD.ulna),
      dW = inPlane(SPREAD.hand),
      E = S.clone().addScaledVector(dH, BONE.humerus),
      W = E.clone().addScaledVector(dU, BONE.ulna),
      D = W.clone().addScaledVector(dW, BONE.hand),
      qH = frame(dH, DORSAL),
      qU = frame(dU, DORSAL),
      qW = frame(dW, DORSAL)
    // Wing folded
    const eF = at(FOLDED.elbow),
      wF = at(FOLDED.wrist),
      nH = (surf(10, 11, 0), n.clone()),
      nU = (surf(9, 5.5, 0), n.clone()),
      tip = surf(18, -0.6, 0.2),
      nW = (surf(9, -0.4, 0), n.clone()),
      fH = frame(eF.clone().sub(S), nH),
      fU = frame(wF.clone().sub(eF), nU),
      fW = frame(tip.clone().sub(wF), nW),
      rel = (a: Quaternion, b: Quaternion) => a.clone().invert().multiply(b)
    this.qExt = [qH, rel(qH, qU), rel(qU, qW)]
    this.qFold = [fH, rel(fH, fU), rel(fU, fW)]
    // Elbow and wrist of the folded wing, as determined by the bone lengths
    const E1 = S.clone().addScaledVector(new Vector3(0, 1, 0).applyQuaternion(fH), BONE.humerus),
      W1 = E1.clone().addScaledVector(new Vector3(0, 1, 0).applyQuaternion(fU), BONE.ulna)

    for (const s of SIDES) {
      const m = s === 'L' ? (v: Vector3) => v.clone().multiplyScalar(MM) : (v: Vector3) => mirrorV(v.clone().multiplyScalar(MM)),
        r = s === 'L' ? (q: Quaternion) => q.clone() : (q: Quaternion) => mirrorQ(q.clone())
      rig.add(`humerus${s}`, 'thorax', m(S), r(qH))
      rig.add(`ulna${s}`, `humerus${s}`, m(E), r(qU))
      rig.add(`radius${s}`, `ulna${s}`, m(E.clone().addScaledVector(FWD, 1.3)), r(qU))
      rig.add(`hand${s}`, `ulna${s}`, m(W), r(qW))
      rig.add(`digit${s}`, `hand${s}`, m(D), r(qW))
      rig.add(`alula${s}`, `hand${s}`, m(W.clone().addScaledVector(dW, 1.6).addScaledVector(FWD, 1.3)), r(qW))
      // Control point that supports the leading edge of the propatagium between the shoulder and the wrist
      rig.add(`patagium${s}`, 'thorax', m(S.clone().add(W).multiplyScalar(0.5)), r(qH))
    }
    const pick = (s: Side) => ({
      humerus: rig.id(`humerus${s}`),
      ulna: rig.id(`ulna${s}`),
      radius: rig.id(`radius${s}`),
      hand: rig.id(`hand${s}`),
      digit: rig.id(`digit${s}`),
      alula: rig.id(`alula${s}`),
      patagium: rig.id(`patagium${s}`),
    })
    this.bones = { L: pick('L'), R: pick('R') }

    // Vary the direction and length of the small feathers slightly so they do not line up like roof tiles
    const rng = new Rng(4211)
    type Host = 'hand' | 'ulna' | 'alula' | 'thorax'
    const hosts: Record<Host, { x: Vector3; q: Quaternion; x1: Vector3; q1: Quaternion }> = {
      hand: { x: W, q: qW, x1: W1, q1: fW },
      ulna: { x: E, q: qU, x1: E1, q1: fU },
      alula: { x: W.clone().addScaledVector(dW, 1.6).addScaledVector(FWD, 1.3), q: qW, x1: new Vector3(), q1: fW },
      thorax: { x: raw(0, 8, 4), q: new Quaternion(), x1: raw(0, 8, 4), q1: new Quaternion() },
    }
    hosts.alula.x1.copy(hosts.alula.x).sub(W).applyQuaternion(qW.clone().invert()).applyQuaternion(fW).add(W1)
    const make = (o: {
      name: string
      row: Row
      order: number
      host: Host
      cell: CellName
      length: number
      width: number
      curve?: number
      camber?: number
      follow: number
      /** Root in bone coordinates (x = toward the leading edge, y = along the bone, z = dorsal) */
      root: Vector3
      /** Direction with the wing spread, and roll about the shaft (degrees) */
      angle: number
      /** Angle that raises the tip dorsally with the wing spread, so it does not sink into the feathers below (degrees) */
      pitch?: number
      roll?: number
      sag?: number
      tip: readonly [number, number]
      lift: number
      /** Root with the wing folded, in surface coordinates. If omitted, the root stays where it attaches to the bone */
      baseFold?: readonly [number, number, number]
      thoraxExt?: { shift: Vector3; angle: number }
    }) => {
      const loose = o.row === 'LC' ? 1 : o.row === 'SC' ? 0.8 : o.row === 'MC' || o.row === 'GC' ? 0.35 : 0
      if (loose) {
        const [a, b] = o.tip
        o.tip = [a + rng.range(-0.7, 0.7) * loose, b + rng.range(-0.75, 0.75) * loose]
        o.angle += rng.range(-6, 6) * loose
        o.length *= 1 + rng.range(-0.07, 0.07) * loose
        o.lift += rng.range(-0.12, 0.18) * loose
      }
      const h = hosts[o.host],
        inv1 = h.q1.clone().invert()
      // Wing folded. Point from the root to the target tip, with the dorsal side along the surface normal
      const base = o.baseFold ? surf(...o.baseFold) : o.root.clone().applyQuaternion(h.q1).add(h.x1),
        end = surf(o.tip[0], o.tip[1], o.lift),
        // In surface coordinates, the root is one feather length short of the tip
        mid = surf(o.tip[0] - o.length * 0.5, o.tip[1] + (o.baseFold ? (o.baseFold[1] - o.tip[1]) * 0.5 : 0), o.lift * 0.92),
        normal = n.clone(),
        dir = end.clone().sub(base).normalize(),
        q1 = frame(dir, normal),
        zAxis = new Vector3(0, 0, 1).applyQuaternion(q1),
        chord = base.clone().addScaledVector(dir, o.length * 0.5),
        sagFold = clamp(mid.sub(chord).dot(zAxis), -0.02 * o.length, 0.11 * o.length)
      // Wing spread
      let q0: Quaternion, x0: Vector3
      if (o.host === 'thorax') {
        const e = o.thoraxExt!
        q0 = new Quaternion().setFromAxisAngle(DORSAL, e.angle * DEG).multiply(q1)
        x0 = base.clone().add(e.shift)
      } else {
        const d = inPlane(o.angle)
          .multiplyScalar(Math.cos((o.pitch ?? 0) * DEG))
          .addScaledVector(DORSAL, Math.sin((o.pitch ?? 0) * DEG))
        const up = DORSAL.clone().applyAxisAngle(d, (o.roll ?? 0) * DEG)
        q0 = frame(d, up)
        x0 = o.root.clone().applyQuaternion(h.q).add(h.x)
      }
      const inv0 = h.q.clone().invert(),
        pos = x0.clone().sub(h.x).applyQuaternion(inv0),
        posFold = base.clone().sub(h.x1).applyQuaternion(inv1)
      for (const s of SIDES) {
        const m = s === 'L' ? (v: Vector3) => v.clone().multiplyScalar(MM) : (v: Vector3) => mirrorV(v.clone().multiplyScalar(MM)),
          r = s === 'L' ? (q: Quaternion) => q.clone() : (q: Quaternion) => mirrorQ(q.clone())
        const slot: Slot = {
          id: nextId(),
          name: `${o.name}${s}`,
          row: o.row,
          order: o.order,
          side: s,
          bone: -1,
          cell: o.cell,
          length: o.length,
          width: o.width,
          curve: o.curve ?? 0,
          camber: o.camber ?? 0.5,
          sag: [o.sag ?? o.length * 0.03, sagFold],
          pos: m(pos),
          posFold: m(posFold),
          ext: r(inv0.clone().multiply(q0)),
          fold: r(inv1.clone().multiply(q1)),
          follow: o.follow,
        }
        slot.bone = rig.addLocal(slot.name, o.host === 'thorax' ? 'thorax' : `${o.host}${s}`, slot.pos, slot.ext)
        this.slots[s].push(slot)
        this.feathers.push(slot)
      }
    }

    FLIGHT.P.forEach((length, i) => {
      const k = i + 1,
        small = k === 10,
        cell: CellName = small ? 'P10' : k === 9 ? 'P9' : k >= 6 ? 'P678' : 'P15'
      make({
        name: `P${k}`, row: 'P', order: k, host: 'hand', cell, length, width: small ? 2.4 : [8.6, 8.5, 8.4, 8.2, 8.0, 7.8, 7.6, 7.3, 6.6][i],
        curve: small ? 0 : 3.4 - i * 0.12, camber: 0.55, follow: 0,
        root: new Vector3(-0.5, P_ROOT[i], 0.25 - i * 0.05), angle: P_ANGLE[i], roll: 5, sag: length * 0.022,
        tip: P_TIP[i], lift: 1.25 - i * 0.1,
      }) // prettier-ignore
      if (small) return
      const len = [13.2, 14, 14.6, 15.2, 15.8, 16, 16, 15.4, 14][i]
      make({
        name: `PC${k}`, row: 'PC', order: k, host: 'hand', cell: 'PC', length: len, width: 4.9, curve: 1.1, camber: 0.5, follow: 0,
        root: new Vector3(0.1, P_ROOT[i] - 0.3, 0.95), angle: P_ANGLE[i] + 3, pitch: 5, roll: 6, sag: len * 0.05,
        tip: [P_ROOT[i] + len * 0.98, -1.5 + (9 - k) * 0.42], lift: 1.75 - i * 0.05,
      }) // prettier-ignore
    })
    FLIGHT.S.forEach((length, i) => {
      const k = i + 1,
        tertial = k >= 7
      make({
        name: `S${k}`, row: tertial ? 'T' : 'S', order: k, host: 'ulna', cell: tertial ? (`S${k}` as CellName) : k <= 3 ? 'S13' : 'S46', length,
        width: [9.2, 9.2, 9.3, 9.4, 9.4, 9.6, 10.8, 10.8, 9.8][i], curve: tertial ? 1.6 : 2.4, camber: tertial ? 1.0 : 0.7,
        follow: tertial ? 1.2 + (k - 7) * 0.3 : i * 0.12,
        root: new Vector3(-0.8, BONE.ulna - S_ROOT[i], 0.35 + i * 0.05), angle: S_ANGLE[i], roll: 5 + (tertial ? 3 : 0), pitch: tertial ? 1.5 : 0, sag: length * 0.024,
        tip: S_TIP[i], lift: 1.35 + i * 0.13 + (tertial ? 0.25 + (k - 7) * 0.12 : 0),
      }) // prettier-ignore
    })
    for (let j = 0; j < 10; j++) {
      const len = 20.6 - j * 0.22
      make({
        name: `GC${j + 1}`, row: 'GC', order: j + 1, host: 'ulna', cell: j < 6 ? 'GCO' : 'GCI', length: len, width: 8.2, curve: 0.9, camber: 0.9,
        follow: Math.min(1.4, j * 0.14), root: new Vector3(0.1, BONE.ulna - 0.4 - j * 2.1, 1.3), angle: -76 - j * 3, pitch: 5.5, roll: 7, sag: len * 0.05,
        tip: [21 + j * 1.72, -2.9 + j * 1.42], lift: 2.45 + j * 0.06,
      }) // prettier-ignore
    }
    for (let j = 0; j < 8; j++) {
      make({
        name: `MC${j + 1}`, row: 'MC', order: j + 1, host: 'ulna', cell: j % 2 ? 'MC1' : 'MC0', length: 11, width: 7.2, curve: 0.4, camber: 0.9,
        follow: Math.min(1.4, j * 0.18), root: new Vector3(1.4, BONE.ulna + 0.2 - j * 2.7, 1.9), angle: -80 - j * 3, pitch: 9, roll: 8, sag: 0.6,
        tip: [10.4 + j * 2.12, -1.2 + j * 1.42], lift: 2.85 + j * 0.05, baseFold: [0.6 + j * 2.12, -0.5 + j * 1.45, 1.4],
      }) // prettier-ignore
    }
    ;[10, 10, 9, 7].forEach((n0, r) => {
      for (let j = 0; j < n0; j++) {
        const a = 7.6 - r * 0.8 + j * 1.68,
          b = 0.2 + r * 1.75 + j * 1.05,
          len = 7.4 - r * 0.4
        make({
          name: `LC${r + 1}_${j + 1}`, row: 'LC', order: r * 10 + j + 1, host: 'ulna', cell: (r + j) % 2 ? 'LC1' : 'LC0', length: len, width: 4.9 - r * 0.2, camber: 0.6,
          follow: Math.min(1.5, 0.15 + j * 0.15), root: new Vector3(3.0 + r * 1.75 + j * (0.16 + r * 0.22), BONE.ulna + 0.6 - j * 2.3, 2.2 - r * 0.2), angle: -82 - j * 2.6, pitch: 7, roll: 9, sag: 0.5,
          tip: [a, b], lift: 3.0 + r * 0.1, baseFold: [a - len * 0.92, b + 0.25, 1.4 + r * 0.12],
        }) // prettier-ignore
      }
    })
    ;[8, 10.6, 13.2].forEach((len, j) => {
      make({
        name: `AL${j + 1}`, row: 'AL', order: j + 1, host: 'alula', cell: 'AL', length: len, width: 3.9 + j * 0.3, curve: 0.7, camber: 0.5, follow: 0,
        root: new Vector3(0.5 - j * 0.25, -0.4 + j * 0.3, 0.9 - j * 0.12), angle: -13 - j * 5, roll: 4, sag: 0.5,
        tip: [len + 1.6, -2.9 + j * 0.55], lift: 1.9 - j * 0.1,
      }) // prettier-ignore
    })
    const scap: readonly (readonly [number, number, number])[] = [
      [15, 9.2, 13], [19, 9.9, 13.6], [23, 10.6, 14.4], [27, 11.3, 15], [31, 12.0, 15.4], [35, 12.7, 15], [38.5, 13.6, 14.5],
      [11, 11.4, 12], [15, 12.1, 12.8], [19, 12.8, 13.4], [23, 13.5, 14], [27, 14.2, 14.2], [31, 14.9, 14], [35, 15.4, 13.4],
      [8, 13.8, 11], [12, 14.6, 11.6], [16, 15.4, 12.2], [20, 16.1, 12.6], [24, 16.8, 12.6], [28, 17.4, 12.2],
    ] // prettier-ignore
    scap.forEach(([a, b, len], j) => {
      const r = j < 7 ? 0 : j < 14 ? 1 : 2
      make({
        name: `SC${j + 1}`, row: 'SC', order: j + 1, host: 'thorax', cell: (`SC${(j * 3) % 4}`) as CellName, length: len, width: 5.8 - r * 0.4, camber: 0.8, follow: 2,
        root: new Vector3(), angle: 0, tip: [a, b], lift: 3.35 + r * 0.1, baseFold: [a - len * 0.93, b - 0.4, 1.5],
        thoraxExt: { shift: new Vector3(1.6 - r * 0.6, 0, 0).addScaledVector(DORSAL, -1.0 + r * 0.3), angle: 9 - r * 3 },
      }) // prettier-ignore
    })
  }

  /**
   * Moves the bones and feathers of both wings. Feather lengths stay fixed: only joint folding and feather overlap change the wing shape.
   * state holds [bulge, tip bend, twist, overlap thickness] for each feather (lengths in m).
   */
  solve(pose: Record<Side, WingPose>, state: Float32Array): void {
    const { rig } = this
    for (const s of SIDES) {
      const p = pose[s],
        b = this.bones[s],
        mir = s === 'R'
      // Shoulder. Interpolate between the spread pose, moved in the flapping plane, and the pose folded against the body
      const up = p.elevation
      _r.setFromAxisAngle(LEFT, -p.twist)
      _r.premultiply(_q.setFromAxisAngle(FWD, up))
      _r.premultiply(_q.setFromAxisAngle(DORSAL, -p.sweep)).multiply(this.qExt[0])
      _q.setFromAxisAngle(FWD, up * 0.35).multiply(this.qFold[0])
      _r.slerp(_q, clamp(p.fold))
      set(rig, b.humerus, mir ? mirrorQ(_r) : _r)
      _r.copy(this.qFold[1]).slerp(this.qExt[1], clamp(p.elbow))
      set(rig, b.ulna, mir ? mirrorQ(_r) : _r)
      _r.copy(this.qFold[2]).slerp(this.qExt[2], clamp(p.wrist))
      _r.multiply(_q.setFromAxisAngle(_v.set(1, 0, 0), p.handElevation)).multiply(_q.setFromAxisAngle(_v.set(0, 1, 0), p.handTwist))
      set(rig, b.hand, mir ? mirrorQ(_r) : _r)
      _r.setFromAxisAngle(_v.set(1, 0, 0), p.handElevation * 0.35)
      set(rig, b.digit, mir ? mirrorQ(_r) : _r)
      // The alula lifts off the leading edge and moves slightly forward
      _r.setFromAxisAngle(_v.set(1, 0, 0), p.alula * 0.42).multiply(_q.setFromAxisAngle(_v.set(0, 0, 1), -p.alula * 0.3))
      set(rig, b.alula, mir ? mirrorQ(_r) : _r)
      // The radius slides toward the wrist when the elbow bends
      const radius = rig.bones[b.radius]
      radius.position.y = lerp(1.3, 0, p.elbow) * MM
      rig.follow(b.radius)
      // The leading edge of the propatagium follows the midpoint between the shoulder and the wrist.
      // On a folded wing it slackens and slips in behind the breast feathers, so it stays covered when the head turns over the back
      _v.set(mir ? 3 : -3, 0, -6)
        .multiplyScalar(MM * step(0.7, 0.95, p.fold))
        .applyQuaternion(rig.quat[rig.id('thorax')])
        .addScaledVector(rig.pos[b.humerus], 0.5)
        .addScaledVector(rig.pos[b.hand], 0.5)
      rig.place(b.patagium, _v, rig.quat[b.humerus])

      const wr = clamp(p.wrist),
        el = clamp(p.elbow),
        sh = clamp(1 - p.fold)
      for (const f of this.slots[s]) {
        const open = f.follow < 1 ? lerp(wr, el, f.follow) : lerp(el, sh, Math.min(1, f.follow - 1)),
          bone = rig.bones[f.bone]
        bone.position.lerpVectors(f.posFold, f.pos, open)
        bone.quaternion.copy(f.fold).slerp(f.ext, open)
        const rel = f.length / 60,
          o = f.id * 4,
          primary = f.row === 'P' ? step(0, 8, f.order) : 0
        if (f.row === 'P' && p.slots) {
          // Gaps between the wingtip feathers. The feathers stay in numerical order
          bone.quaternion.multiply(_q.setFromAxisAngle(_v.set(0, 0, 1), (mir ? -1 : 1) * p.slots * 0.05 * (f.order - 5)))
        }
        state[o] = lerp(f.sag[1], f.sag[0], open) * MM
        state[o + 1] = p.bend * rel * rel * (0.5 + 0.5 * primary) * open * MM
        state[o + 2] = p.washout * open * (0.35 + 0.65 * primary)
        state[o + 3] = lerp(1, 0.25, open)
      }
    }
  }
}

/** Sets the rotation relative to the parent and updates the world values */
function set(rig: SparrowSkeleton, i: number, q: Quaternion): void {
  rig.bones[i].quaternion.copy(q)
  rig.follow(i)
}

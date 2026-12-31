import { type PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { DIM, GRAVITY, TOES } from '../sparrow/SparrowConfig.ts'
import { ROW_COLORS } from '../sparrow/SparrowMaterials.ts'
import { C } from '../sparrow/SparrowPose.ts'
import { SIDES } from '../sparrow/SparrowSkeleton.ts'
import type { Sparrow } from '../sparrow/Sparrow.ts'
import { t } from './i18n.ts'
import type { Stage } from './Stage.ts'

export type DebugKey = 'bones' | 'axes' | 'ik' | 'contact' | 'perch' | 'gaze' | 'trail' | 'force' | 'wingtip' | 'hit'
export const DEBUG: Record<DebugKey, string> = {
  bones: 'Bones and joints', axes: 'Joint axes', ik: 'Leg IK targets', contact: 'Foot contacts and toes', perch: 'Perch center line and grip', gaze: 'Gaze and bill target',
  trail: 'Center of mass path and velocity', force: 'Ground and air forces', wingtip: 'Wing tip path', hit: 'Collision shapes',
} // prettier-ignore

const _a = new Vector3(),
  _b = new Vector3(),
  _c = new Vector3(),
  _q = new Quaternion()
const MAIN =
  /^(root|synsacrum|pelvis|thorax|cervical|head|billUpper|jaw|humerus|ulna|hand|digit|femur|tibia|tarsus|toe|caudal|pygostyle|sternum|keel)/

/** Debug lines and text, drawn on a 2D canvas laid over the 3D view */
export class Overlay {
  readonly canvas = document.createElement('canvas')
  readonly on: Record<DebugKey, boolean> = {
    bones: false,
    axes: false,
    ik: false,
    contact: false,
    perch: false,
    gaze: false,
    trail: false,
    force: false,
    wingtip: false,
    hit: false,
  }
  /** Show the feather numbers (P, S, T, R) */
  labels = false
  private readonly g: CanvasRenderingContext2D
  private readonly trail: Vector3[] = []
  private readonly tips: Record<'L' | 'R', Vector3[]> = { L: [], R: [] }
  private drawn = false
  constructor(
    private readonly sparrow: Sparrow,
    private readonly stage: Stage,
    private readonly camera: PerspectiveCamera,
  ) {
    this.g = this.canvas.getContext('2d')!
    this.canvas.className = 'overlay'
  }
  resize(w: number, h: number, ratio: number): void {
    this.w = w
    this.h = h
    this.ratio = ratio
    this.open(this.drawn)
  }
  /** Sizes the canvas to the screen. While there is nothing to draw, it is hidden and shrunk to save memory and compositing. */
  private open(on: boolean): void {
    const { canvas, ratio } = this
    canvas.hidden = !on
    canvas.width = on ? this.w * ratio : 1
    canvas.height = on ? this.h * ratio : 1
    if (on) this.g.setTransform(ratio, 0, 0, ratio, 0, 0)
  }
  private ratio = 1
  private w = 1
  private h = 1
  private project(p: Vector3): [number, number] | null {
    _c.copy(p).project(this.camera)
    return _c.z > 1 || _c.z < -1 ? null : [((_c.x + 1) / 2) * this.w, ((1 - _c.y) / 2) * this.h]
  }
  private line(a: Vector3, b: Vector3, color: string, width = 1.5): void {
    const p = this.project(a),
      q = this.project(b)
    if (!p || !q) return
    this.g.strokeStyle = color
    this.g.lineWidth = width
    this.g.beginPath()
    this.g.moveTo(...p)
    this.g.lineTo(...q)
    this.g.stroke()
  }
  private dot(a: Vector3, color: string, r = 3): void {
    const p = this.project(a)
    if (!p) return
    this.g.fillStyle = color
    this.g.beginPath()
    this.g.arc(p[0], p[1], r, 0, 7)
    this.g.fill()
  }
  private text(a: Vector3, t: string, color = '#1d2a33', dx = 6, dy = -4): void {
    const p = this.project(a)
    if (!p) return
    this.g.font = '11px ui-monospace, Menlo, monospace'
    this.g.lineWidth = 3
    this.g.strokeStyle = 'rgba(255,255,255,.85)'
    this.g.strokeText(t, p[0] + dx, p[1] + dy)
    this.g.fillStyle = color
    this.g.fillText(t, p[0] + dx, p[1] + dy)
  }

  /** Records the paths. Called separately from drawing, only when time advances. */
  record(): void {
    const s = this.sparrow,
      keep = (l: Vector3[], p: Vector3, n: number) => {
        if (l.length && l[l.length - 1].distanceTo(p) > 0.3) l.length = 0
        l.push(p.clone())
        if (l.length > n) l.shift()
      }
    if (this.on.trail) keep(this.trail, s.loco.pos, 240)
    else this.trail.length = 0
    if (this.on.wingtip) this.sparrow.object.updateMatrixWorld(true)
    for (const k of SIDES) {
      if (!this.on.wingtip) this.tips[k].length = 0
      else keep(this.tips[k], this.tip(k), 260)
    }
  }
  private tip(k: 'L' | 'R'): Vector3 {
    const { rig } = this.sparrow.model,
      b = rig.bones[rig.id(`P8${k}`)]
    return _a.set(0, 0.0605, 0).applyQuaternion(b.getWorldQuaternion(_q)).add(b.getWorldPosition(_b))
  }

  draw(): void {
    const any = this.labels || Object.values(this.on).some(Boolean),
      { g, on, sparrow: s } = this
    if (any !== this.drawn) this.open((this.drawn = any))
    if (!any) return
    g.clearRect(0, 0, this.w, this.h)
    const { rig } = s.model,
      { loco, flight, posture } = s,
      at = (i: number) => posture.at(i, new Vector3())
    if (on.bones || on.axes)
      rig.names.forEach((n, i) => {
        if (!MAIN.test(n)) return
        const p = rig.parent[i]
        if (on.bones) {
          if (p > 0) this.line(at(p), at(i), 'rgba(30,60,90,.75)', 1.4)
          this.dot(at(i), '#d0562f', 2.2)
        }
        if (on.axes && /humerus|ulna|hand|femur|tibia|tarsus|head|thorax/.test(n))
          for (const [ax, col] of [
            [[1, 0, 0], '#c0392b'],
            [[0, 1, 0], '#2e8b57'],
            [[0, 0, 1], '#2c5fa8'],
          ] as const)
            // prettier-ignore
            this.line(at(i), _a.set(...(ax as [number, number, number])).multiplyScalar(0.007).applyQuaternion(rig.quat[i]).add(at(i)), col, 1.6)
      })
    if (on.ik)
      for (const k of SIDES) {
        const f = loco.feet[k]
        this.line(at(rig.id(`femur${k}`)), f.position, 'rgba(120,70,160,.6)', 1)
        this.dot(f.position, '#7846a0', 4)
        this.text(f.position, `IK ${k}`, '#5a3480')
      }
    if (on.contact)
      for (const k of SIDES) {
        posture.feet.claws[k].forEach((c, i) => this.dot(c, posture.feet.touching[k][i] ? '#1f8a4c' : '#b8b2a8', 3))
        const n = posture.feet.touching[k].filter(Boolean).length
        this.text(loco.feet[k].position, `${k} ${t(loco.feet[k].planted ? 'down' : 'lifted')} ${n}/${TOES.length}`, '#14603a', 8, 14)
      }
    if (on.perch) {
      for (const t of this.stage.twigs) {
        t.offset(loco.time, _b)
        this.line(_a.copy(t.a).add(_b), new Vector3().copy(t.b).add(_b), '#a0522d', 1)
      }
      if (loco.perch) this.text(loco.feet.L.position, t('Grip {0} %', (100 * loco.feet.L.grip).toFixed(0)), '#7a3d1f', 8, 28)
    }
    if (on.gaze) {
      const head = at(rig.id('head'))
      for (const k of SIDES) {
        const e = rig.id(`eye${k}`)
        this.line(
          at(e),
          _a
            .set(k === 'L' ? 1 : -1, 0, 0)
            .applyQuaternion(rig.quat[e])
            .multiplyScalar(0.06)
            .add(at(e)),
          'rgba(30,110,160,.6)',
          1,
        )
      }
      if (s.anim.gaze.point) this.line(head, s.anim.gaze.point, 'rgba(200,120,20,.7)', 1)
      const tip = posture.head.billTip
      this.dot(tip, '#c0392b', 3)
      if (s.displayed[C.reach] > 0.01) {
        _a.set(s.displayed[C.billX], s.displayed[C.billY], s.displayed[C.billZ])
        const goal = _a.clone()
        this.dot(goal, '#2c5fa8', 3)
        this.line(tip, goal, '#c0392b', 1)
        this.text(goal, t('{0} mm to target', (posture.head.billError * 1000).toFixed(2)))
      }
    }
    if (on.trail) {
      for (let i = 1; i < this.trail.length; i++) this.line(this.trail[i - 1], this.trail[i], 'rgba(20,90,140,.55)', 1.5)
      this.dot(loco.pos, '#145a8c', 4)
      this.line(loco.pos, _a.copy(loco.vel).multiplyScalar(0.05).add(loco.pos), '#145a8c', 2)
      this.text(loco.pos, `${loco.vel.length().toFixed(2)} m/s`)
    }
    if (on.force) {
      const unit = 0.05 / (DIM.mass * GRAVITY),
        arrow = (f: Vector3, from: Vector3, color: string, label: string) => {
          const len = f.length()
          if (len < 1e-4) return
          const to = f.clone().multiplyScalar(unit).add(from)
          this.line(from, to, color, 2.4)
          this.dot(to, color, 3)
          this.text(to, `${t(label)} ${t('{0} body weights', (len / (DIM.mass * GRAVITY)).toFixed(2))}`, color)
        }
      if (loco.mode === 'flight') {
        arrow(flight.lift, loco.pos, '#2e8b57', 'Lift')
        arrow(flight.thrust, loco.pos, '#c07a14', 'Thrust')
        arrow(flight.drag, loco.pos, '#8a4fa0', 'Drag')
      } else
        arrow(_a.copy(loco.reaction).multiplyScalar(DIM.mass).clone(), loco.middle(new Vector3()), '#2e8b57', 'Ground reaction (estimated)')
    }
    if (on.wingtip)
      for (const k of SIDES)
        for (let i = 1; i < this.tips[k].length; i++)
          this.line(this.tips[k][i - 1], this.tips[k][i], k === 'L' ? 'rgba(190,80,40,.7)' : 'rgba(40,100,170,.7)', 1.3)
    if (on.hit) {
      for (const o of this.stage.obstacles) this.circle(o.center, o.radius, '#a03030')
      this.circle(loco.pos, 0.024, '#a03030')
      this.dot(loco.pos, '#a03030', 2)
    }
    if (this.labels)
      for (const f of s.model.feathers) {
        if (!['P', 'S', 'T', 'R'].includes(f.row)) continue
        const b = rig.bones[f.bone]
        _a.set(0, f.length * 0.00096, 0)
          .applyQuaternion(b.getWorldQuaternion(_q))
          .add(b.getWorldPosition(_b))
        this.text(
          _a,
          f.name.slice(0, -1) + t(f.side === 'L' ? 'L' : 'R'),
          ROW_COLORS[f.row === 'P' ? 0 : f.row === 'S' ? 1 : f.row === 'T' ? 2 : 9],
          2,
          3,
        )
      }
  }
  private circle(c: Vector3, r: number, color: string): void {
    const p = this.project(c),
      q = this.project(_a.copy(c).add(_b.set(0, r, 0)))
    if (!p || !q) return
    this.g.strokeStyle = color
    this.g.lineWidth = 1
    this.g.beginPath()
    this.g.arc(p[0], p[1], Math.hypot(p[0] - q[0], p[1] - q[1]), 0, 7)
    this.g.stroke()
  }
}

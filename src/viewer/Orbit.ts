import { type PerspectiveCamera, Quaternion, Vector3 } from 'three'
import type { Sparrow } from '../sparrow/Sparrow.ts'
import { clamp, step, wrapAngle } from '../sparrow/math.ts'

export type Focus = 'body' | 'face' | 'shoulder' | 'wingtip' | 'feet' | 'tail'
export const FOCUS: Record<Focus, { label: string; bone: string | null; distance: number }> = {
  body: { label: 'Whole body', bone: null, distance: 0.46 },
  face: { label: 'Face', bone: 'eyeL', distance: 0.13 },
  shoulder: { label: 'Wing base', bone: 'humerusL', distance: 0.16 },
  wingtip: { label: 'Wing tip', bone: 'P7L', distance: 0.17 },
  feet: { label: 'Toes', bone: 'tarsusL', distance: 0.13 },
  tail: { label: 'Tail', bone: 'R2L', distance: 0.2 },
}
export type View = 'start' | 'front' | 'left' | 'right' | 'back' | 'top' | 'bottom' | 'low'
/** Camera yaw and pitch relative to the bird's heading (degrees) */
export const VIEWS: Record<View, { label: string; yaw: number; pitch: number }> = {
  start: { label: 'Three-quarter', yaw: 48, pitch: 9 },
  front: { label: 'Front', yaw: 0, pitch: 5 },
  left: { label: 'Left', yaw: 90, pitch: 4 },
  right: { label: 'Right', yaw: -90, pitch: 4 },
  back: { label: 'Back', yaw: 180, pitch: 14 },
  top: { label: 'Top', yaw: 180, pitch: 86 },
  bottom: { label: 'Below', yaw: 0, pitch: -78 },
  low: { label: 'Ground level', yaw: 35, pitch: 0.6 },
}
const D = Math.PI / 180,
  _p = new Vector3(),
  _d = new Vector3(),
  _q = new Quaternion()

/** Camera that orbits the bird. It does not turn on its own when the bird turns. */
export class Orbit {
  yaw = 0
  pitch = 0
  distance = 0.46
  focus: Focus = 'body'
  spin = false
  /** Follow the bird in flight and pull back so the wings fit in frame */
  follow = true
  readonly target = new Vector3()
  private wantYaw = 0
  private wantPitch = 0
  private wantDistance = 0.46
  private zoom = 1
  /** Share of the bird's movement copied directly to the target. `seen` is the point looked at in the previous frame. */
  private track = 0
  /** Smoothed ground speed (m/s) */
  private pace = 0
  private readonly seen = new Vector3()

  constructor(
    readonly camera: PerspectiveCamera,
    private readonly sparrow: Sparrow,
  ) {}

  view(v: View, instant = false): void {
    const o = VIEWS[v]
    this.wantYaw = this.sparrow.loco.yaw + o.yaw * D
    this.wantPitch = o.pitch * D
    if (instant) this.jump()
  }
  look(f: Focus): void {
    this.focus = f
    this.wantDistance = FOCUS[f].distance
  }
  drag(dx: number, dy: number): void {
    this.wantYaw -= dx * 0.006
    this.wantPitch = clamp(this.wantPitch + dy * 0.005, -88 * D, 88 * D)
  }
  scale(k: number): void {
    this.wantDistance = clamp(this.wantDistance * k, 0.045, 6)
  }
  jump(): void {
    this.yaw = this.wantYaw
    this.pitch = this.wantPitch
    this.distance = this.wantDistance
    this.aim(this.target)
    this.seen.copy(this.target)
    this.place()
  }
  private aim(out: Vector3): Vector3 {
    const { rig } = this.sparrow.model,
      bone = FOCUS[this.focus].bone
    if (bone) {
      const b = rig.bones[rig.id(bone)]
      b.getWorldPosition(out)
      // For feathers, look toward the tip instead of the root
      return this.focus === 'wingtip' || this.focus === 'tail'
        ? out.add(_d.set(0, 0.036, 0).applyQuaternion(b.getWorldQuaternion(_q)))
        : out
    }
    const p = this.sparrow.displayed
    return out.set(p[0], p[1] + 0.004, p[2])
  }
  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 12)
    if (this.spin) this.wantYaw += dt * 0.35
    this.yaw += wrapAngle(this.wantYaw - this.yaw) * k
    this.pitch += (this.wantPitch - this.pitch) * k
    const air = this.follow && this.focus === 'body' && this.sparrow.loco.mode === 'flight'
    this.zoom += ((air ? 1.55 : 1) - this.zoom) * (1 - Math.exp(-dt * 3.4))
    this.distance += (this.wantDistance * this.zoom - this.distance) * k
    this.aim(_p)
    // In flight, add the bird's movement as it is. Following with a lag loses the bird off screen at high speed.
    // Do the same while it keeps hopping on the ground, but leave out the vertical bounce so the view does not shake.
    const { mode, vel } = this.sparrow.loco,
      fly = mode === 'flight'
    this.pace += ((fly ? 0 : Math.hypot(vel.x, vel.z)) - this.pace) * (1 - Math.exp(-dt * 6))
    this.track += ((fly ? 1 : step(0.22, 0.45, this.pace)) - this.track) * (1 - Math.exp(-dt * 9))
    if (this.follow) {
      _d.subVectors(_p, this.seen)
      if (!fly) _d.y = 0
      if (_d.length() < 0.5) this.target.addScaledVector(_d, this.track)
      this.target.lerp(_p, 1 - Math.exp(-dt * 9))
      // Close up on the face or feet, even the slight lag at the start of a run puts them out of frame. Cap the lag according to the camera distance.
      if (this.sparrow.loco.hop?.running) {
        _d.subVectors(this.target, _p)
          .setY(0)
          .clampLength(0, this.distance * 0.11)
        this.target.x = _p.x + _d.x
        this.target.z = _p.z + _d.z
      }
    }
    this.seen.copy(_p)
    this.place()
  }
  private place(): void {
    const c = Math.cos(this.pitch)
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * c * this.distance,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * c * this.distance,
    )
    // Stay above the floor unless looking up from below
    if (this.pitch > -0.35 && this.camera.position.y < 0.006) this.camera.position.y = 0.006
    this.camera.lookAt(this.target)
    this.camera.near = Math.max(0.002, this.distance * 0.12)
    this.camera.far = 60
    this.camera.updateProjectionMatrix()
  }
}

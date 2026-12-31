import * as THREE from 'three'
import { opening, type ActionName } from '../sparrow/SparrowActions.ts'
import { PLUMAGE, STEP, type Plumage, type PlumageName, type Quality } from '../sparrow/SparrowConfig.ts'
import { clamp, lerp, step } from '../sparrow/math.ts'
import { SparrowMuscles } from '../sparrow/SparrowMuscles.ts'
import { Sparrow } from '../sparrow/Sparrow.ts'
import type { Perch } from '../sparrow/SparrowWorld.ts'
import { Orbit, VIEWS, type View } from './Orbit.ts'
import { Overlay } from './Overlay.ts'
import { SparrowController, type Selection } from './SparrowController.ts'
import { Stage } from './Stage.ts'
import { noSelection } from './Touch.ts'
import { Voice } from './Voice.ts'

export type Layer = 'final' | 'skeleton' | 'muscle' | 'feather'
export const LAYERS: Record<Layer, string> = { final: 'Final look', skeleton: 'Skeleton', muscle: 'Muscles', feather: 'Feather map' }

export interface FrameStats {
  fps: number
  median: number
  p95: number
  max: number
  frames: number
  /** Median and 95th percentile of the time spent on updates and draw calls (ms) */
  cpuMedian: number
  cpuP95: number
  /** GPU time (ms). null where it cannot be measured */
  gpuMedian: number | null
  calls: number
  triangles: number
  textures: number
  geometries: number
}
const quantile = (a: number[], q: number) => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}

/** Viewer for inspecting the model. Ties together lighting, camera, stage and controls. */
export class SparrowViewer {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(24, 1, 0.01, 60)
  readonly stage = new Stage()
  readonly sparrow: Sparrow
  readonly muscles: SparrowMuscles
  readonly orbit: Orbit
  readonly overlay: Overlay
  readonly voice = new Voice()
  readonly controller: SparrowController
  readonly selection: Selection = { perch: null, seed: null, point: null }
  layer: Layer = 'final'
  paused = false
  speed = 1
  /** Action to repeat */
  loop: ActionName | null = null
  light = { hour: 10, angle: 38, power: 1, back: 0.55, background: '#c9c5bd' }
  onNotice: (text: string) => void = () => {}
  /** Called on a tap, but not on a mouse click, before it selects anything. Return true to use it up. */
  onTap: () => boolean = () => false
  /** Called at the end of every frame, for example to update the on-screen numbers */
  onFrame: () => void = () => {}
  private readonly key = new THREE.DirectionalLight(0xffffff, 3)
  private readonly rim = new THREE.DirectionalLight(0xffffff, 1)
  private readonly pmrem: THREE.PMREMGenerator
  private environment: THREE.WebGLRenderTarget | null = null
  private readonly sky = makeSky()
  private frame = 0
  private last = 0
  private view: View = 'start'
  private wasPerch: Perch | null = null
  private readonly times: number[] = []
  private readonly cpu: number[] = []
  private readonly gpu = new GpuTimer()
  private readonly listeners: (() => void)[] = []
  private readonly head = new THREE.Quaternion()

  constructor(
    readonly root: HTMLElement,
    o: { quality?: Quality; seed?: number; autonomous?: boolean } = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    const r = this.renderer
    // Production builds do not query and wait for the errors of each shader one by one
    r.debug.checkShaderErrors = import.meta.env.DEV
    r.setPixelRatio(Math.min(devicePixelRatio, 2))
    r.shadowMap.enabled = true
    r.shadowMap.type = THREE.PCFShadowMap
    r.toneMapping = THREE.NeutralToneMapping
    r.toneMappingExposure = 1
    r.info.autoReset = false
    r.domElement.className = 'scene'
    root.append(r.domElement)
    this.gpu.attach(r.getContext() as WebGL2RenderingContext)
    this.pmrem = new THREE.PMREMGenerator(r)

    this.sparrow = new Sparrow({ world: this.stage, quality: o.quality ?? 'high', seed: o.seed ?? 20, autonomous: o.autonomous ?? false })
    this.sparrow.prepare(r)
    this.prebuild()
    this.muscles = new SparrowMuscles(this.sparrow.model.rig)
    this.sparrow.object.add(this.muscles.group)
    this.scene.add(this.stage.group, this.sparrow.object, this.key, this.key.target, this.rim, this.rim.target)
    const k = this.key
    k.castShadow = true
    k.shadow.mapSize.set(2048, 2048)
    Object.assign(k.shadow.camera, { left: -0.19, right: 0.19, top: 0.19, bottom: -0.19, near: 0.2, far: 1.8 })
    k.shadow.bias = -0.0004
    k.shadow.normalBias = 0.0011
    k.shadow.radius = 3.6
    k.shadow.intensity = 0.86

    this.orbit = new Orbit(this.camera, this.sparrow)
    this.overlay = new Overlay(this.sparrow, this.stage, this.camera)
    root.append(this.overlay.canvas)
    this.controller = new SparrowController(this.sparrow, {
      azimuth: () => this.orbit.yaw,
      selection: this.selection,
      nextView: () => this.nextView(),
      notice: (t) => this.onNotice(t),
    })
    this.sparrow.on((e) => {
      this.stage.hear(e, this.sparrow.loco.perch)
      if (e.type === 'takeoff') this.stage.leave(this.wasPerch, e.time)
      if (e.type === 'chirp') this.voice.chirp(this.pan())
      if (e.type === 'alarm') this.voice.alarm(this.pan())
      if (e.type === 'land') this.arrive()
      if (e.type === 'pick' && e.seed === this.selection.seed) this.deselect()
    })
    this.relight()
    this.pointer()
    noSelection(r.domElement)
    // Phones may throw the GPU state away in the background. three.js restores the rest, but not what was drawn once at the start.
    r.domElement.addEventListener('webglcontextrestored', () => {
      this.sparrow.model.atlas.baked = false
      this.sparrow.prepare(r)
      this.relight()
    })
    // The first lifted finger is not enough for Safari. The click that follows it is.
    const unlock = () => this.voice.unlock()
    addEventListener('click', unlock, true)
    this.listeners.push(() => removeEventListener('click', unlock, true))
    const wake = () => (this.idle = 0)
    for (const n of [
      'pointerdown',
      'pointermove',
      'pointerup',
      'wheel',
      'keydown',
      'keyup',
      'input',
      'change',
      'click',
      'resize',
      'focus',
      'visibilitychange',
    ]) {
      addEventListener(n, wake, true)
      this.listeners.push(() => removeEventListener(n, wake, true))
    }
    const resize = () => this.resize()
    addEventListener('resize', resize)
    this.listeners.push(() => removeEventListener('resize', resize))
    this.resize()
    this.orbit.view('start', true)
    this.sparrow.update(0)
    this.orbit.jump()
    // Compile the shaders up front so the first wing spread or bath does not stall
    for (const n of this.sparrow.model.nictitans) n.visible = true
    this.muscles.group.visible = true
    r.compile(this.scene, this.camera)
    this.muscles.group.visible = false
    this.render()
  }

  private pan(): number {
    return clamp(_v.copy(this.sparrow.loco.pos).project(this.camera).x, -1, 1)
  }
  resize(w = this.root.clientWidth || innerWidth, h = this.root.clientHeight || innerHeight): void {
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    // On portrait screens, widen the field of view so the body stays in frame
    this.camera.fov = w >= h ? 24 : clamp((24 * h) / w, 24, 44)
    this.camera.updateProjectionMatrix()
    this.overlay.resize(w, h, Math.min(devicePixelRatio, 2))
    this.shift(w, h)
    this.stage.setPixelScale((h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360)))
  }

  /** Space covered by controls at the right and the bottom (CSS px). The bird moves to the middle of what is left. */
  inset(right: number, bottom: number): void {
    this.covered = [right, bottom]
    this.shift(this.root.clientWidth || innerWidth, this.root.clientHeight || innerHeight)
  }
  private covered: [number, number] = [0, 0]
  private shift(w: number, h: number): void {
    const [right, bottom] = this.covered
    if (right || bottom) this.camera.setViewOffset(w, h, right / 2, bottom / 2, w, h)
    else this.camera.clearViewOffset()
    this.idle = 0
  }

  // ---- Light ----
  /** Rebuilds the sun, backlight and environment light from the time of day, direction, intensity and background */
  relight(): void {
    const l = this.light,
      day = clamp(Math.sin(((l.hour - 5.2) / 13.6) * Math.PI), 0.02, 1),
      warm = 1 - step(0.15, 0.75, day),
      sun = new THREE.Color().setRGB(1, lerp(0.95, 0.66, warm), lerp(0.88, 0.36, warm)),
      a = l.angle * (Math.PI / 180),
      up = lerp(0.24, 0.95, day)
    this.sun.set(Math.sin(a), up, Math.cos(a)).normalize()
    this.key.color.copy(sun)
    this.key.intensity = lerp(1.3, 2.9, day) * l.power
    this.rim.color.setRGB(1, lerp(0.97, 0.8, warm), lerp(0.93, 0.6, warm))
    this.rim.intensity = 3.2 * l.back * l.power
    const u = (this.sky.material as THREE.ShaderMaterial).uniforms
    u.uSun.value.copy(this.sun)
    u.uSunColor.value.copy(sun).multiplyScalar(7 * lerp(0.35, 1, day))
    u.uTop.value.setRGB(0.5, 0.63, 0.82).multiplyScalar(lerp(0.3, 1.05, day))
    u.uSide.value.setRGB(lerp(0.98, 1.05, warm), lerp(0.98, 0.78, warm), lerp(0.96, 0.58, warm)).multiplyScalar(lerp(0.45, 1.0, day))
    u.uFloor.value.set(0x9d968a).multiplyScalar(lerp(0.35, 0.95, day))
    const env = new THREE.Scene()
    env.add(this.sky)
    const old = this.environment
    this.environment = this.pmrem.fromScene(env, 0.02)
    old?.dispose()
    this.scene.environment = this.environment.texture
    this.scene.environmentIntensity = 0.92 * Math.sqrt(l.power)
    const back = new THREE.Color(l.background)
    this.scene.background = back
    // Tone mapping (Khronos Neutral) lowers the floor color by 0.04. Add that beforehand so the floor matches the background.
    this.stage.fade.uBack.value.copy(back).addScalar(0.04)
  }
  private readonly sun = new THREE.Vector3()
  private followLight(): void {
    const p = this.sparrow.displayed
    _v.set(p[0], p[1], p[2])
    this.key.target.position.copy(_v)
    this.key.position.copy(_v).addScaledVector(this.sun, 0.9)
    this.rim.target.position.copy(_v)
    this.rim.position.copy(_v).add(_w.set(-this.sun.x, 0.55, -this.sun.z).multiplyScalar(0.9))
  }

  // ---- Display ----
  setLayer(l: Layer): void {
    this.layer = l
    const m = this.sparrow.model.meshes,
      feathers = l === 'final' || l === 'feather'
    m.hull.visible = m.body.visible = m.rig.visible = feathers
    m.parts.visible = feathers
    for (const e of this.sparrow.model.eyes) e.visible = l !== 'skeleton'
    this.muscles.group.visible = !feathers
    this.muscles.muscles.visible = l === 'muscle'
    this.sparrow.model.materials.uniforms.uShowRows.value = l === 'feather' ? 0.86 : 0
    this.overlay.labels = l === 'feather'
  }
  nextView(): void {
    const k = Object.keys(VIEWS) as View[]
    this.setView(k[(k.indexOf(this.view) + 1) % k.length])
    this.onNotice(VIEWS[this.view].label)
  }
  setView(v: View): void {
    this.view = v
    this.orbit.view(v)
  }
  setWireframe(on: boolean): void {
    const m = this.sparrow.model.materials
    for (const x of [m.body, m.rig, m.hull, m.keratin]) x.wireframe = on
  }

  // ---- Actions ----
  play(name: ActionName): void {
    if (!this.sparrow.play(name)) this.onNotice('There is no suitable place nearby')
  }
  /** Plays the opening sequence, always from the same initial conditions */
  playOpening(): void {
    this.reset()
    const s = this.sparrow,
      seed = this.stage.seeds[0]
    this.stage.noise.position.set(-0.42, 0.008, 0.52)
    s.script(() =>
      opening(s, { seed, noise: this.stage.noise.position, perch: this.stage.twigs[0], viewer: () => this.camera.position.clone() }),
    )
  }
  reset(): void {
    this.loop = null
    this.sparrow.behavior.enabled = false
    this.deselect()
    this.stage.scatter()
    this.sparrow.reset()
    this.sparrow.phaseOverride = null
    this.stage.update(0, 0, this.head)
    this.paused = false
  }
  /** Moves the bird and puts it on the given perch or on the ground */
  putOn(perch: Perch | null, at = new THREE.Vector3(), yaw = 0): void {
    this.sparrow.reset({ perch: perch ?? undefined, position: at, yaw })
  }
  setPlumage(p: PlumageName | Partial<Plumage>): void {
    this.sparrow.setPlumage(typeof p === 'string' ? PLUMAGE[p] : p)
    this.sparrow.prepare(this.renderer)
    this.prebuild()
  }
  setQuality(q: Quality): void {
    this.sparrow.setQuality(q)
    this.sparrow.prepare(this.renderer)
    this.prebuild()
    const size = { ultra: 4096, high: 2048, medium: 1024, low: 512 }[q]
    if (this.key.shadow.mapSize.x !== size) {
      this.key.shadow.mapSize.set(size, size)
      this.key.shadow.map?.dispose()
      this.key.shadow.map = null
    }
    this.setLayer(this.layer)
  }

  /** Builds the shapes coarser than the selected quality in advance. Building them once display has started would freeze the screen. */
  private prebuild(): void {
    const all: Quality[] = ['ultra', 'high', 'medium', 'low']
    for (const q of all.slice(all.indexOf(this.sparrow.model.quality) + 1)) this.sparrow.model.prebuild(q)
  }

  // ---- Time ----
  /** Advances by exactly 1/120 s */
  stepOnce(): void {
    this.paused = true
    this.advance(STEP, true)
    this.render()
  }
  private advance(dt: number, force = false): void {
    if (this.paused && !force) dt = 0
    const s = this.sparrow
    if (dt > 0 || force) {
      this.wasPerch = s.loco.perch
      // When the wingtip path is shown, solve the pose at finer intervals so the path comes out as a smooth curve
      const fine = this.overlay.on.wingtip && s.loco.mode === 'flight' ? 6 : 1
      for (let i = 0; i < fine; i++) {
        s.update(dt / fine)
        this.overlay.record()
      }
      if (this.loop && !s.busy) s.play(this.loop)
    } else s.update(0)
    this.stage.update(dt, s.loco.time, s.model.rig.quat[s.model.rig.id('head')])
    if (this.layer === 'muscle' || this.layer === 'skeleton')
      this.muscles.update(s.displayed, s.loco.mode === 'flight' || s.loco.mode === 'air' ? 0 : s.loco.reaction.y / 9.81)
  }
  /** Whether to switch the level of detail by distance */
  autoDetail = true
  private readonly frustum = new THREE.Frustum()
  private readonly ball = new THREE.Sphere(new THREE.Vector3(), 0.13)
  private cull(): void {
    const s = this.sparrow,
      p = s.loco.pos
    this.camera.updateMatrixWorld()
    this.frustum.setFromProjectionMatrix(_m.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse))
    this.ball.center.copy(p)
    s.visible = this.frustum.intersectsSphere(this.ball)
    s.object.visible = s.visible
    if (!this.autoDetail) return
    const h = this.renderer.domElement.height,
      d = Math.max(0.02, this.camera.position.distanceTo(p))
    s.setScreenHeight((0.09 * h) / (2 * d * Math.tan((this.camera.fov * Math.PI) / 360)))
  }
  render(): void {
    this.cull()
    this.followLight()
    this.renderer.info.reset()
    this.gpu.begin()
    this.renderer.render(this.scene, this.camera)
    this.gpu.end()
    this.overlay.draw()
  }
  start(): void {
    this.last = performance.now()
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop)
      const real = (now - this.last) / 1000
      this.last = now
      this.tick(real)
    }
    this.frame = requestAnimationFrame(loop)
  }
  /** Runs one frame after `real` seconds of real time */
  tick(real: number): void {
    const t0 = performance.now()
    if (this.resting()) {
      this.onFrame()
      return
    }
    if (this.controller.enabled) this.controller.update(Math.min(real, 0.1))
    this.advance(Math.min(real, 0.1) * this.speed)
    this.orbit.update(Math.min(real, 0.1))
    this.render()
    this.times.push(real * 1000)
    this.cpu.push(performance.now() - t0)
    if (this.times.length > 240) {
      this.times.shift()
      this.cpu.shift()
    }
    this.onFrame()
  }
  /** Frames counted since the last input, and the camera matrix as of the last frame */
  private idle = 0
  private readonly seen = new THREE.Matrix4()
  /**
   * Whether the viewer is paused with no input and a still camera. The picture cannot change then, so the last one stays up and nothing is drawn.
   * Changing the light, plumage or other settings always takes input, so drawing continues for a while after any input.
   */
  private resting(): boolean {
    const m = this.camera.matrixWorld
    if (!this.paused || !m.equals(this.seen)) this.idle = 0
    this.seen.copy(m)
    return ++this.idle > 40
  }
  /** Statistics for the most recent frames */
  stats(times = this.times, cpu = this.cpu, gpu = this.gpu.samples): FrameStats {
    const i = this.renderer.info,
      sum = times.reduce((a, b) => a + b, 0)
    return {
      fps: sum ? (times.length * 1000) / sum : 0,
      median: quantile(times, 0.5),
      p95: quantile(times, 0.95),
      max: Math.max(0, ...times),
      frames: times.length,
      cpuMedian: quantile(cpu, 0.5),
      cpuP95: quantile(cpu, 0.95),
      gpuMedian: gpu.length ? quantile(gpu, 0.5) : null,
      calls: i.render.calls,
      triangles: i.render.triangles,
      textures: i.memory.textures,
      geometries: i.memory.geometries,
    }
  }
  clearStats(): void {
    this.times.length = this.cpu.length = this.gpu.samples.length = 0
  }

  // ---- Selection ----
  private pointer(): void {
    const el = this.renderer.domElement
    let dragging = false,
      held: { x: number; y: number; id: number } | null = null
    const pinch = new Map<number, { x: number; y: number }>()
    const on = <K extends keyof HTMLElementEventMap>(n: K, f: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(n, f, { passive: false })
      this.listeners.push(() => el.removeEventListener(n, f))
    }
    on('pointerdown', (e) => {
      this.voice.unlock()
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      el.setPointerCapture(e.pointerId)
      pinch.set(e.pointerId, { x: e.clientX, y: e.clientY })
      held = { x: e.clientX, y: e.clientY, id: e.pointerId }
      // A second finger means a pinch, never a tap
      dragging = pinch.size > 1
    })
    on('pointermove', (e) => {
      const p = pinch.get(e.pointerId)
      if (!p || !held) return
      if (pinch.size === 2) {
        const [a, b] = [...pinch.values()],
          was = Math.hypot(a.x - b.x, a.y - b.y)
        p.x = e.clientX
        p.y = e.clientY
        this.orbit.scale(was / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)))
        dragging = true
        return
      }
      const dx = e.clientX - p.x,
        dy = e.clientY - p.y
      p.x = e.clientX
      p.y = e.clientY
      // Fingers wobble more than a mouse
      dragging ||= Math.hypot(e.clientX - held.x, e.clientY - held.y) > (e.pointerType === 'touch' ? 10 : 3)
      if (dragging) this.orbit.drag(dx, dy)
    })
    const up = (e: PointerEvent) => {
      pinch.delete(e.pointerId)
      this.voice.unlock()
      if (held && held.id === e.pointerId && !dragging && e.type === 'pointerup' && !(e.pointerType !== 'mouse' && this.onTap()))
        this.pick(e.offsetX, e.offsetY, e.pointerType === 'touch')
      if (!pinch.size) held = null
    }
    on('pointerup', up)
    on('pointercancel', up)
    on('wheel', (e) => {
      e.preventDefault()
      this.orbit.scale(Math.exp(clamp(e.deltaY, -80, 80) * 0.0022))
    })
  }
  /** Handles a click or a tap: selects a seed or a landing spot, or sets off the noise source. A finger gets larger targets. */
  pick(x: number, y: number, finger = false): void {
    const el = this.renderer.domElement,
      ray = new THREE.Raycaster()
    const sel = this.selection,
      mark = this.stage.marker
    sel.perch = sel.seed = null
    sel.point = null
    // Seeds are small, so pick them by distance on screen
    let best = finger ? 30 : 16
    for (const s of this.stage.seeds) {
      if (s.state !== 'ground' || !this.stage.isShown('seeds')) continue
      _v.copy(s.position).project(this.camera)
      const d = Math.hypot(((_v.x + 1) / 2) * el.clientWidth - x, ((1 - _v.y) / 2) * el.clientHeight - y)
      if (d < best) {
        best = d
        sel.seed = s
      }
    }
    if (sel.seed) {
      mark.position.copy(sel.seed.position)
      mark.visible = true
      this.onNotice(finger ? 'Seed selected. Tap Peck' : 'Seed selected (F to peck)')
      return
    }
    const cast = (px: number, py: number) => {
      ray.setFromCamera(new THREE.Vector2((px / el.clientWidth) * 2 - 1, 1 - (py / el.clientHeight) * 2), this.camera)
      return ray
        .intersectObject(this.stage.group, true)
        .find((h) => h.object.visible && h.object !== mark && !(h.object as THREE.Points).isPoints && visible(h.object))
    }
    let h = cast(x, y)
    // Perches and the noise source are thin. A finger also hits them from a little way off.
    if (finger && !small(h))
      for (let i = 0; i < 16; i++) {
        const a = (i * Math.PI) / 4,
          r = i < 8 ? 10 : 20,
          near = cast(x + Math.cos(a) * r, y + Math.sin(a) * r)
        if (small(near)) {
          h = near
          break
        }
      }
    mark.visible = !!h
    if (!h) return
    mark.position.copy(h.point)
    if (h.object.userData.noise) {
      this.makeNoise()
      return
    }
    const perch = h.object.userData.perch as Perch | undefined
    if (perch) {
      sel.perch = perch
      sel.point = h.point.clone()
      this.onNotice(finger ? 'Perch selected. Tap Fly there' : 'Perch selected (E to fly there)')
    } else {
      sel.point = h.point.clone()
      this.onNotice(finger ? 'Landing spot selected. Tap Fly there' : 'Landing spot selected (E to fly there)')
    }
  }
  deselect(): void {
    this.selection.perch = this.selection.seed = this.selection.point = null
    this.stage.marker.visible = false
  }
  /** Drops the chosen landing spot once the bird is there. Otherwise the next landing would turn back to it. */
  private arrive(): void {
    const { perch, point } = this.selection,
      { loco } = this.sparrow
    if (perch ? loco.perch === perch : point && Math.hypot(point.x - loco.pos.x, point.z - loco.pos.z) < 0.12) this.deselect()
  }
  makeNoise(loud = 1): void {
    this.sparrow.startled(this.stage.noise.position, loud)
    this.onNotice('Made a noise')
  }

  dispose(): void {
    cancelAnimationFrame(this.frame)
    for (const f of this.listeners) f()
    this.controller.dispose()
    this.voice.dispose()
    this.muscles.dispose()
    this.sparrow.dispose()
    this.environment?.dispose()
    this.pmrem.dispose()
    this.stage.group.traverse((o) => {
      const m = o as THREE.Mesh
      m.geometry?.dispose()
      for (const x of Array.isArray(m.material) ? m.material : [m.material]) x?.dispose()
    })
    this.renderer.dispose()
    this.renderer.domElement.remove()
    this.overlay.canvas.remove()
  }
}
const _v = new THREE.Vector3(),
  _w = new THREE.Vector3(),
  _m = new THREE.Matrix4()
/** A perch or the noise source, as opposed to the ground and the larger props */
const small = (h: THREE.Intersection | undefined) => !!h && !!(h.object.userData.perch || h.object.userData.noise)
const visible = (o: THREE.Object3D | null): boolean => !o || (o.visible && visible(o.parent))

/** Sky that the environment light is made from. Includes the glow around the sun and soft light from above. */
function makeSky(): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.SphereGeometry(5, 48, 32),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSun: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color() },
        uTop: { value: new THREE.Color() },
        uSide: { value: new THREE.Color() },
        uFloor: { value: new THREE.Color() },
      },
      vertexShader:
        'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1. ); }',
      fragmentShader: `varying vec3 vD; uniform vec3 uSun, uSunColor, uTop, uSide, uFloor;
        void main() {
          vec3 d = normalize( vD ); float s = max( 0., dot( d, uSun ) );
          vec3 c = mix( uSide, uTop, pow( max( d.y, 0. ), .55 ) );
          c += uSunColor * ( .16 * pow( s, 24. ) + .07 * pow( s, 4. ) );
          // Bright window-like patch that reflects in the eyes
          vec3 w = d - normalize( vec3( -.5, .62, .6 ) );
          c += vec3( 1.6 ) * smoothstep( .30, .24, max( abs( w.x ), max( abs( w.y ), abs( w.z ) ) ) );
          c = mix( c, uFloor * ( .75 + .25 * smoothstep( 0., -.6, d.y ) ), smoothstep( .03, -.05, d.y ) );
          gl_FragColor = vec4( c, 1. );
        }`,
    }),
  )
}

/** GPU draw time. Does nothing where timer queries are not supported. */
class GpuTimer {
  readonly samples: number[] = []
  private gl: WebGL2RenderingContext | null = null
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null
  private readonly queue: WebGLQuery[] = []
  private open = false
  attach(gl: WebGL2RenderingContext): void {
    this.gl = gl
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
  }
  begin(): void {
    const { gl, ext } = this
    if (!gl || !ext || this.queue.length > 6) return
    const q = gl.createQuery()
    if (!q) return
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q)
    this.queue.push(q)
    this.open = true
  }
  end(): void {
    const { gl, ext } = this
    if (!gl || !ext) return
    if (this.open) gl.endQuery(ext.TIME_ELAPSED_EXT)
    this.open = false
    while (this.queue.length) {
      const q = this.queue[0]
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) this.samples.push((gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6)
      gl.deleteQuery(q)
      this.queue.shift()
      if (this.samples.length > 600) this.samples.shift()
    }
  }
}

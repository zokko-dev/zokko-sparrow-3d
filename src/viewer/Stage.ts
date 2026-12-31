import * as THREE from 'three'
import type { Obstacle, Perch, Seed, SparrowEvent, SparrowWorld, Zone } from '../sparrow/SparrowWorld.ts'
import { clamp, gauss, Rng, step } from '../sparrow/math.ts'

/** Perch that sways. The impact of a landing or takeoff makes it dip and then swing until it damps out. */
class Twig implements Perch {
  readonly a = new THREE.Vector3()
  readonly b = new THREE.Vector3()
  sway = 0
  readonly group = new THREE.Group()
  private readonly hits: { t: number; amount: number }[] = []
  constructor(
    readonly id: string,
    readonly label: string,
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    readonly radius: number,
    materials: { bark: THREE.Material; metal: THREE.Material },
  ) {
    this.a.set(...a)
    this.b.set(...b)
    const d = this.b.clone().sub(this.a),
      len = d.length(),
      g = new THREE.CylinderGeometry(radius, radius, len, 28, 40, false),
      p = g.getAttribute('position'),
      rng = new Rng(id.length * 77)
    // Toe placement assumes a cylinder, so keep the bumps to about 0.2 mm
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        z = p.getZ(i),
        r = Math.hypot(x, z)
      if (r < radius * 0.5) continue
      const k = 1 - (0.0002 * (0.5 + 0.5 * Math.sin(Math.atan2(z, x) * 7 + p.getY(i) * 90) * rng.range(0.4, 1))) / r
      p.setXYZ(i, x * k, p.getY(i), z * k)
    }
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, materials.bark)
    m.position.copy(this.a).lerp(this.b, 0.5)
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())
    m.castShadow = m.receiveShadow = true
    m.userData.perch = this
    this.group.add(m)
    // Thin rods that support the perch. They stand at the ends, out of the bird's path.
    for (const e of [this.a, this.b]) {
      const h = e.y,
        rod = new THREE.Mesh(new THREE.CylinderGeometry(0.0016, 0.0016, h, 10), materials.metal)
      rod.position.set(e.x, h / 2, e.z)
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.015, 0.003, 32), materials.metal)
      foot.position.set(e.x, 0.0015, e.z)
      rod.castShadow = foot.castShadow = true
      this.group.add(rod, foot)
      rod.userData.fixed = foot.userData.fixed = true
    }
  }
  hit(t: number, amount: number): void {
    this.hits.push({ t, amount })
    if (this.hits.length > 6) this.hits.shift()
  }
  offset(time: number, out: THREE.Vector3): THREE.Vector3 {
    let y = 0
    // Thinner perches dip farther and more slowly
    const soft = clamp(0.006 / this.radius, 0.25, 2),
      w = 34 / Math.sqrt(soft)
    for (const h of this.hits) {
      const t = time - h.t
      if (t > 0 && t < 3) y -= h.amount * 0.0034 * soft * Math.exp(-t / 0.32) * Math.sin(w * t)
    }
    const s = this.sway
    return out.set(s * 0.004 * Math.sin(time * 2.1), y + s * 0.007 * Math.sin(time * 2.9 + 0.6), s * 0.005 * Math.sin(time * 1.7 + 1.1))
  }
  forget(): void {
    this.hits.length = 0
  }
  update(time: number): void {
    this.offset(time, this.group.children[0].position).add(_v.copy(this.a).lerp(this.b, 0.5))
  }
}
const _v = new THREE.Vector3()

type Prop = 'perches' | 'step' | 'slope' | 'platform' | 'water' | 'dust' | 'seeds' | 'noise'
export const PROPS: Record<Prop, string> = {
  perches: 'Perches', step: 'Low step', slope: 'Gentle slope', platform: 'Platform', water: 'Water dish', dust: 'Dust hollow', seeds: 'Seeds', noise: 'Noise source',
} // prettier-ignore

const STEP = { x: [0.24, 0.44], z: [-0.1, 0.1], h: 0.022 },
  PLATFORM = { x: [0.5, 0.72], z: [-0.4, -0.16], h: 0.1 },
  SLOPE = { x: [0.3, 0.74], z: [0.28, 0.6], h: 0.075 },
  WATER = { x: -0.42, z: 0.2, r: 0.1, rim: 0.0135, floor: 0.0015, level: 0.0115 },
  DUST = { x: -0.44, z: -0.24, r: 0.1, h: 0.011 }

/** Particles for water splashes, dust and seed husks */
class Particles {
  readonly points: THREE.Points
  private readonly pos: Float32Array
  private readonly vel: Float32Array
  private readonly life: Float32Array
  private readonly size: Float32Array
  private readonly color: Float32Array
  private next = 0
  private readonly rng = new Rng(5)
  constructor(private readonly n: number) {
    this.pos = new Float32Array(n * 3).fill(-9)
    this.vel = new Float32Array(n * 3)
    this.life = new Float32Array(n)
    this.size = new Float32Array(n)
    this.color = new Float32Array(n * 3)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3))
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1))
    g.setAttribute('color', new THREE.BufferAttribute(this.color, 3))
    g.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1))
    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 1000 } },
      vertexShader: `attribute float aSize; attribute float aLife; attribute vec3 color; varying vec4 vC; uniform float uScale;
        void main() { vec4 p = modelViewMatrix * vec4( position, 1. ); gl_Position = projectionMatrix * p; gl_PointSize = max( 1., aSize * uScale / -p.z ); vC = vec4( color, smoothstep( 0., .25, aLife ) ); }`,
      fragmentShader: `varying vec4 vC; void main() { vec2 q = gl_PointCoord * 2. - 1.; float r = dot( q, q ); if ( r > 1. ) discard; float h = sqrt( 1. - r );
        gl_FragColor = vec4( vC.rgb * ( .55 + .45 * h ) + .25 * pow( max( 0., dot( normalize( vec3( q.x, -q.y, h ) ), normalize( vec3( .4, .7, .6 ) ) ) ), 12. ), vC.a * smoothstep( 1., .7, r ) );
        #include <colorspace_fragment>
      }`,
    })
    this.points = new THREE.Points(g, m)
    this.points.frustumCulled = false
  }
  add(
    p: THREE.Vector3,
    spread: number,
    speed: number,
    up: number,
    size: number,
    color: readonly [number, number, number],
    count: number,
  ): void {
    const r = this.rng
    for (let k = 0; k < count; k++) {
      const i = (this.next = (this.next + 1) % this.n),
        a = r.next() * Math.PI * 2,
        s = speed * r.range(0.3, 1)
      this.pos.set([p.x + Math.cos(a) * spread * r.next(), p.y + r.next() * spread * 0.3, p.z + Math.sin(a) * spread * r.next()], i * 3)
      this.vel.set([Math.cos(a) * s, up * r.range(0.4, 1), Math.sin(a) * s], i * 3)
      this.life[i] = 1
      this.size[i] = size * r.range(0.5, 1.2)
      this.color.set(color, i * 3)
    }
  }
  update(dt: number, floor: (x: number, z: number) => number): void {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) continue
      const k = i * 3
      this.vel[k + 1] -= 9.81 * dt
      for (let j = 0; j < 3; j++) this.pos[k + j] += this.vel[k + j] * dt
      const f = floor(this.pos[k], this.pos[k + 2])
      if (this.pos[k + 1] < f) {
        this.pos[k + 1] = f
        this.vel[k] = this.vel[k + 1] = this.vel[k + 2] = 0
        this.life[i] -= dt * 2.2
      } else this.life[i] -= dt * 0.35
      if (this.life[i] <= 0) this.pos[k + 1] = -9
    }
    const g = this.points.geometry
    for (const n of ['position', 'aLife', 'aSize', 'color']) g.getAttribute(n).needsUpdate = true
  }
}

/** Stage for the viewer. Holds the world given to the sparrow (ground, perches, food, obstacles) and its visuals. */
export class Stage implements SparrowWorld {
  readonly group = new THREE.Group()
  readonly twigs: Twig[]
  perches: Perch[] = []
  seeds: Seed[] = []
  zones: Zone[] = []
  obstacles: Obstacle[] = []
  readonly ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>
  readonly noise = new THREE.Mesh(
    new THREE.ConeGeometry(0.006, 0.016, 24),
    new THREE.MeshStandardMaterial({ color: 0x5a6b78, roughness: 0.6 }),
  )
  readonly marker = new THREE.Mesh(
    new THREE.RingGeometry(0.0085, 0.0105, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x2f5d50, transparent: true, opacity: 0.85, depthTest: false }),
  )
  private readonly shown: Record<Prop, boolean> = {
    perches: true,
    step: true,
    slope: true,
    platform: true,
    water: true,
    dust: true,
    seeds: true,
    noise: true,
  }
  private readonly parts = {} as Record<Prop, THREE.Object3D>
  private readonly grain: THREE.InstancedMesh
  private readonly particles = new Particles(900)
  readonly fade = { uBack: { value: new THREE.Color(0xd4d1cb) }, uFar: { value: 1 } }
  private readonly water: THREE.Mesh

  constructor() {
    const g = this.group,
      add = (n: Prop, o: THREE.Object3D) => {
        this.parts[n] = o
        g.add(o)
      },
      stone = new THREE.MeshStandardMaterial({ color: 0x9f988d, roughness: 0.92 })
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), this.floorMaterial())
    this.ground.receiveShadow = true
    g.add(this.ground)
    const mats = { bark: this.barkMaterial(), metal: new THREE.MeshStandardMaterial({ color: 0x8d8c88, roughness: 0.45, metalness: 0.7 }) }
    this.twigs = [
      new Twig('p12', '12 mm perch', [-0.25, 0.262, 0.6], [0.23, 0.25, 0.57], 0.006, mats),
      new Twig('p6', '6 mm perch', [-0.8, 0.33, 0.62], [-0.52, 0.34, 0.88], 0.003, mats),
      new Twig('p24', '24 mm perch', [0.12, 0.2, -0.66], [0.5, 0.205, -0.78], 0.012, mats),
      new Twig('slant', 'Slanted perch', [0.56, 0.21, 0.86], [0.9, 0.35, 0.74], 0.005, mats),
      new Twig('far', 'Distant perch', [-0.3, 0.55, 7.4], [0.3, 0.55, 7.5], 0.007, mats),
    ]
    const perches = new THREE.Group()
    perches.add(...this.twigs.map((t) => t.group))
    add('perches', perches)
    const box = (r: typeof STEP) => {
      const w = r.x[1] - r.x[0],
        d = r.z[1] - r.z[0],
        m = new THREE.Mesh(new THREE.BoxGeometry(w, r.h, d), stone)
      m.position.set((r.x[0] + r.x[1]) / 2, r.h / 2, (r.z[0] + r.z[1]) / 2)
      m.castShadow = m.receiveShadow = true
      return m
    }
    add('step', box(STEP))
    add('platform', box(PLATFORM))
    const wedge = new THREE.BoxGeometry(1, 1, 1),
      wp = wedge.getAttribute('position')
    for (let i = 0; i < wp.count; i++) if (wp.getY(i) > 0 && wp.getX(i) < 0) wp.setY(i, -0.499)
    wedge.computeVertexNormals()
    const slope = new THREE.Mesh(wedge, stone)
    slope.scale.set(SLOPE.x[1] - SLOPE.x[0], SLOPE.h, SLOPE.z[1] - SLOPE.z[0])
    slope.position.set((SLOPE.x[0] + SLOPE.x[1]) / 2, SLOPE.h / 2, (SLOPE.z[0] + SLOPE.z[1]) / 2)
    slope.castShadow = slope.receiveShadow = true
    add('slope', slope)
    // Water dish
    const dish = new THREE.Group(),
      profile = [[0, WATER.floor], [WATER.r - 0.012, WATER.floor], [WATER.r - 0.002, WATER.rim - 0.002], [WATER.r + 0.001, WATER.rim], [WATER.r + 0.005, WATER.rim - 0.001], [WATER.r + 0.004, 0]].map(([x, y]) => new THREE.Vector2(x, y)) // prettier-ignore
    const bowl = new THREE.Mesh(
      new THREE.LatheGeometry(profile, 72),
      new THREE.MeshPhysicalMaterial({ color: 0x9aa39c, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.25, side: 2 }),
    )
    bowl.castShadow = bowl.receiveShadow = true
    this.water = new THREE.Mesh(
      new THREE.CircleGeometry(WATER.r - 0.003, 64).rotateX(-Math.PI / 2),
      new THREE.MeshPhysicalMaterial({ color: 0x6f8f92, roughness: 0.05, transparent: true, opacity: 0.38, ior: 1.33, depthWrite: false }),
    )
    this.water.position.y = WATER.level
    this.water.renderOrder = 1
    this.ripple(this.water.material as THREE.MeshPhysicalMaterial)
    dish.add(bowl, this.water)
    dish.position.set(WATER.x, 0, WATER.z)
    add('water', dish)
    // Dust. A hollow with a low raised rim.
    const sand = new THREE.RingGeometry(0.0001, DUST.r * 1.75, 96, 40).rotateX(-Math.PI / 2),
      sp = sand.getAttribute('position'),
      rng = new Rng(3)
    for (let i = 0; i < sp.count; i++) sp.setY(i, this.dustHeight(Math.hypot(sp.getX(i), sp.getZ(i))) + 0.0003 + rng.next() * 0.0004)
    sand.computeVertexNormals()
    const dust = new THREE.Mesh(sand, new THREE.MeshStandardMaterial({ color: 0x9b8b72, roughness: 1 }))
    dust.receiveShadow = true
    dust.position.set(DUST.x, 0, DUST.z)
    add('dust', dust)
    const grain = new THREE.SphereGeometry(1, 14, 10).scale(0.00085, 0.0007, 0.0013)
    this.grain = new THREE.InstancedMesh(grain, new THREE.MeshStandardMaterial({ color: 0xd8b878, roughness: 0.55 }), 64)
    this.grain.castShadow = this.grain.receiveShadow = true
    this.grain.frustumCulled = false
    add('seeds', this.grain)
    this.noise.rotation.x = Math.PI
    this.noise.position.set(-0.5, 0.008, 0.55)
    this.noise.castShadow = true
    this.noise.userData.noise = true
    add('noise', this.noise)
    this.marker.visible = false
    this.marker.renderOrder = 9
    g.add(this.marker, this.particles.points)
    this.scatter()
    this.refresh()
  }

  /** Lays out the seeds again. The first one goes where two hops reach it. */
  scatter(seed = 11): void {
    const r = new Rng(seed)
    this.seeds = [{ id: 0, position: new THREE.Vector3(0.004, 0.0008, 0.148), state: 'ground' }]
    for (let i = 1; i < 14; i++) {
      const a = r.next() * Math.PI * 2,
        d = r.range(0.12, 0.36),
        x = Math.sin(a) * d,
        z = Math.cos(a) * d + 0.05
      this.seeds.push({ id: i, position: new THREE.Vector3(x, this.height(x, z) + 0.0008, z), state: 'ground' })
    }
    for (const t of this.twigs) t.forget()
  }
  show(p: Prop, on: boolean): void {
    this.shown[p] = on
    this.refresh()
  }
  isShown(p: Prop): boolean {
    return this.shown[p]
  }
  private refresh(): void {
    for (const [n, o] of Object.entries(this.parts)) o.visible = this.shown[n as Prop]
    this.perches = this.shown.perches ? this.twigs : []
    this.zones = []
    if (this.shown.water) this.zones.push({ kind: 'water', center: new THREE.Vector3(WATER.x, 0, WATER.z), radius: WATER.r })
    if (this.shown.dust) this.zones.push({ kind: 'dust', center: new THREE.Vector3(DUST.x, 0, DUST.z), radius: DUST.r })
    this.obstacles = this.shown.platform ? [{ center: new THREE.Vector3(0.61, 0.03, -0.28), radius: 0.11 }] : []
  }

  private dustHeight(r: number): number {
    return DUST.h * gauss(r - DUST.r, 0.028) * (1 - step(DUST.r * 1.35, DUST.r * 1.75, r))
  }
  height(x: number, z: number): number {
    const s = this.shown,
      inside = (b: typeof STEP) => x > b.x[0] && x < b.x[1] && z > b.z[0] && z < b.z[1]
    let h = 0
    if (s.step && inside(STEP)) h = STEP.h
    if (s.platform && inside(PLATFORM)) h = PLATFORM.h
    if (s.slope && inside(SLOPE)) h = ((x - SLOPE.x[0]) / (SLOPE.x[1] - SLOPE.x[0])) * SLOPE.h
    // Away from the dish and the dust, the height does not change, so there is no need to compute the distance
    if (s.water && Math.abs(x - WATER.x) < WATER.r + 0.005 && Math.abs(z - WATER.z) < WATER.r + 0.005) {
      const r = Math.hypot(x - WATER.x, z - WATER.z)
      if (r < WATER.r - 0.012) h = Math.max(h, WATER.floor)
      else if (r < WATER.r + 0.005) h = Math.max(h, WATER.floor + (WATER.rim - WATER.floor) * step(WATER.r - 0.012, WATER.r, r))
    }
    if (s.dust && Math.abs(x - DUST.x) < DUST.r * 1.75 && Math.abs(z - DUST.z) < DUST.r * 1.75)
      h = Math.max(h, this.dustHeight(Math.hypot(x - DUST.x, z - DUST.z)))
    return h
  }
  normal(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const s = this.shown
    if (s.slope && x > SLOPE.x[0] && x < SLOPE.x[1] && z > SLOPE.z[0] && z < SLOPE.z[1])
      return out.set(-SLOPE.h / (SLOPE.x[1] - SLOPE.x[0]), 1, 0).normalize()
    if (s.dust && Math.hypot(x - DUST.x, z - DUST.z) < DUST.r * 1.75) {
      const e = 0.003
      return out.set(this.height(x - e, z) - this.height(x + e, z), 2 * e, this.height(x, z - e) - this.height(x, z + e)).normalize()
    }
    return out.set(0, 1, 0)
  }

  /** Sways the perches and emits particles in response to events from the sparrow */
  hear(e: SparrowEvent, perch: Perch | null): void {
    if (e.type === 'touchdown' && perch) (perch as Twig).hit(e.time, clamp(e.speed * 1.6, 0.2, 1.4))
    else if (e.type === 'splash') {
      this.particles.add(_v.copy(e.position).setY(WATER.level), 0.03, 0.42 * e.strength, 0.95 * e.strength, 0.0021, [0.72, 0.8, 0.83], 9)
    } else if (e.type === 'dust')
      this.particles.add(_v.copy(e.position).setY(0.003), 0.034, 0.3 * e.strength, 0.5 * e.strength, 0.0016, [0.5, 0.39, 0.25], 12)
    else if (e.type === 'shake' && e.strength > 0.1)
      this.particles.add(e.position, 0.02, 0.8, 0.5, 0.0017, [0.72, 0.8, 0.83], Math.round(14 * e.strength))
    else if (e.type === 'husk') this.particles.add(e.position, 0.0005, 0.05, 0.03, 0.0013, [0.7, 0.55, 0.3], 1)
  }
  leave(perch: Perch | null, time: number): void {
    if (perch) (perch as Twig).hit(time, 0.8)
  }

  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly one = new THREE.Vector3(1, 1, 1)
  update(dt: number, time: number, headQuat: THREE.Quaternion): void {
    for (const t of this.twigs) t.update(time)
    this.seeds.forEach((s, i) => {
      if (i >= 64) return
      this.q.setFromEuler(new THREE.Euler(0, i * 2.4, 0))
      if (s.state === 'bill') this.q.copy(headQuat).multiply(_turn)
      this.m.compose(s.position, this.q, s.state === 'eaten' ? _none : this.one)
      this.grain.setMatrixAt(i, this.m)
    })
    this.grain.count = Math.min(64, this.seeds.length)
    this.grain.instanceMatrix.needsUpdate = true
    if (dt > 0) this.particles.update(Math.min(dt, 0.05), (x, z) => this.height(x, z))
    this.time.value = time
  }
  setPixelScale(v: number): void {
    ;(this.particles.points.material as THREE.ShaderMaterial).uniforms.uScale.value = v
  }

  private readonly time = { value: 0 }
  private ripple(m: THREE.MeshPhysicalMaterial): void {
    m.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.time
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position.xz;')
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vW; uniform float uTime;').replace(
        '#include <normal_fragment_maps>',
        `vec2 w = vW * 160.; float t = uTime;
          vec2 d = vec2( cos( w.x + w.y * .6 + t * 5. ) + .6 * cos( w.x * 2.3 - t * 7. ), cos( w.y * 1.1 - w.x * .4 + t * 4.3 ) + .5 * sin( w.y * 2.1 + t * 6. ) ) * .018;
          normal = normalize( normal + ( viewMatrix * vec4( d.x, 0., d.y, 0. ) ).xyz );`,
      )
    }
  }
  /** Floor that fades into the background color with distance */
  private floorMaterial(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color: 0x9d968a, roughness: 0.96 })
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.fade)
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vG;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvG = position.xz;')
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec2 vG; uniform vec3 uBack; uniform float uFar;
          float gh( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
          float gn( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3. - 2. * f ); return mix( mix( gh( i ), gh( i + vec2( 1, 0 ) ), f.x ), mix( gh( i + vec2( 0, 1 ) ), gh( i + 1. ), f.x ), f.y ); }`,
        )
        .replace(
          '#include <map_fragment>',
          `float fine = 1. - smoothstep( .0002, .0016, fwidth( vG.x ) + fwidth( vG.y ) );
          diffuseColor.rgb *= .94 + .06 * gn( vG * 60. ) + fine * ( .09 * gn( vG * 900. ) - .045 ) + .05 * gn( vG * 9. );`,
        )
        .replace(
          '#include <opaque_fragment>',
          '#include <opaque_fragment>\ngl_FragColor.rgb = mix( gl_FragColor.rgb, uBack, uFar * smoothstep( .9, 3.2, length( vG - cameraPosition.xz ) - 0.6 * cameraPosition.y ) );',
        )
    }
    return m
  }
  private barkMaterial(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color: 0x8a7462, roughness: 0.95 })
    m.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vB;')
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvB = vec3( atan( position.z, position.x ) * length( position.xz ), position.y, 0. );',
        )
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nvarying vec3 vB;
          float bh( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
          float bn( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3. - 2. * f ); return mix( mix( bh( i ), bh( i + vec2( 1, 0 ) ), f.x ), mix( bh( i + vec2( 0, 1 ) ), bh( i + 1. ), f.x ), f.y ); }`,
        )
        .replace(
          '#include <map_fragment>',
          'float b1 = bn( vB.xy * vec2( 1500., 160. ) ), b2 = bn( vB.xy * vec2( 500., 60. ) ); diffuseColor.rgb *= mix( .5, 1.18, .55 * b1 + .45 * b2 );',
        )
        .replace(
          '#include <normal_fragment_maps>',
          `{ float h = ( .55 * b1 + .45 * b2 ) * .0005; vec3 px = dFdx( - vViewPosition ), py = dFdy( - vViewPosition ), r1 = cross( py, normal ), r2 = cross( normal, px ); float det = dot( px, r1 );
          normal = normalize( abs( det ) * normal - sign( det ) * ( dFdx( h ) * r1 + dFdy( h ) * r2 ) ); }`,
        )
    }
    return m
  }
}
const _turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.2),
  _none = new THREE.Vector3(1e-6, 1e-6, 1e-6)
export type { Prop }

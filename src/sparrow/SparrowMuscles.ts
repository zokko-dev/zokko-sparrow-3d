import { BufferAttribute, BufferGeometry, Group, Matrix4, MeshStandardMaterial, SkinnedMesh, Vector3 } from 'three'
import { BONE, MM, TOES } from './SparrowConfig.ts'
import { clamp, cycle, lerp, spline, step } from './math.ts'
import { C, type Pose } from './SparrowPose.ts'
import { eyeFrame, raw } from './SparrowShape.ts'
import { SIDES, signOf, type Side, type SparrowSkeleton } from './SparrowSkeleton.ts'

/** Muscles whose activity is shown by color. Each vertex stores the index */
export const MUSCLES = [
  'pectoralis',
  'supracoracoideus',
  'thigh extensors',
  'calf extensors',
  'toe flexors and tendons',
  'neck',
  'bones',
] as const
const PECT = 0,
  SUPRA = 1,
  THIGH = 2,
  CALF = 3,
  FLEXOR = 4,
  NECK = 5,
  BONES = 6

type Weights = [number, number][]
class Mesher {
  position: number[] = []
  index: number[] = []
  id: number[] = []
  skinIndex: number[] = []
  skinWeight: number[] = []
  private push(p: Vector3, id: number, w: Weights): void {
    this.position.push(p.x * MM, p.y * MM, p.z * MM)
    this.id.push(id)
    const sum = w.reduce((s, [, v]) => s + v, 0) || 1
    for (let i = 0; i < 4; i++) {
      this.skinIndex.push(w[i]?.[0] ?? 0)
      this.skinWeight.push((w[i]?.[1] ?? 0) / sum)
    }
  }
  /** Tube along a series of points. flat scales the thickness of the cross-section in the up direction */
  tube(
    pts: Vector3[],
    radius: (u: number) => number,
    w: (u: number) => Weights,
    id: number,
    o: { n?: number; flat?: number; up?: Vector3; steps?: number } = {},
  ): void {
    const n = o.n ?? 8,
      steps = o.steps ?? Math.max(pts.length - 1, 6),
      start = this.position.length / 3,
      at = (u: number) => {
        const t = u * (pts.length - 1)
        return new Vector3(spline(pts.map((p) => p.x), t), spline(pts.map((p) => p.y), t), spline(pts.map((p) => p.z), t)) // prettier-ignore
      },
      ref = o.up ?? new Vector3(0, 1, 0.01),
      flat = o.flat ?? 1
    for (let i = 0; i <= steps; i++) {
      const u = i / steps,
        c = at(u),
        d = at(Math.min(1, u + 0.02))
          .sub(at(Math.max(0, u - 0.02)))
          .normalize(),
        a = new Vector3().crossVectors(d, ref)
      if (a.lengthSq() < 1e-4) a.crossVectors(d, new Vector3(1, 0, 0))
      a.normalize()
      const b = new Vector3().crossVectors(a, d).normalize(),
        r = Math.max(0.02, radius(u))
      for (let j = 0; j <= n; j++) {
        const t = (j / n) * Math.PI * 2
        this.push(c.clone().addScaledVector(a, Math.cos(t) * r).addScaledVector(b, Math.sin(t) * r * flat), id, w(u)) // prettier-ignore
      }
    }
    this.grid(start, steps + 1, n + 1)
  }
  blob(c: Vector3, r: readonly [number, number, number], w: Weights, id: number, n = 10): void {
    const start = this.position.length / 3
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        const a = (i / n) * Math.PI,
          b = (j / n) * Math.PI * 2
        this.push(
          new Vector3(c.x + Math.sin(a) * Math.cos(b) * r[0], c.y + Math.cos(a) * r[1], c.z + Math.sin(a) * Math.sin(b) * r[2]),
          id,
          w,
        )
      }
    this.grid(start, n + 1, n + 1)
  }
  /** Surface defined by a function of row and column */
  sheet(rows: number, cols: number, f: (u: number, v: number) => Vector3, w: (u: number, v: number) => Weights, id: number): void {
    const start = this.position.length / 3
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) this.push(f(i / rows, j / cols), id, w(i / rows, j / cols))
    this.grid(start, rows + 1, cols + 1)
  }
  private grid(start: number, rows: number, cols: number): void {
    for (let i = 0; i < rows - 1; i++)
      for (let j = 0; j < cols - 1; j++) {
        const a = start + i * cols + j
        this.index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1)
      }
  }
  build(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('aMuscle', new BufferAttribute(new Float32Array(this.id), 1))
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(this.skinIndex), 4))
    g.setAttribute('skinWeight', new BufferAttribute(new Float32Array(this.skinWeight), 4))
    g.setIndex(this.index)
    g.computeVertexNormals()
    return g
  }
}

const v = (x: number, y: number, z: number) => raw(x, y, z)

function bones(rig: SparrowSkeleton): BufferGeometry {
  const m = new Mesher(),
    id = (n: string) => rig.id(n),
    at = (n: string) => rig.restPos[id(n)].clone().multiplyScalar(1 / MM),
    one = (n: string) => (): Weights => [[id(n), 1]],
    /** Long bone with flared ends */
    long = (n: string, a: Vector3, b: Vector3, r: number, o: { ends?: number; flat?: number } = {}) =>
      m.tube(
        [a, a.clone().lerp(b, 0.33), a.clone().lerp(b, 0.67), b],
        (u) => r * (1 + (o.ends ?? 0.75) * (Math.exp(-((u / 0.11) ** 2)) + Math.exp(-(((1 - u) / 0.11) ** 2)))),
        one(n),
        BONES,
        { steps: 14, flat: o.flat ?? 1 },
      )
  // Cervical vertebrae. Each bone carries a couple of vertebral bodies
  for (let i = 0; i < BONE.neckJoints; i++) {
    const a = at(`cervical${i}`),
      len = BONE.neck / BONE.neckJoints,
      d = new Vector3(0, 18.5, 7).normalize()
    for (let k = 0; k < 2; k++)
      m.blob(a.clone().addScaledVector(d, (k + 0.5) * (len / 2)), [1.15, 1.35, 1.2], [[id(`cervical${i}`), 1]], BONES, 7)
  }
  // Thoracic vertebrae, synsacrum, caudal vertebrae and pygostyle
  for (let i = 0; i < 5; i++) m.blob(v(0, lerp(11.5, 6, i / 4), lerp(11.5, 0, i / 4)), [1.1, 1.3, 1.5], [[id('thorax'), 1]], BONES, 7)
  m.tube([v(0, 5.6, -1), v(0, 2.5, -9), v(0, -3, -18), v(0, -7, -26)], (u) => lerp(1.7, 0.9, u), one('synsacrum'), BONES, {
    steps: 14,
    flat: 0.8,
  })
  for (let i = 0; i < 4; i++)
    m.blob(v(0, lerp(-8, -12.4, i / 3), lerp(-27.4, -32.4, i / 3)), [1.3 - i * 0.15, 0.7, 0.8], [[id('caudal'), 1]], BONES, 6)
  m.tube([v(0, -13, -33.2), v(0, -14.4, -36), v(0, -15.4, -38.8)], (u) => 1.3 * (1 - 0.7 * u), one('pygostyle'), BONES, { flat: 1.6 })
  // Sternum and keel. The keel is a thin plate that projects downward
  m.sheet(12, 10, (u, w) => {
    const z = lerp(26, 0, u),
      half = 6.4 * Math.sin(Math.PI * clamp(0.18 + 0.72 * u)),
      x = (w * 2 - 1) * half
    return v(x, lerp(1.5, -11, u) + 0.055 * x * x, z)
  }, () => [[id('sternum'), 1]], BONES) // prettier-ignore
  m.sheet(12, 6, (u, w) => {
    const depth = 8.6 * Math.pow(Math.sin(Math.PI * clamp(0.1 + 0.86 * (1 - u) ** 0.8)), 0.8)
    return v(0, lerp(1.5, -11, u) - depth * w * 0.86, lerp(26, 0, u) + depth * w * 0.5)
  }, () => [[id('keel'), 1]], BONES) // prettier-ignore
  // Skull, with large eye sockets
  const eye = eyeFrame().center
  m.sheet(16, 16, (u, w) => {
    const a = u * Math.PI,
      b = w * Math.PI * 2,
      p = v(0, 34.2, 27.2)
    p.x += Math.sin(a) * Math.cos(b) * 7.4
    p.y += Math.cos(a) * 6.9
    p.z += Math.sin(a) * Math.sin(b) * 9.4
    const d = Math.hypot(p.y - eye.y, p.z - eye.z)
    p.x *= 1 - 0.72 * Math.exp(-((d / 3.4) ** 2))
    return p
  }, () => [[id('head'), 1]], BONES) // prettier-ignore
  m.tube([v(0, 34.2, 35), v(0, 34, 41), v(0, 32.6, 46), v(0, 31, 50)], (u) => lerp(2.9, 0.15, Math.pow(u, 0.8)), one('billUpper'), BONES, {
    steps: 10,
    flat: 0.8,
  })
  for (const s of [1, -1])
    m.tube([v(s * 5.2, 31.2, 29.5), v(s * 4, 29.8, 36), v(s * 2, 29.6, 43), v(0, 30.6, 49.4)], () => 0.55, one('jaw'), BONES, { n: 6 })
  for (const s of SIDES) limb(m, rig, s, long, at, id)
  return m.build()
}

function limb(
  m: Mesher,
  rig: SparrowSkeleton,
  s: Side,
  long: (n: string, a: Vector3, b: Vector3, r: number, o?: { ends?: number; flat?: number }) => void,
  at: (n: string) => Vector3,
  id: (n: string) => number,
): void {
  const k = signOf(s)
  // Ribs
  for (let i = 0; i < 6; i++) {
    const u = i / 5,
      top = v(k * 1.4, lerp(11, 5.2, u), lerp(10, -1.5, u)),
      low = v(k * 4.6, lerp(0.8, -7.4, u), lerp(20, 6, u))
    m.tube([top, v(k * lerp(8.4, 9.4, u), lerp(9.5, 2.6, u), lerp(9.5, -4, u)), v(k * lerp(9.6, 10, u), lerp(3.8, -3.6, u), lerp(13, 0, u)), low], () => 0.36, (w) => [[id('thorax'), 1 - w], [id('ribcage'), Math.min(w, 1 - w) * 2 + 0.02], [id('sternum'), Math.max(0, w - 0.55)]], BONES, { n: 5, steps: 12 }) // prettier-ignore
  }
  // Shoulder girdle. Scapula along the back, coracoid rising from sternum to shoulder, clavicles joined in front as the furcula
  const sh = at(`humerus${s}`)
  m.tube(
    [sh, v(k * 7.2, 14, 5), v(k * 6.4, 8.6, -7)],
    (u) => lerp(0.75, 0.5, u),
    () => [[id(`scapula${s}`), 1]],
    BONES,
    { flat: 0.45, steps: 10 },
  )
  m.tube(
    [v(k * 2.6, 2, 21), v(k * 5.4, 7.4, 18.6), sh],
    (u) => 0.75 + 0.5 * Math.abs(u - 0.5),
    () => [[id(`coracoid${s}`), 1]],
    BONES,
    { steps: 10 },
  )
  m.tube(
    [v(0, -0.6, 27), v(k * 3.4, 4.6, 24.6), v(k * 7, 10.4, 19), sh],
    () => 0.42,
    () => [[id(`furcula${s}`), 1]],
    BONES,
    { n: 6, steps: 12 },
  )
  // Pelvic plate
  m.sheet(8, 5, (u, w) => v(k * lerp(1, 6.6, w), lerp(3.4, -6.5, u) - w * w * 2.4 + 0.6, lerp(-3, -23, u)), () => [[id('pelvis'), 1]], BONES) // prettier-ignore
  const end = (n: string, len: number) => at(n).addScaledVector(new Vector3(0, 1, 0).applyQuaternion(rig.restQuat[id(n)]), len)
  long(`humerus${s}`, sh, at(`ulna${s}`), 0.78, { ends: 1.1 })
  long(`ulna${s}`, at(`ulna${s}`), at(`hand${s}`), 0.62)
  long(`radius${s}`, at(`radius${s}`), end(`radius${s}`, BONE.ulna - 0.6), 0.36, { ends: 0.5 })
  long(`hand${s}`, at(`hand${s}`), at(`digit${s}`), 0.62, { flat: 0.7 })
  long(`digit${s}`, at(`digit${s}`), end(`digit${s}`, BONE.digit), 0.42, { flat: 0.6 })
  long(`alula${s}`, at(`alula${s}`), end(`alula${s}`, 3.2), 0.34)
  long(`femur${s}`, at(`femur${s}`), at(`tibia${s}`), 0.72, { ends: 0.9 })
  long(`tibia${s}`, at(`tibia${s}`), at(`tarsus${s}`), 0.62, { ends: 0.8 })
  // The fibula tapers off partway down
  const f0 = at(`tibia${s}`),
    f1 = at(`tarsus${s}`)
  m.tube(
    [
      f0.clone().add(new Vector3(k * 1, -0.4, 0)),
      f0
        .clone()
        .lerp(f1, 0.55)
        .add(new Vector3(k * 0.8, 0, 0)),
    ],
    (u) => lerp(0.36, 0.1, u),
    () => [[id(`tibia${s}`), 1]],
    BONES,
    { n: 5 },
  )
  long(`tarsus${s}`, f1, end(`tarsus${s}`, BONE.tarsus), 0.52, { ends: 0.8 })
  TOES.forEach((t, i) =>
    t.bones.forEach((len, j) => {
      const n = `toe${i + 1}${'abcde'[j]}${s}`
      long(n, at(n), end(n, len * (j === t.bones.length - 1 ? 0.7 : 0.94)), j === t.bones.length - 1 ? 0.22 : 0.3, { ends: 0.6 })
    }),
  )
}

function muscles(rig: SparrowSkeleton): BufferGeometry {
  const m = new Mesher(),
    id = (n: string) => rig.id(n),
    at = (n: string) => rig.restPos[id(n)].clone().multiplyScalar(1 / MM),
    along = (n: string, len: number) => at(n).addScaledVector(new Vector3(0, 1, 0).applyQuaternion(rig.restQuat[id(n)]), len)
  // Neck muscles
  m.tube([v(0, 10, 14), v(0, 18, 19), v(0, 25, 21.5), v(0, 31, 22.5)], (u) => lerp(3.9, 3.0, u), (u) => [[id('thorax'), Math.max(0, 1 - u * 2.4)], [id('plume1'), Math.max(0, 1 - Math.abs(u - 0.45) * 2.6)], [id('head'), Math.max(0, u * 2 - 1)]], NECK, { n: 12, steps: 14 }) // prettier-ignore
  for (const s of SIDES) {
    const k = signOf(s),
      sh = at(`humerus${s}`),
      arm = along(`humerus${s}`, 6.6)
    // Pectoralis. A thick muscle that fills the sides of the sternum and keel and converges on the ventral side of the base of the humerus
    const keel0 = v(0, -13.6, 1.5),
      keel1 = v(0, -0.5, 24.5),
      outward = new Vector3(0, -0.88, 0.47)
    m.sheet(
      20,
      16,
      (u, w) => {
        const a = w * Math.PI * 2,
          swell = Math.pow(Math.sin(Math.PI * clamp(0.04 + 0.9 * u)), 0.62),
          c = keel0
            .clone()
            .lerp(keel1, u)
            .addScaledVector(outward, 3.1 * swell)
        c.x = k * (0.35 + 4.7 * swell)
        return c.add(new Vector3(k * Math.cos(a) * 4.6 * swell, 0, 0)).addScaledVector(outward, Math.sin(a) * 6.2 * swell)
      },
      () => [
        [id('sternum'), 0.8],
        [id('thorax'), 0.2],
      ],
      PECT,
    )
    m.tube(
      [
        v(k * 6.4, -3, 19),
        v(k * 9, 4.5, 18.5),
        arm.clone().add(new Vector3(-k * 1.5, -2.6, 0.6)),
        arm.clone().add(new Vector3(0, -0.8, 0)),
      ],
      (u) => lerp(4.3, 0.9, Math.pow(u, 0.8)),
      (u) => [
        [id('sternum'), 1 - step(0.2, 0.6, u)],
        [id('thorax'), 0.6 * step(0.1, 0.5, u) * (1 - step(0.6, 0.95, u))],
        [id(`humerus${s}`), step(0.45, 0.95, u)],
      ],
      PECT,
      { n: 12, steps: 14, flat: 0.62 },
    )
    // Supracoracoideus. Lies deep to the pectoralis, along the base of the keel
    m.tube([v(k * 1.7, -9.5, 6), v(k * 2.5, -5.4, 13), v(k * 3.2, 0.5, 18.6), v(k * 5, 6.4, 18.8)], (u) => 2.7 * Math.sin(Math.PI * clamp(0.1 + 0.82 * u)) + 0.3, (u) => [[id('sternum'), 1 - u * 0.8], [id(`coracoid${s}`), u * 0.8]], SUPRA, { n: 9, steps: 14, flat: 0.75 }) // prettier-ignore
    // Its tendon. Runs through the canal between the three shoulder bones, turns as over a pulley and attaches to the dorsal humerus
    const top = along(`humerus${s}`, 4.4).add(new Vector3(0, 1.3, -0.3))
    m.tube([v(k * 5, 6.4, 18.8), v(k * 6.6, 10.6, 18.0), sh.clone().add(new Vector3(-k * 1.4, 1.5, 1.2)), sh.clone().add(new Vector3(k * 0.6, 2.4, 0)), top], () => 0.42, (u) => [[id(`coracoid${s}`), 1 - step(0.4, 0.75, u)], [id(`humerus${s}`), step(0.55, 0.95, u)]], SUPRA, { n: 7, steps: 18 }) // prettier-ignore
    // Thigh and lower leg
    const hip = at(`femur${s}`),
      knee = at(`tibia${s}`),
      ankle = at(`tarsus${s}`)
    m.tube([hip.clone().add(new Vector3(0, 1.5, -4)), hip.clone().lerp(knee, 0.4).add(new Vector3(0, -0.6, -1)), knee.clone().add(new Vector3(0, -0.6, -0.4))], (u) => 1.1 + 3.4 * Math.sin(Math.PI * clamp(0.08 + 0.8 * u)), (u) => [[id('pelvis'), 1 - step(0, 0.6, u)], [id(`femur${s}`), step(0, 0.5, u)]], THIGH, { n: 10, steps: 12 }) // prettier-ignore
    m.tube([knee.clone().add(new Vector3(0, -1.2, -1.4)), knee.clone().lerp(ankle, 0.3).add(new Vector3(0, -0.4, -1.5)), knee.clone().lerp(ankle, 0.62).add(new Vector3(0, 0, -0.8)), ankle.clone().add(new Vector3(0, 1, -0.6))], (u) => 0.5 + 2.6 * Math.sin(Math.PI * clamp(0.12 + 0.72 * u)) * (1 - step(0.6, 0.95, u)), () => [[id(`tibia${s}`), 1]], CALF, { n: 10, steps: 14 }) // prettier-ignore
    // Toe flexor tendons. They wrap behind the ankle, run down the back of the tarsus and branch out to the toes
    const foot = along(`tarsus${s}`, BONE.tarsus - 1),
      behind = new Vector3(-1.1, 0, 0).applyQuaternion(rig.restQuat[id(`tarsus${s}`)])
    m.tube([knee.clone().lerp(ankle, 0.5).add(new Vector3(0, 0, -1.6)), ankle.clone().add(behind).add(new Vector3(0, 0.4, -0.5)), ankle.clone().lerp(foot, 0.5).add(behind), foot.clone().add(behind)], () => 0.3, (u) => [[id(`tibia${s}`), 1 - step(0.25, 0.42, u)], [id(`tarsus${s}`), step(0.25, 0.42, u)]], FLEXOR, { n: 6, steps: 16 }) // prettier-ignore
    TOES.forEach((t, i) => {
      t.bones.slice(0, -1).forEach((len, j) => {
        const n = `toe${i + 1}${'abcde'[j]}${s}`,
          under = new Vector3(0, 0, -0.55).applyQuaternion(rig.restQuat[id(n)])
        m.tube(
          [at(n).add(under), along(n, len).add(under)],
          () => 0.17,
          () => [[id(n), 1]],
          FLEXOR,
          { n: 5, steps: 3 },
        )
      })
    })
  }
  return m.build()
}

const REST = ['#b5524a', '#c98a3f', '#b0605a', '#b5675c', '#d9c9a8', '#a9655f', '#e9e1cf']

/**
 * Schematic of bones and muscles. Pectoralis, supracoracoideus and leg activity is estimated from animation controls, not measured force.
 */
export class SparrowMuscles {
  readonly group = new Group()
  readonly bones: SkinnedMesh
  readonly muscles: SkinnedMesh
  /** Activity from 0 to 1, in the same order as MUSCLES */
  readonly activation = { value: new Float32Array(7) }
  private readonly material: MeshStandardMaterial
  constructor(rig: SparrowSkeleton) {
    const material = new MeshStandardMaterial({ roughness: 0.62, side: 2 })
    material.onBeforeCompile = (s) => {
      s.uniforms.uActivation = this.activation
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aMuscle; varying float vMuscle;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMuscle = aMuscle;')
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vMuscle; uniform float uActivation[ 7 ];')
        .replace(
          '#include <map_fragment>',
          `int mi = int( vMuscle + .5 ); vec3 base[ 7 ]; ${REST.map((c, i) => `base[ ${i} ] = ${glsl(c)};`).join(' ')}
          float act = uActivation[ mi ];
          diffuseColor.rgb = mix( base[ mi ] * 0.82, vec3( 0.95, 0.12, 0.05 ), act * 0.72 );
          totalEmissiveRadiance += vec3( 0.5, 0.05, 0.0 ) * act * 0.35;`,
        )
    }
    this.material = material
    const make = (g: BufferGeometry, name: string) => {
      const mesh = new SkinnedMesh(g, material)
      mesh.name = name
      mesh.bind(rig.skeleton, new Matrix4())
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      this.group.add(mesh)
      return mesh
    }
    this.bones = make(bones(rig), 'bones')
    this.muscles = make(muscles(rig), 'muscles')
    this.group.visible = false
  }

  /** Estimates muscle activity from the pose and load. load is the reaction force from the support, in body weights */
  update(p: Pose, load: number): void {
    const a = this.activation.value,
      flap = p[C.flap],
      ph = p[C.phase],
      w = flap * (0.35 + 0.65 * p[C.power])
    // The pectoralis becomes active shortly before the downstroke starts, the supracoracoideus shortly before the upstroke
    a[PECT] = w * clamp(cycle([[0, 0.55], [0.12, 1], [0.3, 0.85], [0.44, 0.2], [0.55, 0], [0.8, 0], [0.92, 0.2]], ph)) // prettier-ignore
    a[SUPRA] = w * clamp(cycle([[0, 0.05], [0.2, 0], [0.42, 0.25], [0.54, 0.95], [0.68, 0.9], [0.84, 0.25]], ph)) // prettier-ignore
    const push = clamp((load - 1) / 3.5)
    a[THIGH] = clamp(0.12 * Math.min(1, load) + push)
    a[CALF] = clamp(0.16 * Math.min(1, load) + push)
    a[FLEXOR] = clamp(0.5 * p[C.gripL] * p[C.contactL] + push * 0.5)
    a[NECK] = clamp(p[C.reach] * 0.5)
    a[BONES] = 0
  }
  dispose(): void {
    this.bones.geometry.dispose()
    this.muscles.geometry.dispose()
    this.material.dispose()
  }
}
const glsl = (hex: string) => {
  const c = [1, 3, 5].map((i) => Math.pow(parseInt(hex.slice(i, i + 2), 16) / 255, 2.2).toFixed(4))
  return `vec3( ${c.join(', ')} )`
}

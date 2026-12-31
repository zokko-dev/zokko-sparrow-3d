import { BufferAttribute, BufferGeometry, SphereGeometry, Vector3 } from 'three'
import { MM, TOES, type Plumage, type QualitySpec } from './SparrowConfig.ts'
import { clamp, gauss, lerp, spline, step } from './math.ts'
import { COM, EYE } from './SparrowShape.ts'
import { SIDES, type SparrowSkeleton } from './SparrowSkeleton.ts'

type Rgb = readonly [number, number, number]
const lin = (r: number, g: number, b: number): Rgb =>
  [r, g, b].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))) as unknown as Rgb
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]

/** Material kinds, numbered as in keratinHeight in the shader */
const SCALE = 0,
  CLAW = 1,
  BILL = 2,
  SKIN = 3

/** Bill, mouth, tongue, eyelids, legs and claws: the parts not covered by feathers, merged into one mesh */
class Solid {
  position: number[] = []
  color: number[] = []
  part: number[] = []
  skinIndex: number[] = []
  skinWeight: number[] = []
  index: number[] = []
  vertex(p: Vector3, c: Rgb, part: readonly [number, number, number], w: readonly (readonly [number, number])[]): number {
    this.position.push(p.x * MM, p.y * MM, p.z * MM)
    this.color.push(...c)
    this.part.push(...part)
    for (let i = 0; i < 4; i++) {
      this.skinIndex.push(w[i]?.[0] ?? 0)
      this.skinWeight.push(w[i]?.[1] ?? 0)
    }
    return this.position.length / 3 - 1
  }
  /** Connects a rows × cols block of vertices with faces */
  grid(start: number, rows: number, cols: number, flip = false): void {
    for (let i = 0; i < rows - 1; i++)
      for (let j = 0; j < cols - 1; j++) {
        const a = start + i * cols + j,
          b = a + 1,
          c = a + cols,
          d = c + 1
        if (flip) this.index.push(a, c, b, b, c, d)
        else this.index.push(a, b, c, b, d, c)
      }
  }
  build(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute('aPart', new BufferAttribute(new Float32Array(this.part), 3))
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(this.skinIndex), 4))
    g.setAttribute('skinWeight', new BufferAttribute(new Float32Array(this.skinWeight), 4))
    g.setIndex(this.index)
    g.computeVertexNormals()
    weldNormals(g)
    return g
  }
}
/** Averages the normals of vertices at the same position to hide seams. Edges where the normals differ a lot are left alone */
function weldNormals(g: BufferGeometry): void {
  const p = g.getAttribute('position'),
    n = g.getAttribute('normal'),
    map = new Map<string, number[]>()
  for (let i = 0; i < p.count; i++) {
    const k = `${Math.round(p.getX(i) * 1e7)},${Math.round(p.getY(i) * 1e7)},${Math.round(p.getZ(i) * 1e7)}`
    const l = map.get(k)
    if (l) l.push(i)
    else map.set(k, [i])
  }
  const a = new Vector3(),
    b = new Vector3()
  for (const l of map.values()) {
    if (l.length < 2) continue
    a.set(0, 0, 0)
    for (const i of l) a.add(b.fromBufferAttribute(n, i))
    if (a.length() < l.length * 0.6) continue
    a.normalize()
    for (const i of l) n.setXYZ(i, a.x, a.y, a.z)
  }
}

/** Side view of the bill (drawing coordinates): a series of z values and the y at each one */
const BILL_Z = [36.4, 38.4, 40.4, 42.4, 44.4, 46.4, 48.2, 49.6, 50.5]
const CULMEN = [36.6, 37.3, 37.45, 37.05, 36.1, 34.85, 33.35, 32.0, 31.05]
const TOMIUM = [30.7, 31.45, 31.8, 31.95, 31.95, 31.8, 31.5, 31.15, 30.95]
const GONYS = [28.4, 28.15, 28.05, 28.2, 28.7, 29.35, 30.05, 30.65, 30.95]
const HALF = [4.0, 3.95, 3.7, 3.25, 2.65, 1.95, 1.25, 0.6, 0.1]
/** Outline of the closed bill at a given z (drawing coordinates). θ runs as on the body surface: 0 at the top, π/2 on the left, π at the bottom */
export function billSurface(z: number, theta: number, out: Vector3): Vector3 {
  const t = clamp((z - BILL_Z[0]) / 2, 0, 5),
    up = Math.cos(theta),
    side = Math.sin(theta),
    w = spline(HALF, t) * (up < 0 ? 0.89 : 1),
    y = lerp(spline(TOMIUM, t), spline(up < 0 ? GONYS : CULMEN, t), Math.pow(Math.abs(up), 0.8))
  return out.set(Math.sign(side) * Math.pow(Math.abs(side), up < 0 ? 0.8 : 0.95) * w, y - COM[1], z - COM[0])
}
/** Tip of the bill (bind pose, mm). This is the point that reaches the target when pecking */
export const BILL_TIP = new Vector3(0, 30.95 - COM[1], 50.5 - COM[0])
/** Where a seed is held, between the upper and lower bill */
export const BILL_HOLD = new Vector3(0, 31.55 - COM[1], 47.2 - COM[0])

export function buildParts(rig: SparrowSkeleton, plumage: Plumage, q: QualitySpec): BufferGeometry {
  const s = new Solid()
  bill(s, rig, plumage, q)
  for (const side of SIDES) {
    lids(s, rig, side === 'L' ? 1 : -1, q)
    leg(s, rig, side, q, plumage)
  }
  return s.build()
}

function bill(s: Solid, rig: SparrowSkeleton, plumage: Plumage, q: QualitySpec): void {
  const upper = rig.id('billUpper'),
    jaw = rig.id('jaw'),
    head = rig.id('head'),
    rows = q.radial >= 12 ? 25 : 11,
    cols = q.radial >= 12 ? 21 : 9,
    p = new Vector3(),
    horn = lin(33, 32, 35),
    pale = lin(74, 72, 76),
    yellow = lin(206, 160, 74),
    gape = mix(lin(120, 84, 74), lin(236, 196, 96), plumage.juvenile),
    mouth = lin(120, 52, 48)
  const color = (u: number, lower: boolean, edge: number): Rgb => {
    let c = mix(horn, pale, 0.25 * edge + (lower ? 0.18 : 0.05))
    // Yellow at the base. Adults also show it at some times of year
    const y = plumage.billYellow * (1 - step(lower ? 0.35 : 0.12, lower ? 0.85 : 0.6, u))
    c = mix(c, yellow, y * 0.85)
    return mix(c, gape, (1 - step(0.0, 0.16, u)) * (0.35 + 0.65 * plumage.juvenile) * edge)
  }
  const at = (u: number) => u * (BILL_Z.length - 1)
  // Upper bill
  let start = s.position.length / 3
  for (let i = 0; i < rows; i++) {
    const u = i / (rows - 1),
      t = at(u),
      z = spline(BILL_Z, t),
      top = spline(CULMEN, t),
      tom = spline(TOMIUM, t),
      w = Math.max(0.04, spline(HALF, t))
    for (let j = 0; j < cols; j++) {
      const a = (j / (cols - 1)) * Math.PI,
        c = Math.cos(a),
        x = Math.sign(c) * Math.pow(Math.abs(c), 0.95) * w,
        y = lerp(tom, top, Math.pow(Math.sin(a), 0.82))
      p.set(x, y - COM[1], z - COM[0])
      // The nostrils are shallow oval pits on either side of the base
      const d = Math.hypot((z - 40.9) / 0.85, (y - 35.35) / 0.5),
        nostril = Math.exp(-d * d) * (Math.abs(x) > 0.6 ? 1 : 0)
      p.x -= Math.sign(x) * 0.42 * nostril
      const col = mix(color(u, false, 1 - Math.sin(a)), [0.004, 0.003, 0.003], clamp(nostril * 1.4) * 0.95)
      s.vertex(p, col, [(a / Math.PI) * 2 - 1, z - 36, BILL], [[u < 0.08 ? head : upper, 1]])
    }
  }
  s.grid(start, rows, cols)
  // Underside of the upper bill (palate)
  start = s.position.length / 3
  for (let i = 0; i < rows; i++) {
    const u = i / (rows - 1),
      t = at(u),
      z = spline(BILL_Z, t),
      top = spline(CULMEN, t),
      tom = spline(TOMIUM, t),
      w = Math.max(0.03, spline(HALF, t) * 0.97)
    for (let j = 0; j < 9; j++) {
      const a = (j / 8) * Math.PI
      p.set(Math.cos(a) * w, lerp(tom, top, 0.42 * Math.sin(a)) + 0.02 - COM[1], z - COM[0])
      s.vertex(p, mix(mouth, horn, step(0.45, 0.9, u) + 0.4 * Math.abs(Math.cos(a))), [Math.cos(a), z - 36, SKIN], [[upper, 1]])
    }
  }
  s.grid(start, rows, 9, true)
  // Lower bill and its inner surface
  start = s.position.length / 3
  const lowRows = rows
  for (let i = 0; i < lowRows; i++) {
    const u = i / (lowRows - 1),
      t = at(u) * 0.985,
      z = spline(BILL_Z, t) - 0.12,
      bottom = spline(GONYS, t) + 0.04,
      tom = spline(TOMIUM, t) - 0.05,
      w = Math.max(0.03, spline(HALF, t) * 0.89)
    for (let j = 0; j < cols; j++) {
      const a = (j / (cols - 1)) * Math.PI,
        c = Math.cos(a)
      p.set(Math.sign(c) * Math.pow(Math.abs(c), 0.8) * w, lerp(tom, bottom, Math.pow(Math.sin(a), 0.8)) - COM[1], z - COM[0])
      // Leave a thin dark line where the upper and lower bill meet
      const seam = 1 - step(0.02, 0.2, Math.sin(a))
      s.vertex(p, mix(color(u, true, 1 - Math.sin(a)), [0.004, 0.003, 0.003], seam), [(a / Math.PI) * 2 - 1, z - 36, BILL], [[jaw, 1]])
    }
  }
  s.grid(start, lowRows, cols, true)
  start = s.position.length / 3
  for (let i = 0; i < lowRows; i++) {
    const u = i / (lowRows - 1),
      t = at(u) * 0.985,
      z = spline(BILL_Z, t) - 0.12,
      bottom = spline(GONYS, t),
      tom = spline(TOMIUM, t) - 0.06,
      w = Math.max(0.02, spline(HALF, t) * 0.86)
    for (let j = 0; j < 9; j++) {
      const a = (j / 8) * Math.PI
      p.set(Math.cos(a) * w, lerp(tom, bottom, 0.55 * Math.sin(a)) - COM[1], z - COM[0])
      s.vertex(p, mix(mouth, horn, step(0.5, 0.95, u) + 0.35 * Math.abs(Math.cos(a))), [Math.cos(a), z - 36, SKIN], [[jaw, 1]])
    }
  }
  s.grid(start, lowRows, 9)
  // Back of the mouth. Closes it off so the inside of the head does not show when the bill opens
  start = s.position.length / 3
  for (let i = 0; i < 4; i++)
    for (let j = 0; j <= 14; j++) {
      const a = (j / 14) * Math.PI * 2,
        r = 1 - i / 3
      p.set(Math.cos(a) * 3.9 * r, 32.3 + Math.sin(a) * 4.0 * r - COM[1], 37.4 - 2.4 * (1 - r * r) - COM[0])
      s.vertex(p, mix(mouth, [0.02, 0.006, 0.005], 1 - r * 0.7), [0, 0, SKIN], [[head, 0.6], [jaw, 0.4]]) // prettier-ignore
    }
  s.grid(start, 4, 15)
  // Tongue. Thin and small enough to fit inside the closed bill
  const tongue = rig.id('tongue')
  start = s.position.length / 3
  for (let i = 0; i <= 10; i++) {
    const u = i / 10,
      z = lerp(36.8, 46.2, u),
      w = 1.25 * Math.sqrt(Math.max(0.004, 1 - Math.pow(u, 3))) * lerp(1, 0.55, u),
      y = 30.55 + 0.75 * u
    for (let j = 0; j <= 10; j++) {
      const a = (j / 10) * Math.PI * 2
      p.set(Math.cos(a) * w, y + Math.sin(a) * 0.32 * (1 - 0.4 * u) - COM[1], z - COM[0])
      s.vertex(p, mix(lin(186, 104, 98), lin(150, 96, 90), u), [0, z, SKIN], [[tongue, 1]])
    }
  }
  s.grid(start, 11, 11)
}

function lids(s: Solid, rig: SparrowSkeleton, k: number, q: QualitySpec): void {
  const side = k > 0 ? 'L' : 'R',
    n = q.radial >= 12 ? 20 : 10,
    p = new Vector3(),
    eye = rig.id(`eye${side}`),
    put = (x: number, y: number, z: number) =>
      p
        .set(k * x, y, z)
        .applyQuaternion(rig.restQuat[eye])
        .addScaledVector(rig.restPos[eye], 1 / MM),
    skin = lin(78, 71, 66),
    rim = lin(40, 35, 33)
  // Thin ring around the eye
  let start = s.position.length / 3
  const R = EYE.open + 0.1,
    depth = Math.sqrt(EYE.r ** 2 - R ** 2),
    rows = q.radial >= 12 ? 41 : 17
  for (let i = 0; i < rows; i++) {
    const a = (i / (rows - 1)) * Math.PI * 2,
      bump = 1 + 0.1 * Math.sin(a * 34) * Math.sin(a * 13)
    for (let j = 0; j <= 8; j++) {
      const b = (j / 8) * Math.PI * 2,
        tube = 0.36 * bump,
        r = R + 0.12 + Math.cos(b) * tube
      put(depth + 0.1 + Math.sin(b) * tube * 0.95, Math.sin(a) * r, Math.cos(a) * r)
      s.vertex(p, mix(skin, rim, Math.cos(b) < 0 ? 0.35 : 0.05), [a, b, SKIN], [[rig.id('head'), 1]])
    }
  }
  s.grid(start, rows, 9, k > 0)
  // Upper and lower eyelids. They turn about the axis through the two corners of the eye, following the curve of the eyeball
  for (const [bone, dir] of [
    [rig.id(`lidUpper${side}`), 1],
    [rig.id(`lidLower${side}`), -1],
  ] as const) {
    start = s.position.length / 3
    for (let i = 0; i <= 8; i++) {
      const w = (i / 8) * 1.9,
        // Keep the lids outside the corneal bulge and the nictitating membrane so that no reflection shows when they are closed
        r = EYE.r + 0.3 + 0.1 * gauss(w, 0.1)
      for (let j = 0; j <= n; j++) {
        const z = (j / n) * Math.PI
        put(Math.cos(w) * Math.sin(z) * r, dir * Math.sin(w) * Math.sin(z) * r, Math.cos(z) * r)
        s.vertex(p, mix(rim, skin, step(0.02, 0.18, w)), [z, w * 4, SKIN], [[bone, 1]])
      }
    }
    s.grid(start, 9, n + 1, k * dir < 0)
  }
}

/** Nictitating membrane. Hidden at the inner corner of the eye until it sweeps across the cornea. The origin is the eyeball center */
export function buildNictitans(k: number): BufferGeometry {
  const g = new BufferGeometry(),
    pos: number[] = [],
    idx: number[] = [],
    r = (EYE.r + 0.255) * MM
  for (let i = 0; i <= 14; i++)
    for (let j = 0; j <= 12; j++) {
      // The membrane spans 105° around the vertical axis, from the front edge backward
      const w = (i / 14) * 1.85,
        a = (j / 12) * Math.PI
      pos.push(k * Math.sin(w) * Math.sin(a) * r, Math.cos(a) * r, Math.cos(w) * Math.sin(a) * r)
    }
  for (let i = 0; i < 14; i++)
    for (let j = 0; j < 12; j++) {
      const a = i * 13 + j
      if (k > 0) idx.push(a, a + 1, a + 13, a + 1, a + 14, a + 13)
      else idx.push(a, a + 13, a + 1, a + 1, a + 13, a + 14)
    }
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** Eyeball and cornea. Shaped around +X as the outward axis, then turned to face left or right */
export function buildEye(k: number, cornea: boolean, q: QualitySpec): BufferGeometry {
  const n = q.radial * 2 + 8,
    g = new SphereGeometry(1, n, Math.round(n * 0.7)),
    p = g.getAttribute('position'),
    eye = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i),
      out = k * x,
      a = Math.acos(clamp(out, -1, 1))
    // The cornea bulges forward slightly, and the iris flattens out behind it
    const r = cornea ? EYE.r + 0.03 + 0.19 * (1 - step(0.35, 0.95, a)) : EYE.r - 0.3 * (1 - step(0.5, 0.86, a))
    p.setXYZ(i, x * r * MM, y * r * MM, z * r * MM)
    eye.set([out, y, z], i * 3)
  }
  g.setAttribute('aEye', new BufferAttribute(eye, 3))
  g.deleteAttribute('uv')
  g.computeVertexNormals()
  weldNormals(g)
  return g
}

interface Ring {
  c: Vector3
  /** Direction of angle 0 around the ring (front or top), and the direction perpendicular to it */
  a: Vector3
  b: Vector3
  /** Front-to-back and side-to-side radii. The rear (or underside) is scaled by back */
  ra: number
  rb: number
  back: number
  y: number
  color: Rgb
  under: Rgb
  kind: number
  w: [number, number][]
}
function tube(s: Solid, rings: Ring[], n: number, flip: boolean): void {
  const start = s.position.length / 3,
    p = new Vector3()
  for (const r of rings)
    for (let j = 0; j <= n; j++) {
      const t = (j / n) * 2 - 1,
        a = t * Math.PI,
        c = Math.cos(a)
      p.copy(r.c)
        .addScaledVector(r.a, c * r.ra * (c < 0 ? r.back : 1))
        .addScaledVector(r.b, Math.sin(a) * r.rb)
      s.vertex(p, mix(r.color, r.under, step(0.2, -0.6, c)), [t, r.y, r.kind], r.w)
    }
  s.grid(start, rings.length, n + 1, flip)
}

/** Scaly leg from the ankle down, with its 4 toes and claws */
function leg(s: Solid, rig: SparrowSkeleton, side: 'L' | 'R', q: QualitySpec, plumage: Plumage): void {
  const tibia = rig.id(`tibia${side}`),
    tarsus = rig.id(`tarsus${side}`),
    n = q.radial,
    rich = q.radial >= 12,
    flesh = mix(lin(160, 116, 100), lin(196, 156, 140), plumage.juvenile * 0.7),
    dusk = lin(128, 90, 78),
    pad = lin(176, 138, 112),
    horn = lin(52, 43, 40),
    X = (i: number) => new Vector3(1, 0, 0).applyQuaternion(rig.restQuat[i]),
    Y = (i: number) => new Vector3(0, 1, 0).applyQuaternion(rig.restQuat[i]),
    Z = (i: number) => new Vector3(0, 0, 1).applyQuaternion(rig.restQuat[i]),
    at = (i: number) => rig.restPos[i].clone().multiplyScalar(1 / MM)
  const rings: Ring[] = [],
    ankle = at(tarsus),
    dir = Y(tarsus)
  // The part above the ankle that goes under the feathers
  for (const [d, r] of [
    [-4.2, 1.15],
    [-2, 1.25],
    [-0.8, 1.42],
  ] as const)
    // prettier-ignore
    rings.push({ c: ankle.clone().addScaledVector(Y(tibia), d), a: X(tibia), b: Z(tibia), ra: r, rb: r * 0.92, back: 1, y: d, color: flesh, under: dusk, kind: SCALE, w: [[tibia, 1]] })
  const m = rich ? 14 : 5
  for (let i = 0; i <= m; i++) {
    const u = i / m,
      r = spline([1.3, 0.98, 0.82, 0.78, 0.82, 0.98, 1.18], u * 6),
      w = step(-0.05, 0.12, u)
    rings.push({
      c: ankle.clone().addScaledVector(dir, u * 17.6), a: X(tarsus), b: Z(tarsus), ra: r, rb: r * 0.74, back: 1.12, y: 0.4 + u * 17.6,
      color: mix(flesh, dusk, 0.35 * gauss(u, 0.1) + 0.2 * gauss(u - 1, 0.12)), under: mix(dusk, flesh, 0.5), kind: SCALE, w: [[tarsus, w], [tibia, 1 - w]],
    }) // prettier-ignore
  }
  // Round off the end where the toes attach
  const last = rings[rings.length - 1]
  for (const [d, k] of [
    [0.5, 0.86],
    [0.95, 0.5],
    [1.15, 0.05],
  ] as const)
    // prettier-ignore
    rings.push({ ...last, c: last.c.clone().addScaledVector(dir, d), ra: last.ra * k, rb: last.rb * k, y: last.y + d })
  tube(s, rings, n, true)

  TOES.forEach((toe, t) => {
    const ids = toe.bones.map((_, j) => rig.id(`toe${t + 1}${'abcde'[j]}${side}`)),
      out: Ring[] = [],
      seg = rich ? 5 : 2
    let y = 0
    const first = at(ids[0]),
      R = toe.radius
    // Sink the base into the foot
    out.push({
      c: first.clone().addScaledVector(Y(ids[0]), -1.5),
      a: Z(ids[0]),
      b: X(ids[0]),
      ra: 0.05,
      rb: 0.05,
      back: 1,
      y: -1.5,
      color: flesh,
      under: pad,
      kind: SCALE,
      w: [[tarsus, 1]],
    })
    out.push({
      c: first.clone().addScaledVector(Y(ids[0]), -1.2),
      a: Z(ids[0]),
      b: X(ids[0]),
      ra: R * 0.7,
      rb: R * 0.8,
      back: 1,
      y: -1.2,
      color: flesh,
      under: pad,
      kind: SCALE,
      w: [[tarsus, 1]],
    })
    ids.slice(0, -1).forEach((id, j) => {
      const len = toe.bones[j],
        base = at(id),
        taper = lerp(1, 0.8, j / Math.max(1, ids.length - 2))
      for (let i = 0; i <= seg; i++) {
        const u = i / seg
        if (j && !i) continue
        const joint = gauss(u, 0.16) + gauss(u - 1, 0.16),
          r = R * taper * (0.86 + 0.2 * joint),
          prev = j ? ids[j - 1] : tarsus,
          next = j + 1 < ids.length ? ids[j + 1] : id,
          w: [number, number][] =
            u < 0.25 ? [[id, 0.5 + 2 * u], [prev, 0.5 - 2 * u]] : u > 0.75 ? [[id, 0.5 + 2 * (1 - u)], [next, 0.5 - 2 * (1 - u)]] : [[id, 1]] // prettier-ignore
        out.push({
          c: base.clone().addScaledVector(Y(id), u * len), a: Z(id), b: X(id), ra: r * 0.92, rb: r, back: 1 + 0.3 * joint, y: y + u * len,
          color: mix(flesh, dusk, 0.3 * joint), under: pad, kind: SCALE, w: w.filter(([, v]) => v > 0.001),
        }) // prettier-ignore
      }
      y += len
    })
    tube(s, out, n, true)
    // Claw. Rounded on top, curving to a fine point
    const id = ids[ids.length - 1],
      len = toe.bones[toe.bones.length - 1],
      claw: Ring[] = [],
      k = rich ? 9 : 4,
      base = at(id),
      ax = Y(id),
      up = Z(id),
      r0 = R * 0.66
    for (let i = 0; i <= k; i++) {
      const u = i / k,
        bendA = u * (t ? 1.0 : 1.12),
        c = base
          .clone()
          .addScaledVector(ax, Math.sin(bendA) * len * 0.98 - 0.35)
          .addScaledVector(up, -(1 - Math.cos(bendA)) * len * 0.86),
        nrm = up.clone().multiplyScalar(Math.cos(bendA)).addScaledVector(ax, Math.sin(bendA)),
        r = Math.max(0.02, r0 * Math.pow(1 - u, 0.72))
      claw.push({ c, a: nrm, b: X(id), ra: r * 1.05, rb: r * 0.66, back: 0.9, y: u * len, color: mix(mix(horn, flesh, 0.35), horn, step(0, 0.25, u)), under: mix(horn, flesh, 0.2), kind: CLAW, w: [[id, 1]] }) // prettier-ignore
    }
    tube(s, claw, n, true)
  })
}

import { BufferAttribute, BufferGeometry, DataTexture, FloatType, RGBAFormat, Vector3 } from 'three'
import { BONE, DEG, MM, REGION, type Plumage, type QualitySpec } from './SparrowConfig.ts'
import { cellRect, type CellName } from './SparrowFeatherAtlas.ts'
import { clamp, lerp, Rng, step } from './math.ts'
import { billSurface } from './SparrowParts.ts'
import { lookAt, TONE, type Look } from './SparrowPlumage.ts'
import { body, COM, EYE, shank, surfaceFrame, T_MAX, type Surface } from './SparrowShape.ts'
import { SIDES, signOf, type Side, type SparrowSkeleton } from './SparrowSkeleton.ts'
import { DORSAL, FWD, LEFT, type RigFeather } from './SparrowWingRig.ts'

/** Container that vertices are appended to. Each feather has its own vertices, so the count is known in advance. */
class Builder {
  readonly position: number[] = []
  readonly normal: number[] = []
  readonly uv: number[] = []
  readonly color: number[] = []
  readonly skinIndex: number[] = []
  readonly skinWeight: number[] = []
  readonly index: number[] = []
  readonly extra: Record<string, number[]> = {}
  get count() {
    return this.position.length / 3
  }
  build(sizes: Record<string, number>, colors = true): BufferGeometry {
    const g = new BufferGeometry(),
      f = (a: number[], n: number) => new BufferAttribute(new Float32Array(a), n)
    g.setAttribute('position', f(this.position, 3))
    g.setAttribute('normal', f(this.normal, 3))
    if (this.uv.length) g.setAttribute('uv', f(this.uv, 2))
    if (colors) g.setAttribute('color', f(this.color, 3))
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(this.skinIndex), 4))
    g.setAttribute('skinWeight', f(this.skinWeight, 4))
    for (const [name, a] of Object.entries(this.extra)) g.setAttribute(name, f(a, sizes[name]))
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1))
    return g
  }
}

/** Bone weights. Keeps the four largest and scales them to sum to 1. */
type Weights = [number, number][]
function pushWeights(b: Builder, w: Weights): void {
  w.sort((p, q) => q[1] - p[1])
  const top = w.slice(0, 4),
    sum = top.reduce((s, [, v]) => s + v, 0)
  for (let i = 0; i < 4; i++) {
    b.skinIndex.push(top[i]?.[0] ?? 0)
    b.skinWeight.push(top[i] ? top[i][1] / sum : 0)
  }
}

/** Weights for the body and head surface. The neck blends its control points with a B-spline to keep the feathered surface continuous. */
export function bodyWeights(rig: SparrowSkeleton, t: number, theta: number, p: Vector3): Weights {
  const phi = Math.abs(theta > Math.PI ? theta - 2 * Math.PI : theta),
    y = p.y + COM[1],
    z = p.z + COM[0],
    w = new Map<number, number>(),
    add = (name: string, v: number) => v > 1e-3 && w.set(rig.id(name), (w.get(rig.id(name)) ?? 0) + v)
  const chain = ['thorax', 'plume0', 'plume1', 'plume2', 'plume3', 'head'],
    // The nape and cheeks move with the head, while the throat starts blending into the chest sooner
    hold = lerp(lerp(4.7, 5.9, step(0.7, 1.2, phi)), 3.0, step(1.4, 2.6, phi)),
    // Behind the shoulders, fix the back and the sides under the wings to the thorax. Retracting the neck then does not push them
    // out over the wings, and extending it leaves no valley between the wings.
    end = lerp(8.9, 10.2, step(1.75, 2.4, phi)),
    u = clamp((end - t) / (end - hold)) * 5,
    i = Math.min(4, Math.floor(u)),
    f = u - i,
    basis = [(1 - f) ** 3 / 6, (3 * f ** 3 - 6 * f ** 2 + 4) / 6, (-3 * f ** 3 + 3 * f ** 2 + 3 * f + 1) / 6, f ** 3 / 6]
  if (t < hold) add('head', 1)
  else if (t < end) for (let k = 0; k < 4; k++) add(chain[clamp(i - 1 + k, 0, 5)], basis[k])
  else add('thorax', 1)
  const scale = (k: number) => w.forEach((v, key) => w.set(key, v * k))
  if (t < 2.6 && phi > 2.3) {
    const k = 0.75 * (1 - step(1.2, 2.6, t)) * step(2.3, 2.75, phi)
    scale(1 - k)
    add('jaw', k)
  }
  if (t > 1 && t < 6.5 && phi > 2) {
    const k = 0.6 * step(1, 2.4, t) * (1 - step(4.5, 6.5, t)) * step(2, 2.7, phi)
    scale(1 - k)
    add('throat', k)
  }
  if (t > 8 && t < 12.5) {
    const s = step(8, 9.4, t) * (1 - step(11.2, 12.5, t)),
      side = s * 0.6 * step(1.0, 1.5, phi) * (1 - step(2.2, 2.7, phi)),
      front = s * 0.7 * step(2.2, 2.7, phi)
    scale(1 - side - front)
    add('ribcage', side)
    add('sternum', front)
  }
  if (t > 11.2) {
    const k = step(11.2, 13, t),
      c = step(13.8, 15.4, t),
      g = step(15, 16.6, t)
    scale(1 - k)
    add('synsacrum', k * (1 - c))
    add('caudal', k * c * (1 - g))
    add('pygostyle', k * g)
  }
  // Feathers where the leg emerges are pulled slightly by the leg's motion
  for (const s of SIDES) {
    const d = Math.hypot((p.x - signOf(s) * 9) * 0.8, y + 24, z + 3.5),
      k = 0.4 * (1 - step(3, 11, d))
    if (k > 0.01) {
      scale(1 - k)
      add(`tibia${s}`, k)
    }
  }
  return [...w]
}

const ATTR = { aRoot: 3, aNormal: 3, aFlow: 3, aRegion: 4, aAux: 4, aLocal: 2, aFeather: 1 } as const

/** The down layer under the feathers. Painted in a darker shade of the plumage color, so no break in color shows between feathers. */
export function buildHull(rig: SparrowSkeleton, plumage: Plumage, q: QualitySpec): BufferGeometry {
  const b = new Builder(),
    p = new Vector3(),
    n = new Vector3(),
    f = new Vector3(),
    rng = new Rng(7),
    fine = q.radial >= 12 ? 1 : 0.6,
    rows = Math.round(96 * fine),
    cols = Math.round(56 * fine)
  b.extra.aRegion = []
  b.extra.aAux = []
  for (let i = 0; i <= rows; i++)
    for (let k = 0; k <= cols; k++) {
      const t = (i / rows) * T_MAX,
        th = ((k % cols) / cols) * Math.PI * 2
      body.point(t, th, p)
      surfaceFrame(body, t, th, n, f)
      const look = lookAt(t, th, p, plumage, 0, 0.8)
      if (look.cells[0].startsWith('MA')) look.color.set(0.09, 0.052, 0.03)
      else if (look.cells[0].startsWith('RU')) look.color.set(0.2, 0.13, 0.075)
      b.position.push(p.x * MM, p.y * MM, p.z * MM)
      b.normal.push(n.x, n.y, n.z)
      b.color.push(look.color.x, look.color.y, look.color.z)
      pushWeights(b, bodyWeights(rig, t, th, p))
      b.extra.aRegion.push(look.region[0], look.region[1], look.region[2], rng.next())
      // Coordinates along the feather flow (mm). Width comes from the circumference, and length is converted from t.
      b.extra.aAux.push(((k / cols) * 2 - 1) * Math.PI * 12, t * 5.6, look.press, 0)
    }
  const w = cols + 1
  for (let i = 0; i < rows; i++)
    for (let k = 0; k < cols; k++) {
      const a = i * w + k
      b.index.push(a, a + 1, a + w, a + 1, a + w + 1, a + w)
    }
  billCollar(b, rig, plumage, cols)
  // Add the lower legs and the wing membranes in the same format
  for (const s of SIDES) {
    const k = signOf(s),
      bone = rig.id(`tibia${s}`),
      start = b.count,
      R = 14,
      C = 12
    for (let i = 0; i <= R; i++)
      for (let c = 0; c <= C; c++) {
        const t = (i / R) * 6,
          th = ((c % C) / C) * Math.PI * 2
        shank.point(t, th, p)
        surfaceFrame(shank, t, th, n, f)
        toWorld(rig, bone, p, n, k)
        b.position.push(p.x * MM, p.y * MM, p.z * MM)
        b.normal.push(n.x, n.y, n.z)
        b.color.push(TONE.shank[0] * 0.5, TONE.shank[1] * 0.5, TONE.shank[2] * 0.5)
        pushWeights(b, [[bone, 1]])
        b.extra.aRegion.push(REGION.thigh, REGION.thigh, 0, 0)
        b.extra.aAux.push((c / C) * 14, t * 3, 0, 0)
      }
    for (let i = 0; i < R; i++)
      for (let c = 0; c < C; c++) {
        const a = start + i * (C + 1) + c
        // Converting to bone coordinates flips the left side only, so restore its winding here
        if (k > 0) b.index.push(a, a + C + 1, a + 1, a + 1, a + C + 1, a + C + 2)
        else b.index.push(a, a + 1, a + C + 1, a + 1, a + C + 2, a + C + 1)
      }
    armSkin(b, rig, s)
  }
  return b.build(ATTR)
}

/** Skin from the front edge of the head into the base of the bill. Without it, the inside of the head shows through the seam. */
function billCollar(b: Builder, rig: SparrowSkeleton, plumage: Plumage, cols: number): void {
  const start = b.count,
    rows = 3,
    p = new Vector3(),
    q = new Vector3(),
    n = new Vector3(),
    f = new Vector3(),
    // Middle of the bill where the head ends (mm)
    core = new Vector3(0, 32.4 - COM[1], 0)
  for (let i = 0; i <= rows; i++)
    for (let k = 0; k <= cols; k++) {
      const th = ((k % cols) / cols) * Math.PI * 2,
        u = i / rows
      body.point(0, th, p)
      surfaceFrame(body, 0, th, n, f)
      const look = lookAt(0, th, p, plumage, 0, lerp(0.35, 0.8, u)),
        w = bodyWeights(rig, 0, th, p)
      // End inside the bill, a little behind the edge of the head
      billSurface(p.z + COM[0] - 0.6, th, q)
        .sub(core.setZ(q.z))
        .multiplyScalar(0.8)
        .add(core)
      q.lerp(p, u)
      n.lerp(f.set(0, 0, 1), 1 - u).normalize()
      b.position.push(q.x * MM, q.y * MM, q.z * MM)
      b.normal.push(n.x, n.y, n.z)
      b.color.push(look.color.x, look.color.y, look.color.z)
      pushWeights(b, w)
      b.extra.aRegion.push(look.region[0], look.region[1], look.region[2], 0)
      b.extra.aAux.push(((k / cols) * 2 - 1) * Math.PI * 12, u - 1, 0, 0)
    }
  const w = cols + 1
  for (let i = 0; i < rows; i++)
    for (let k = 0; k < cols; k++) {
      const a = start + i * w + k
      b.index.push(a, a + 1, a + w, a + 1, a + w + 1, a + w)
    }
}

/** From coordinates along the lower leg bone (mm) to bind pose world coordinates (mm) */
function toWorld(rig: SparrowSkeleton, bone: number, p: Vector3, n: Vector3 | null, mirror: number): void {
  // In bone coordinates, Y runs along the bone and Z is left-right. On the surface, X is left-right and Z is front-back, so swap them.
  const q = rig.restQuat[bone],
    o = rig.restPos[bone],
    turn = (v: Vector3) => v.set(v.z, v.y, v.x * mirror).applyQuaternion(q)
  turn(p)
  p.x += o.x / MM
  p.y += o.y / MM
  p.z += o.z / MM
  if (n) turn(n)
}

/** From wing plane coordinates (outward from the shoulder, forward, dorsal; mm) to bind pose world coordinates */
const wingPoint = (rig: SparrowSkeleton, out: number, fwd: number, up: number, side: Side, v: Vector3) => {
  const o = rig.restPos[rig.id('humerusL')]
  v.set(o.x / MM, o.y / MM, o.z / MM)
    .addScaledVector(LEFT, out)
    .addScaledVector(FWD, fwd)
    .addScaledVector(DORSAL, up)
  if (side === 'R') v.x = -v.x
  return v
}
/** Planform of the arm and propatagium. s runs from 0 at the shoulder to 1 at the wingtip end. */
function armOutline(s: number): { out: number; lead: number; trail: number; thick: number } {
  const at = (v: readonly number[]) => {
    const x = clamp(s) * (v.length - 1),
      i = Math.min(v.length - 2, Math.floor(x))
    return lerp(v[i], v[i + 1], x - i)
  }
  return {
    out: at([-3, 4, 11, 18, 25, 32, 36.5, 42, 48, 53.5]),
    lead: at([4.5, 5.4, 5.4, 4.9, 4.0, 2.9, 2.0, 0.7, -0.6, -1.8]),
    trail: at([-10, -12.5, -13.4, -12, -8.6, -5.4, -3.8, -4.0, -4.6, -4.4]),
    thick: at([5.2, 5, 4.4, 3.6, 3.0, 2.4, 2.1, 1.7, 1.2, 0.6]),
  }
}
/** Half the thickness of the arm membrane. Evaluated at each point along a feather so the feather does not sink into the membrane. */
function armHeight(out: number, fwd: number): number {
  let s = 0
  for (let k = 0.5; k > 0.004; k /= 2) if (armOutline(s + k).out < out) s += k
  const o = armOutline(s),
    c = clamp((fwd - o.lead) / (o.trail - o.lead))
  return o.thick * 0.5 * Math.sqrt(Math.max(0, 4 * c * (1 - c))) * (1.25 - 0.5 * c)
}
function armWeights(rig: SparrowSkeleton, side: Side, out: number, fwd: number): Weights {
  const id = (n: string) => rig.id(`${n}${side}`),
    w: Weights = [],
    near = (n: string, ax: number, ay: number, bx: number, by: number, k = 1) => {
      const dx = bx - ax,
        dy = by - ay,
        t = clamp(((out - ax) * dx + (fwd - ay) * dy) / (dx * dx + dy * dy)),
        d = Math.hypot(out - ax - t * dx, fwd - ay - t * dy)
      w.push([id(n), k / (0.8 + d * d * d * 0.02 + d)])
    }
  const c = Math.cos,
    sn = Math.sin,
    ex = BONE.humerus * c(26 * DEG),
    ey = -BONE.humerus * sn(26 * DEG),
    wx = ex + BONE.ulna * c(20 * DEG),
    wy = ey + BONE.ulna * sn(20 * DEG),
    dx = wx + 18 * c(7 * DEG),
    dy = wy - 18 * sn(7 * DEG)
  near('humerus', 0, 0, ex, ey)
  near('ulna', ex, ey, wx, wy)
  near('hand', wx, wy, dx, dy, 1.4)
  if (out < 6) w.push([rig.id('thorax'), 0.7 * (1 - step(-3, 6, out))])
  w.sort((a, b) => b[1] - a[1])
  w.length = Math.min(w.length, 3)
  const lead = step(-3, 4.5, fwd) * step(4, 14, out) * (1 - step(24, 34, out))
  if (lead > 0.02) {
    for (const e of w) e[1] *= 1 - lead * 0.8
    w.push([id('patagium'), lead * 0.5])
  }
  return w
}
function armSkin(b: Builder, rig: SparrowSkeleton, side: Side): void {
  const S = 18,
    C = 6,
    p = new Vector3(),
    n = new Vector3(),
    flip = side === 'R'
  for (const face of [1, -1]) {
    const start = b.count
    for (let i = 0; i <= S; i++)
      for (let j = 0; j <= C; j++) {
        const o = armOutline(i / S),
          c = j / C,
          fwd = lerp(o.lead, o.trail, c),
          bulge = Math.sqrt(Math.max(0, 4 * c * (1 - c))) * (1.25 - 0.5 * c),
          up = face * o.thick * 0.5 * bulge
        wingPoint(rig, o.out, fwd, up, side, p)
        n.copy(DORSAL).multiplyScalar(face)
        const tone = face > 0 ? TONE.marginal : TONE.marginalUnder,
          dark = face > 0 ? 0.6 : 0.8
        b.position.push(p.x * MM, p.y * MM, p.z * MM)
        b.normal.push(flip ? -n.x : n.x, n.y, n.z)
        b.color.push(tone[0] * dark, tone[1] * dark, tone[2] * dark)
        pushWeights(b, armWeights(rig, side, o.out, fwd))
        b.extra.aRegion.push(REGION.back, REGION.back, 0, 0)
        b.extra.aAux.push(o.out * 1.2, fwd, 0, signOf(side))
      }
    for (let i = 0; i < S; i++)
      for (let j = 0; j < C; j++) {
        const a = start + i * (C + 1) + j,
          w = C + 1
        if (face > 0 !== flip) b.index.push(a, a + w, a + 1, a + 1, a + w, a + w + 1)
        else b.index.push(a, a + 1, a + w, a + 1, a + w + 1, a + w)
      }
  }
}

/**
 * Candidate points for scattering. Holds positions on the surface in random order, with the feather spacing at each one.
 * Quality only sets how many candidates are used and the spacing multiplier, so all four quality levels share the same candidates.
 */
class Darts {
  /** For each point: t, angle, x, y, z, spacing */
  private data = new Float64Array(0)
  /** Random generator state after drawing each point */
  private states = new Int32Array(0)
  private count = 0
  private readonly area: number[] = []
  private readonly rng: Rng
  constructor(
    private readonly s: Surface,
    private readonly gap: (t: number, th: number, p: Vector3) => number,
    seed: number,
    private readonly t0: number,
    private readonly t1: number,
  ) {
    this.rng = new Rng(seed)
    this.area = areas(s, t0, t1)
  }
  /** Prepares the first n points */
  take(n: number): { data: Float64Array; state: number } {
    if (n > this.count) {
      const data = new Float64Array(n * 6),
        states = new Int32Array(n),
        { rng, s, area, t0, t1 } = this,
        p = new Vector3()
      data.set(this.data)
      states.set(this.states)
      for (let i = this.count; i < n; i++) {
        const [t, th] = pickOn(area, rng, t0, t1)
        s.point(t, th, p)
        data.set([t, th, p.x, p.y, p.z, this.gap(t, th, p)], i * 6)
        states[i] = rng.state
      }
      this.data = data
      this.states = states
      this.count = n
    }
    return { data: this.data, state: this.states[n - 1] }
  }
}
/** A point on the surface, picked in proportion to area */
function pickOn(area: readonly number[], rng: Rng, t0: number, t1: number): [number, number] {
  const r = rng.next() * area[BINS - 1]
  let k = 0
  while (area[k] < r) k++
  return [lerp(t0, t1, (k + rng.next()) / BINS), rng.next() * Math.PI * 2]
}
const BINS = 64
/** Running total of surface area over the bins of t, for scattering in proportion to area */
function areas(s: Surface, t0: number, t1: number): number[] {
  const area: number[] = []
  for (let i = 0; i < BINS; i++) {
    const t = lerp(t0, t1, (i + 0.5) / BINS),
      q = new Vector3(),
      q2 = new Vector3()
    let sum = 0
    for (let k = 0; k < 16; k++) {
      const th = (k / 16) * Math.PI * 2
      s.point(t, th, q)
      sum += q.distanceTo(s.point(t, th + 0.1, q2)) * q.distanceTo(s.point(Math.min(s.tMax, t + 0.05), th, q2))
    }
    area.push((area[i - 1] ?? 0) + sum)
  }
  return area
}

/** Takes candidates in order, keeping those that fit the spacing. grow multiplies the spacing; cell is the neighbor search grid size. */
function scatter(darts: Darts, tries: number, grow: number, cell: number) {
  const { data } = darts.take(tries),
    pts: { t: number; th: number; p: Vector3 }[] = [],
    // Placed points. Each cell is a linked list that starts from the last point placed in it (indices start at 1).
    grid = new Int32Array(GRID ** 3),
    next = [0],
    placed = [0, 0, 0, 0],
    fits = (x: number, y: number, z: number, g: number, cx: number, cy: number, cz: number): boolean => {
      const reach = Math.ceil(g / cell)
      for (let i = cx - reach; i <= cx + reach; i++)
        for (let j = cy - reach; j <= cy + reach; j++)
          for (let k = cz - reach; k <= cz + reach; k++)
            for (let n = grid[(i * GRID + j) * GRID + k]; n; n = next[n]) {
              const dx = placed[n * 4] - x,
                dy = placed[n * 4 + 1] - y,
                dz = placed[n * 4 + 2] - z
              if (Math.sqrt(dx * dx + dy * dy + dz * dz) < Math.min(g, placed[n * 4 + 3])) return false
            }
      return true
    }
  for (let i = 0; i < tries; i++) {
    const at = i * 6,
      g = data[at + 5] * grow
    if (g <= 0) continue
    const x = data[at + 2],
      y = data[at + 3],
      z = data[at + 4],
      cx = Math.floor(x / cell) + GRID / 2,
      cy = Math.floor(y / cell) + GRID / 2,
      cz = Math.floor(z / cell) + GRID / 2
    if (!fits(x, y, z, g, cx, cy, cz)) continue
    const id = (cx * GRID + cy) * GRID + cz
    pts.push({ t: data[at], th: data[at + 1], p: new Vector3(x, y, z) })
    placed.push(x, y, z, g)
    next.push(grid[id])
    grid[id] = pts.length
  }
  return pts
}
/** Number of grid cells per side. Covers the body length (about 120 mm) with room to spare, even at the finest cell size. */
const GRID = 128

interface Card {
  /** Points and normals along the shaft (mm) */
  line: Vector3[]
  normals: Vector3[]
  side: Vector3
  flow: Vector3
  look: Look
  /** Weights at each point along the shaft. When the body surface bends, the feather follows it. */
  weights: Weights[]
  cell: CellName
  width: number
  aux: [number, number, number, number]
}
/** Adds one body feather as a card curved along the surface. Its root position and direction are stored in undeformed coordinates. */
function pushCard(b: Builder, c: Card, across: number): void {
  const n = c.line.length - 1,
    start = b.count,
    [u0, v0, du, dv] = cellRect(c.cell),
    s = new Vector3()
  for (let i = 0; i <= n; i++) {
    const p = c.line[i],
      v = i / n
    s.crossVectors(i < n ? _e.subVectors(c.line[i + 1], p) : _e.subVectors(p, c.line[i - 1]), c.normals[i]).normalize()
    for (let j = 0; j <= across; j++) {
      const u = j / across,
        x = (u - 0.5) * 2
      b.position.push(
        (p.x + (s.x * c.width * x) / 2 - c.normals[i].x * c.width * 0.1 * x * x) * MM,
        (p.y + (s.y * c.width * x) / 2 - c.normals[i].y * c.width * 0.1 * x * x) * MM,
        (p.z + (s.z * c.width * x) / 2 - c.normals[i].z * c.width * 0.1 * x * x) * MM,
      )
      const k = 0.14
      _e.copy(c.normals[i])
        .addScaledVector(s, x * k)
        .normalize()
      b.normal.push(_e.x, _e.y, _e.z)
      b.uv.push(u0 + du * u, v0 + dv * v)
      b.extra.aLocal.push(x, v)
      pushWeights(b, c.weights[Math.min(i, c.weights.length - 1)])
    }
  }
  const w = across + 1
  for (let i = 0; i < n; i++)
    for (let j = 0; j < across; j++) {
      const a = start + i * w + j
      b.index.push(a, a + 1, a + w, a + 1, a + w + 1, a + w)
    }
}
const _e = new Vector3()

/** Values shared by every vertex of a feather. Stored as 5 texels per feather, which the vertex shader looks up by feather index. */
export const CARD = { texels: 5, perRow: 400 } as const
function cardTexture(cards: readonly Card[], rng: Rng): DataTexture {
  const rows = Math.ceil(cards.length / CARD.perRow),
    data = new Float32Array(CARD.perRow * CARD.texels * rows * 4)
  cards.forEach((c, i) => {
    const [root, n, { color, region }] = [c.line[0], c.normals[0], c.look]
    data.set(
      [
        root.x * MM, root.y * MM, root.z * MM, region[0],
        n.x, n.y, n.z, region[1],
        c.flow.x, c.flow.y, c.flow.z, region[2],
        color.x, color.y, color.z, rng.next(),
        ...c.aux,
      ],
      i * CARD.texels * 4,
    ) // prettier-ignore
  })
  const t = new DataTexture(data, CARD.perRow * CARD.texels, rows, RGBAFormat, FloatType)
  t.needsUpdate = true
  return t
}

const SEED = 20111
let shared: { key: string; darts: Darts } | null = null
/** Candidate points for the body and head. Reused when another quality level is built right after, then released. */
function bodyDarts(plumage: Plumage, eyeGap: (x: number, y: number, z: number) => number): Darts {
  const key = JSON.stringify(plumage)
  if (shared?.key !== key) {
    const gap = (t: number, th: number, p: Vector3) =>
      eyeGap(p.x, p.y + COM[1], p.z + COM[0]) < 2.75 ? 0 : lookAt(t, th, p, plumage, 0, 1).gap
    shared = { key, darts: new Darts(body, gap, SEED, 0.05, T_MAX - 0.9) }
    queueMicrotask(() => (shared = null))
  }
  return shared.darts
}

/** Body feathers. Combines the body and head, the lower legs, and the small coverts on both sides of the wings into one geometry. */
export function buildBodyFeathers(rig: SparrowSkeleton, plumage: Plumage, q: QualitySpec): { body: BufferGeometry; cards: DataTexture } {
  const b = new Builder()
  b.extra.aLocal = []
  const rng = new Rng(SEED),
    // With fewer feathers, make each one larger so the layer below does not show through
    grow = 1 / Math.sqrt(q.body),
    cards: Card[] = [],
    [segs, across] = q.bodySeg,
    n = new Vector3(),
    f = new Vector3(),
    g = new Vector3()

  const eyeGap = (x: number, y: number, z: number) => (Math.abs(x) > 4 ? Math.hypot(z - EYE.z, y - EYE.y) : 99)
  const wob = (p: Vector3) => Math.sin(p.x * 2.1 + p.y * 3.7) * 0.5 + Math.sin(p.z * 2.9 - p.y * 1.3) * 0.5
  const tries = Math.round(90000 * Math.max(0.35, q.body)),
    darts = bodyDarts(plumage, eyeGap),
    // Match the search grid to the feather spacing
    points = scatter(darts, tries, grow, 1.3 * grow)
  rng.state = darts.take(tries).state
  for (const o of points) {
    const tone = 0.93 + 0.14 * rng.next(),
      wobble = clamp(wob(o.p) * 0.7 + (rng.next() - 0.5) * 0.9, -1, 1),
      look = lookAt(o.t, o.th, o.p, plumage, wobble, tone)
    // The root is hidden by the feathers in front. Choose the pattern from a point nearer the tip, where the feather is visible.
    body.point(Math.min(T_MAX, o.t + 0.05), o.th, g)
    const seen = clamp(o.t + (look.length * 0.55) / Math.max(g.distanceTo(o.p) / 0.05, 0.6), 0, T_MAX),
      shown = lookAt(seen, o.th, body.point(seen, o.th, g), plumage, wobble, tone)
    look.color.copy(shown.color)
    look.cells = shown.cells
    const len = look.length * lerp(1, grow, 0.75) * rng.range(0.9, 1.1),
      width = look.width * grow * rng.range(0.94, 1.08),
      line: Vector3[] = [],
      normals: Vector3[] = [],
      weights: Weights[] = [],
      skew = rng.range(-0.13, 0.13),
      lift = look.lift * rng.range(0.9, 1.14)
    let t = o.t,
      th = o.th
    const cur = new Vector3(),
      flow = new Vector3()
    let over: Vector3 | null = null
    for (let i = 0; i <= segs; i++) {
      const ds = len / segs
      if (i) {
        if (over) cur.addScaledVector(over, ds)
        else {
          surfaceFrame(body, t, th, n, f)
          body.point(Math.min(T_MAX, t + 0.05), th, g)
          body.point(t, th, cur)
          const rate = Math.max(g.distanceTo(cur) / 0.05, 0.4)
          t += (ds * Math.cos(skew)) / rate
          body.point(t < T_MAX ? t : T_MAX, th + 0.05, g)
          body.point(t < T_MAX ? t : T_MAX, th, cur)
          th += (ds * Math.sin(skew)) / Math.max(g.distanceTo(cur) / 0.05, 1)
          if (t >= T_MAX - 0.6) over = f.clone()
        }
      }
      if (!over || !i) body.point(Math.min(t, T_MAX), th, cur)
      surfaceFrame(body, Math.min(t, T_MAX), th, n, f)
      // Bend the flow outward so feathers do not cover the eye
      const d = eyeGap(cur.x, cur.y + COM[1], cur.z + COM[0])
      if (d < 3) {
        const k = 3 / Math.max(d, 0.3)
        cur.z = EYE.z - COM[0] + (cur.z + COM[0] - EYE.z) * k
        cur.y = EYE.y - COM[1] + (cur.y + COM[1] - EYE.y) * k
      }
      if (i === 0) flow.copy(f)
      weights.push(bodyWeights(rig, Math.min(t, T_MAX), th, cur))
      const u = i / segs
      line.push(cur.clone().addScaledVector(n, 0.12 + lift * Math.pow(u, 1.25)))
      normals.push(n.clone())
    }
    cards.push({
      line,
      normals,
      side: new Vector3(),
      flow,
      look,
      weights,
      cell: look.cells[Math.floor(rng.next() * look.cells.length)],
      width,
      aux: [look.tuck, look.press, step(0.4, 2.4, look.lift + 0.6), 0],
    })
  }

  // Short bristles at the base of the bill. Keep the nostrils clear.
  if (q.body > 0.3)
    for (const s of SIDES)
      for (let i = 0; i < 90; i++) {
        const k = signOf(s),
          // Short along the upper edge, longer toward the corner of the mouth
          th0 = lerp(0.05, 2.7, rng.next()),
          th = k > 0 ? th0 : 2 * Math.PI - th0,
          p = body.point(0.3, th, new Vector3())
        surfaceFrame(body, 0.3, th, n, f)
        const dir = f
            .clone()
            .multiplyScalar(-1)
            .addScaledVector(n, rng.range(-0.25, 0.25))
            .add(_e.set(0, -0.2, 0))
            .normalize(),
          nostril = Math.abs(th0 - 1.0) < 0.28,
          len = rng.range(1.0, 2.0) * (nostril ? 0.45 : 1) * (th0 > 1.4 ? 1.25 : 0.9)
        cards.push({
          line: Array.from({ length: segs + 1 }, (_, j) =>
            p
              .clone()
              .addScaledVector(dir, (len * j) / segs)
              .addScaledVector(n, -0.2),
          ),
          normals: Array.from({ length: segs + 1 }, () => n.clone()),
          side: new Vector3(),
          flow: dir,
          look: { ...lookAt(0.6, th, p, plumage, 0, 1), region: [0, 0, 0] },
          weights: [bodyWeights(rig, 0.1, th, p)],
          cell: i % 2 ? 'BR0' : 'BR1',
          width: 0.9,
          aux: [0, 0, 0, 0],
        })
      }

  if (q.body > 0.3) billFringe(rig, plumage, segs, cards)

  // Lower leg feathers
  for (const s of SIDES) {
    const bone = rig.id(`tibia${s}`),
      k = signOf(s),
      darts = new Darts(shank, (t) => lerp(1.15, 0.68, t / 6), rng.state, 0, 5.7),
      pts = scatter(darts, 9000, grow, 0.9 * grow)
    rng.state = darts.take(9000).state
    for (const o of pts) {
      surfaceFrame(shank, o.t, o.th, n, f)
      const len = lerp(6.6, 3, o.t / 6) * rng.range(0.88, 1.12) * lerp(1, grow, 0.6),
        line: Vector3[] = [],
        normals: Vector3[] = [],
        flow = f.clone()
      toWorld(rig, bone, _e.set(0, 0, 0), flow, k)
      const nw = n.clone()
      toWorld(rig, bone, _e.set(0, 0, 0), nw, k)
      for (let i = 0; i <= segs; i++) {
        const u = i / segs,
          p = o.p
            .clone()
            .addScaledVector(f, len * u)
            .addScaledVector(n, 0.1 + 0.55 * u)
        toWorld(rig, bone, p, null, k)
        line.push(p)
        normals.push(nw.clone())
      }
      const tone = rng.range(0.9, 1.08)
      cards.push({
        line,
        normals,
        side: new Vector3(),
        flow,
        look: {
          color: new Vector3(...TONE.shank).multiplyScalar(tone),
          cells: ['TH0', 'TH1'],
          gap: 1,
          length: len,
          width: 2.4,
          lift: 0.5,
          region: [REGION.thigh, REGION.thigh, 0],
          tuck: 0,
          press: 0,
        },
        weights: [[[bone, 1]]],
        cell: o.p.x > 0 ? 'TH0' : 'TH1',
        width: lerp(2.0, 1.1, o.t / 6) * grow,
        aux: [0, 0, 0.4, 0],
      })
    }
  }
  for (const s of SIDES) wingCoverts(rig, s, rng, grow, segs, cards)

  // Shuffle the order so that cutting the list off at any point thins the feathers evenly
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1))
    ;[cards[i], cards[j]] = [cards[j], cards[i]]
  }
  for (const c of cards) pushCard(b, c, across)
  const out = b.build(ATTR, false),
    texture = cardTexture(cards, rng)
  out.userData.feathers = cards.length
  texture.userData.vertices = (segs + 1) * (across + 1)
  return { body: out, cards: texture }
}

/**
 * Short feathers between the bill and the head. They grow from the surface of the bill, roll over the front edge of the head
 * and run back in line with the feathers there, so no bare seam is left around the bill.
 */
function billFringe(rig: SparrowSkeleton, plumage: Plumage, segs: number, cards: Card[]): void {
  const rng = new Rng(SEED + 1),
    each = 110,
    jaw = rig.id('jaw'),
    from = new Vector3(),
    edge = new Vector3(),
    n = new Vector3(),
    f = new Vector3()
  for (const s of SIDES)
    for (let i = 0; i < each; i++) {
      const th0 = ((i + rng.next()) / each) * Math.PI,
        th = s === 'L' ? th0 : 2 * Math.PI - th0,
        // The roots are spread over the seam, from the bill to the edge of the head
        inset = rng.next(),
        chin = step(1.9, 2.4, th0),
        line: Vector3[] = [],
        normals: Vector3[] = [],
        weights: Weights[] = []
      body.point(0, th, edge)
      billSurface(edge.z + COM[0] + 0.15, th, from).lerp(edge, inset)
      const seam = from.distanceTo(edge),
        rate = body.point(0.05, th, _e).distanceTo(edge) / 0.05,
        len = seam + rng.range(1.2, 1.9)
      for (let k = 0; k <= segs; k++) {
        const u = k / segs,
          along = u * len,
          t = Math.max(0, along - seam) / rate,
          // 0 on the bill, 1 from the edge of the head onward
          over = seam > 0 ? lerp(inset, 1, clamp(along / seam)) : 1,
          p = t > 0 ? body.point(t, th, new Vector3()) : from.clone().lerp(edge, clamp(along / seam))
        surfaceFrame(body, t, th, n, f)
        const up = new Vector3(0, 0, 1).lerp(n, over).normalize()
        line.push(p.addScaledVector(up, 0.06 + 0.118 * len * Math.pow(u, 1.25)))
        normals.push(up)
        // On the chin, the roots stay on the lower bill
        const hold = chin * (1 - over)
        weights.push([...bodyWeights(rig, t, th, p).map(([bone, w]): [number, number] => [bone, w * (1 - hold)]), [jaw, hold]])
      }
      cards.push({
        line,
        normals,
        side: new Vector3(),
        flow: line[1].clone().sub(line[0]).normalize(),
        look: { ...lookAt(0.4, th, body.point(0.4, th, _e), plumage, 0, rng.range(0.93, 1.07)), region: [REGION.head, REGION.head, 0] },
        weights,
        cell: HAIRS[i % HAIRS.length],
        width: rng.range(0.85, 1.1),
        aux: [0, 0, 0, 0],
      })
    }
}
const HAIRS: readonly CellName[] = ['HA0', 'HA1', 'HA2', 'HA3', 'HA4', 'HA5', 'HA6', 'HA7']

/** Small coverts along the leading edge of the wing, and the underwing coverts */
function wingCoverts(rig: SparrowSkeleton, side: Side, rng: Rng, grow: number, segs: number, cards: Card[]): void {
  const flip = side === 'R',
    put = (face: 1 | -1, s: number, c: number, len: number, width: number, cell: CellName, tone: readonly number[], lift: number) => {
      const o = armOutline(s),
        fwd = lerp(o.lead, o.trail, c),
        // Flows straight back on the inner wing and outward on the hand
        a = lerp(-100, -38, step(0.35, 1, s)) * DEG + rng.range(-0.08, 0.08),
        line: Vector3[] = [],
        normals: Vector3[] = [],
        nn = DORSAL.clone().multiplyScalar(face),
        flow = LEFT.clone().multiplyScalar(Math.cos(a)).addScaledVector(FWD, Math.sin(a))
      if (flip) {
        nn.x = -nn.x
        flow.x = -flow.x
      }
      for (let i = 0; i <= segs; i++) {
        const u = i / segs,
          p = new Vector3()
        const x = o.out + Math.cos(a) * len * u,
          y = fwd + Math.sin(a) * len * u
        wingPoint(rig, x, y, face * (armHeight(x, y) + 0.2 + lift * u), side, p)
        line.push(p)
        normals.push(nn.clone())
      }
      const t = rng.range(0.92, 1.08)
      cards.push({
        line,
        normals,
        side: new Vector3(),
        flow,
        look: {
          color: new Vector3(tone[0] * t, tone[1] * t, tone[2] * t),
          cells: [cell],
          gap: 1,
          length: len,
          width,
          lift,
          region: [REGION.back, REGION.back, 0],
          tuck: 0,
          press: 0,
        },
        weights: [armWeights(rig, side, o.out, fwd)],
        cell,
        width: width * grow,
        aux: [0, 0, 0, signOf(side)],
      })
    }
  const under = TONE.underwing,
    warm = TONE.marginalUnder,
    count = (n: number) => Math.max(3, Math.round(n / grow))
  // Underside. Rows farther back are longer, and each row covers the roots of the row behind it.
  const rows: [number, number, number, number, readonly number[], number][] = [
    [0.95, 15, 6.2, 15, under, 0.3],
    [0.72, 10, 5.4, 16, under, 0.6],
    [0.48, 8, 4.6, 18, under, 0.8],
    [0.28, 6.4, 3.8, 24, under, 0.7],
    [0.13, 5.4, 3.2, 28, warm, 0.6],
    [0.02, 4.2, 2.8, 32, warm, 0.5],
  ]
  for (const [c, len, width, n, tone, lift] of rows)
    for (let i = 0; i < count(n); i++) {
      const s = (i + rng.range(0.2, 0.8)) / count(n)
      put(
        -1,
        s,
        c + rng.range(-0.04, 0.04),
        len * lerp(1, 0.75, s),
        width,
        len > 7 ? (i % 2 ? 'UW0' : 'UW1') : i % 2 ? 'BO1' : 'BO4',
        tone,
        lift,
      )
    }
  // Leading edge of the upper side
  for (let r = 0; r < 5; r++)
    for (let i = 0; i < count(28); i++) {
      const s = (i + rng.range(0.1, 0.9)) / count(28)
      put(1, s, 0.01 + r * 0.12 + rng.range(-0.03, 0.03), 4 + r * 0.6, 2.8 + r * 0.3, i % 2 ? 'HA1' : 'BO2', TONE.marginal, 0.6)
    }
}

/**
 * Feathers with their own bones. Built in feather bone coordinates (Y = shaft, Z = dorsal, X = leading edge or outer side of the body).
 * The vertex shader adds the flex, twist and bow, so the shaft length does not change.
 */
export function buildRigFeathers(feathers: readonly RigFeather[], q: QualitySpec): BufferGeometry {
  const b = new Builder()
  for (const k of ['aLocal', 'aFeather', 'aAux']) b.extra[k] = []
  const rng = new Rng(99)
  for (const f of feathers) {
    const big = f.length > 25,
      n = Math.max(2, big ? q.flightSeg[0] : Math.ceil(q.flightSeg[0] * 0.5)),
      m = Math.max(1, big ? q.flightSeg[1] : Math.ceil(q.flightSeg[1] * 0.6)),
      k = signOf(f.side),
      [u0, v0, du, dv] = cellRect(f.cell),
      start = b.count,
      L = f.length,
      // Position of the shaft across the width (0 = leading edge side)
      shaft =
        f.row === 'P'
          ? f.order >= 9
            ? 0.18
            : f.order >= 6
              ? 0.23
              : 0.31
          : f.row === 'R'
            ? [0.47, 0.37, 0.37, 0.37, 0.26, 0.26][f.order - 1]
            : f.row === 'S'
              ? 0.37
              : 0.48,
      tint = rng.range(0.9, 1.08)
    const at = (u: number, v: number): [number, number, number] => {
      const x = (shaft - u) * f.width - f.curve * v * v,
        e = u < shaft ? (shaft - u) / Math.max(shaft, 0.01) : (u - shaft) / (1 - shaft)
      return [x, v * L, -f.camber * e * e * (u < shaft ? 0.5 : 1)]
    }
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= m; j++) {
        const v = Math.pow(i / n, 0.92),
          u = j / m,
          [x, y, z] = at(u, v),
          [x1, , z1] = at(Math.min(1, u + 0.02), v),
          [x0, , z0] = at(Math.max(0, u - 0.02), v)
        b.position.push(k * x * MM, y * MM, z * MM)
        _e.set(-(z1 - z0) * Math.sign(x1 - x0), 0, Math.abs(x1 - x0)).normalize()
        b.normal.push(k * _e.x, 0, _e.z)
        b.uv.push(u0 + du * u, v0 + dv * v)
        b.color.push(tint, tint, tint)
        b.skinIndex.push(f.bone, 0, 0, 0)
        b.skinWeight.push(1, 0, 0, 0)
        b.extra.aLocal.push((u - shaft) * 2, v)
        b.extra.aFeather.push(f.id)
        b.extra.aAux.push(L * MM, ROW_INDEX[f.row], 0, k)
      }
    const w = m + 1
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        const a = start + i * w + j
        if (k > 0) b.index.push(a, a + w, a + 1, a + 1, a + w, a + w + 1)
        else b.index.push(a, a + 1, a + w, a + 1, a + w + 1, a + w)
      }
    if (q.rachis && big) shaftGeometry(b, f, shaft, n, k, tint)
  }
  return b.build(ATTR)
}
export const ROW_INDEX: Record<RigFeather['row'], number> = { P: 0, S: 1, T: 2, PC: 3, GC: 4, MC: 5, LC: 6, AL: 7, SC: 8, R: 9 }

/** Feather shaft. A thin four-sided column, thick at the root and tapering toward the tip. */
function shaftGeometry(b: Builder, f: RigFeather, shaft: number, n: number, k: number, tint: number): void {
  const start = b.count,
    [u0, v0, du, dv] = cellRect(f.cell),
    ring: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]] // prettier-ignore
  for (let i = 0; i <= n; i++) {
    const v = Math.pow(i / n, 0.92) * 0.985,
      r = lerp(f.length > 40 ? 0.42 : 0.3, 0.035, Math.pow(v, 0.75))
    for (const [cx, cz] of ring) {
      b.position.push(k * (cx * r - f.curve * v * v) * MM, v * f.length * MM, (cz * r * 0.8 + 0.02) * MM)
      b.normal.push(k * cx, 0, cz)
      // Vary slightly across the width too. A constant value breaks the calculation that orients the normals.
      b.uv.push(u0 + du * (shaft - cx * 0.012), v0 + dv * clamp(v, 0.02, 0.98))
      b.color.push(tint, tint, tint)
      b.skinIndex.push(f.bone, 0, 0, 0)
      b.skinWeight.push(1, 0, 0, 0)
      b.extra.aLocal.push(0, v)
      b.extra.aFeather.push(f.id)
      b.extra.aAux.push(f.length * MM, ROW_INDEX[f.row], 1, k)
    }
  }
  for (let i = 0; i < n; i++)
    for (let j = 0; j < 4; j++) {
      const a = start + i * 4 + j,
        c = start + i * 4 + ((j + 1) % 4)
      if (k > 0) b.index.push(a, c, a + 4, c, c + 4, a + 4)
      else b.index.push(a, a + 4, c, c, a + 4, c + 4)
    }
}

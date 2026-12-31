import { Vector3 } from 'three'
import { REGION, type Plumage } from './SparrowConfig.ts'
import type { CellName } from './SparrowFeatherAtlas.ts'
import { clamp, gauss, lerp, step } from './math.ts'
import { COM, EYE } from './SparrowShape.ts'

type Rgb = readonly [number, number, number]
type Line = readonly (readonly [number, number])[]

/** Polyline. Points are in ascending order of x */
const along = (l: Line, x: number) => {
  if (x <= l[0][0]) return l[0][1]
  for (let i = 1; i < l.length; i++) if (x <= l[i][0]) return lerp(l[i - 1][1], l[i][1], (x - l[i - 1][0]) / (l[i][0] - l[i - 1][0]))
  return l[l.length - 1][1]
}
/** Lower edge of the chestnut cap. Maps z to y (drawing coordinates) */
const CAP: Line = [[9.6, 29.5], [11.5, 27.6], [14, 25.7], [16.6, 25.1], [17.8, 27.4], [19, 30.0], [21.5, 32.7], [25, 34.5], [28.5, 36.1], [31.5, 37.3], [35, 37.2], [38, 36.7], [43, 36.4]] // prettier-ignore
/** Lower edge of the black that runs from the lores to below the eye. Maps z to y */
const LORE: Line = [[27.9, 36], [28.6, 33.2], [30, 31.4], [32, 30.7], [34, 30.4], [35.6, 29.6], [36.8, 28.2], [38.5, 26]] // prettier-ignore
/** Rear edge of the black bib. Maps y to z */
const BIB: Line = [[6.6, 40], [7.6, 37], [10, 35.7], [14, 35.0], [18, 34.6], [22, 34.5], [26, 35.4], [29.5, 37]] // prettier-ignore
/** Half width of the black bib. Maps y to |x| */
const BIB_HALF: Line = [[6, 0.5], [8, 3.0], [11, 4.9], [16, 6.2], [21, 7.0], [25, 8.2], [28, 11]] // prettier-ignore
/** Lower edge of the white collar. Maps z to y */
const COLLAR: Line = [[9, 26], [12, 22.6], [15, 19.8], [20.5, 17.2], [28, 15.4], [36, 14.6]] // prettier-ignore
/** Line where the streaks on the back begin. Maps y to z */
const BACK: Line = [[-20, 30], [8, 19], [14, 16.2], [17, 14.8], [20, 13.2], [24, 10.8], [27, 9.2], [30, 8]] // prettier-ignore

/** The feather that grows at a given point on the body surface */
export interface Look {
  /** Tint (linear). For cells with their own pattern it only varies the brightness */
  color: Vector3
  cells: readonly CellName[]
  /** Feather spacing, length, width and tip lift (mm) */
  gap: number
  length: number
  width: number
  lift: number
  /** The two body regions that raise this feather, and the ratio between them */
  region: [number, number, number]
  /** How much the feather overlaps the edge of the closed wing, and how much it is pressed down under the wing */
  tuck: number
  press: number
}
const linear = (c: Rgb): Rgb => c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))) as unknown as Rgb
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]

const HAIR: readonly CellName[] = ['HA0', 'HA1', 'HA2', 'HA3', 'HA4', 'HA5', 'HA6', 'HA7']
const CHEEK: readonly CellName[] = ['CH0', 'CH1', 'CH2', 'CH3']
const SOFT: readonly CellName[] = ['BO0', 'BO1', 'BO2', 'BO3', 'BO4', 'BO5', 'BO6', 'BO7']
const MANTLE: readonly CellName[] = ['MA0', 'MA1', 'MA2', 'MA3']
const RUMP: readonly CellName[] = ['RU0', 'RU1']
const UNDERTAIL: readonly CellName[] = ['UT0', 'UT1']

/** Darkness of the black patches (0-1): one on the cheek, and one that runs from the lores to the bib. White remains between the two */
export function patches(x: number, y: number, z: number, wobble: number): { cap: number; cheek: number; face: number } {
  const ax = Math.abs(x)
  const cap = z > 9 ? step(-0.35, 0.35, y - along(CAP, z) + wobble * 0.5) : 0
  const dz = z - 24.3,
    dy = y - 27.9,
    u = dz * 0.637 - dy * 0.77,
    v = dz * 0.77 + dy * 0.637,
    // Uneven circle that bulges slightly at the lower rear
    r = Math.hypot(u / 5.3, v / (3.8 + 0.5 * (u > 0 ? -1 : 1) * Math.min(1, Math.abs(u) / 4)))
  const cheek = ax > 5 ? 1 - step(0.86, 1.12, r + wobble * 0.09) : 0
  const lore = z > 27.9 && ax > 1 ? step(-0.4, 0.4, y - along(LORE, z) + wobble * 0.5) * (1 - cap) : 0
  const ring = 1 - step(3.3, 4.1, Math.hypot(z - EYE.z, (y - EYE.y) * 1.02))
  const bib =
    y < 30 && y > 5.5 ? step(-0.7, 0.7, z - along(BIB, y) + wobble * 0.9) * step(-0.8, 0.8, along(BIB_HALF, y) - ax + wobble * 0.7) : 0
  return { cap: cap * (1 - ring), cheek, face: Math.max(lore, ax > 3 ? ring : 0, bib) }
}

const REGION_T = (t: number, phi: number): [number, number, number] => {
  const w = new Array<number>(8).fill(0)
  const head = 1 - step(4.4, 6.2, t),
    neck = step(4.4, 6.2, t) * (1 - step(7, 8.8, t)),
    tail = step(12.8, 14.4, t),
    trunk = Math.max(0, 1 - head - neck - tail),
    top = 1 - step(0.9, 1.5, phi),
    under = step(2.05, 2.55, phi),
    side = Math.max(0, 1 - top - under),
    front = 1 - step(9.4, 11.4, t)
  w[REGION.head] = head
  w[REGION.neck] = neck
  w[REGION.back] = trunk * top
  w[REGION.breast] = trunk * (1 - top) * front
  w[REGION.flank] = trunk * side * (1 - front)
  w[REGION.belly] = trunk * under * (1 - front)
  w[REGION.rump] = tail
  let a = 0,
    b = 1
  for (let i = 0; i < 8; i++) if (w[i] > w[a]) a = i
  if (a === 1) b = 0
  for (let i = 0; i < 8; i++) if (i !== a && w[i] > w[b]) b = i
  return [a, b, w[b] / Math.max(1e-6, w[a] + w[b])]
}

/** Base colors for each plumage (linear). Called tens of thousands of times, so the last result is reused */
const palette = (() => {
  let key = '',
    last: Record<'chestnut' | 'forehead' | 'black' | 'white' | 'grey' | 'belly' | 'buff', Rgb>
  return ({ juvenile: j, pale, patch }: Plumage) => {
    const k = `${j},${pale},${patch}`
    if (k !== key) {
      key = k
      last = {
        chestnut: linear(mix(mix([106, 60, 47], [142, 92, 72], pale * 0.8), [172, 134, 108], j * 0.75)),
        forehead: linear([88, 48, 38]),
        black: linear(mix([27, 23, 23], [150, 136, 124], 1 - patch)),
        white: linear(mix([244, 242, 236], [214, 204, 188], j * 0.6)),
        grey: linear(mix([206, 198, 187], [204, 190, 170], j)),
        belly: linear([228, 221, 210]),
        buff: linear(mix([190, 160, 124], [204, 182, 152], pale * 0.5 + j * 0.3)),
      }
    }
    return last
  }
})()

/** How far the streaked back pattern extends to the sides. Where the wing hides the side, the flank color takes over */
const backSide = (t: number) => lerp(1.35, 0.95, step(8, 11, t)) + 0.8 * step(12.4, 14, t)

/** Decides how a point on the surface looks. p is in mm with the center of mass at the origin, and wobble is a variation from -1 to 1 */
export function lookAt(t: number, theta: number, p: Vector3, plumage: Plumage, wobble: number, tone: number): Look {
  const x = p.x,
    y = p.y + COM[1],
    z = p.z + COM[0],
    phi = Math.abs(theta > Math.PI ? theta - 2 * Math.PI : theta),
    m = patches(x, y, z, wobble),
    out: Look = {
      color: new Vector3(),
      cells: SOFT,
      gap: 1.7,
      length: 7,
      width: 3.6,
      lift: 0.8,
      region: REGION_T(t, phi),
      tuck: 0,
      press: 0,
    }
  const { chestnut, forehead, black, white, grey, belly, buff } = palette(plumage)
  let c: Rgb
  if (t < 6.9 && m.cap + m.cheek + m.face > 0.02) {
    // Head patches. Each feather gets a single color, so the feather layout itself makes the borders ragged
    c = m.cap > 0.5 ? mix(chestnut, forehead, step(34, 41, z) * 0.35) : m.face > 0.5 || m.cheek > 0.5 ? black : white
  } else if (z < along(BACK, y) && phi < backSide(t) && t > 5.6) c = [1, 1, 1]
  else {
    // From the white collar to the gray breast. The flanks are tinged brown and the belly is pale
    const low = step(-0.5, 4.5, along(COLLAR, z) - y + wobble),
      side = step(1.15, 1.75, phi) * (1 - step(2.1, 2.75, phi)) * step(7.2, 9.4, t),
      under = step(2.3, 2.9, phi) * step(9, 11, t)
    c = mix(white, grey, low)
    c = mix(c, belly, under * 0.8)
    c = mix(c, buff, Math.max(side * 0.85, 0.25 * low * step(1.2, 1.9, phi) * (1 - step(2.5, 2.9, phi))))
  }
  if (t < 6.3) {
    // Head. Finer and shorter near the bill and the eyes
    const near = Math.min(1, Math.max(0, t - 0.1) / 2.4),
      eye = step(2.6, 6, Math.hypot(z - EYE.z, y - EYE.y)),
      s = Math.min(near, 0.35 + 0.65 * eye),
      cheek = y < along(CAP, z) - 0.3
    out.cells = cheek ? CHEEK : HAIR
    out.gap = lerp(0.5, 0.82, s)
    out.length = lerp(1.7, cheek ? 4.4 : 3.8, s)
    out.width = lerp(0.9, 1.7, s)
    if (t > 5) {
      const k = step(5, 6.3, t)
      out.gap = lerp(out.gap, 1.15, k)
      out.length = lerp(out.length, 5.6, k)
      out.width = lerp(out.width, 2.7, k)
    }
  } else if (z < along(BACK, y) && phi < backSide(t)) {
    if (t < 12.4) {
      out.cells = MANTLE
      out.gap = lerp(1.5, 2.2, step(6.5, 9, t))
      out.length = lerp(7, 11, step(6.5, 9.5, t))
      out.width = lerp(3.8, 5.0, step(6.5, 9, t))
    } else {
      out.cells = RUMP
      out.gap = 1.9
      out.length = lerp(10.5, 13, step(13, 15.5, t))
      out.width = 5.4
    }
  } else if (t > 12.9 && phi > 1.5) {
    out.cells = UNDERTAIL
    c = [1, 1, 1]
    out.gap = 1.9
    out.length = lerp(10, 20, step(12.9, 15.2, t))
    out.width = 6
  } else {
    const k = step(6.3, 9.5, t)
    out.gap = lerp(1.2, 1.72, k)
    out.length = lerp(5.8, 8.6, k)
    out.width = lerp(2.8, 3.9, k)
    if (phi > 1.2 && phi < 2.4 && t > 9.5) out.length += 2.2
    // At the base of the thigh the feathers hang long and cover the top of the lower leg
    const leg = 1 - step(4, 9, Math.hypot((Math.abs(x) - 9) * 0.8, y + 22, z + 1))
    out.length += 4.5 * leg
  }
  // The neck stretches a lot. Give it enough feathers to overlap deeply when retracted and still hide the down layer when extended
  if (t > 4 && t < 10.4) {
    const k = step(4, 5.4, t) * (1 - step(9.2, 10.4, t))
    out.gap = lerp(out.gap, 0.84, k)
    out.length *= 1 + 0.55 * k
  }
  // Flank and breast feathers that cover the lower edge and the wrist of the closed wing
  const dz = z - 18.5,
    dy = y - 6,
    a = -0.947 * dz - 0.321 * dy,
    b = -0.321 * dz + 0.947 * dy
  if (phi > 0.8 && t > 6.5) {
    const edge = gauss(b + 6.6, 1.5) * step(-6, 0, a) * (1 - step(30, 44, a)),
      wrist = gauss(a + 4.6, 2.4) * gauss(b - 3.5, 6.5)
    out.tuck = clamp(Math.max(edge * 0.32, wrist))
    // Keep the feathers in front of the wrist just long enough to cover the leading edge of the wing
    out.length *= 1 - 0.3 * wrist
    out.press = step(-4.5, -1.5, b) * step(-1, 3, a) * (1 - step(38, 48, a)) * (1 - out.tuck)
  }
  // Tip lift is proportional to length and gets gradually shallower from head to tail.
  // A sudden change would push the bases of the rear feathers above the feathers in front
  out.lift = out.length * lerp(lerp(0.118, 0.086, step(2.5, 8, t)), 0.056, step(8, 15, t))
  const k = tone * (1 - 0.2 * plumage.wear)
  out.color.set(c[0] * k, c[1] * k, c[2] * k)
  return out
}

/** Colors of feathers outside the body surface, such as the lower leg and the underwing (linear) */
export const TONE = {
  shank: linear([192, 172, 146]),
  underwing: linear([226, 214, 196]),
  marginalUnder: linear([206, 176, 138]),
  marginal: linear([118, 72, 50]),
} as const

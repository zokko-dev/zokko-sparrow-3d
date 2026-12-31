import {
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three'
import type { Plumage } from './SparrowConfig.ts'
import { lerp } from './math.ts'

type Rgb = readonly [number, number, number]
/** How one feather is drawn. Lengths are in mm, colors in sRGB 0-255 */
interface CellStyle {
  size: [number, number]
  /** Shaft position at the base and at the tip. 0 = edge of the outer vane, 1 = edge of the inner vane */
  shaft: [number, number]
  /** Where the vane starts, where it reaches full width, where the tip starts to taper (0-1), and how round the tip is */
  shape: [number, number, number, number]
  /** How much the outer vane narrows (the emargination near the tip of the primaries) */
  notch?: number
  /** Edge fraying, extent of separated barbs, and extent of down at the base */
  fray: number
  loose: number
  down: number
  barb: number
  /** How far the barbs lean. Higher values lay them along the shaft and make them look like hair */
  lean?: number
  main: Rgb
  outer?: Rgb
  edge?: Rgb
  tip?: Rgb
  center?: Rgb
  base?: Rgb
  shaftColor?: Rgb
  /** Edge width, tip width, width of the dark center, and where the dark center ends */
  widths?: [number, number, number, number]
  /** Bias of the dark center. -1 = inner vane only, 1 = outer vane only */
  bias?: number
  /** Pale patch near the base */
  patch?: number
  /** Colorless cell that is tinted per feather, as for body feathers */
  neutral?: boolean
}

const LONG = 16
/** Cells for long feathers. Each is 1/16 of the atlas wide and 1/2 high */
export const LONG_CELLS = [
  'P9', 'P678', 'P15', 'P10', 'S13', 'S46', 'S7', 'S8', 'S9', 'R1', 'R24', 'R56', 'GCO', 'GCI', 'PC', 'AL',
] as const // prettier-ignore
/** Cells for short feathers. Each is 1/16 wide and 1/8 high */
export const SHORT_CELLS = [
  'MC0', 'MC1', 'LC0', 'LC1', 'SC0', 'SC1', 'SC2', 'SC3', 'MA0', 'MA1', 'MA2', 'MA3', 'RU0', 'RU1', 'UT0', 'UT1',
  'BO0', 'BO1', 'BO2', 'BO3', 'BO4', 'BO5', 'BO6', 'BO7', 'HA0', 'HA1', 'HA2', 'HA3', 'HA4', 'HA5', 'HA6', 'HA7',
  'UW0', 'UW1', 'CH0', 'CH1', 'CH2', 'CH3', 'BR0', 'BR1', 'DN0', 'DN1', 'TH0', 'TH1',
] as const // prettier-ignore
export type CellName = (typeof LONG_CELLS)[number] | (typeof SHORT_CELLS)[number]

/** Lower left corner and size of a cell (0-1) */
export function cellRect(name: CellName): [number, number, number, number] {
  const l = (LONG_CELLS as readonly string[]).indexOf(name)
  if (l >= 0) return [l / LONG, 0, 1 / LONG, 0.5]
  const s = (SHORT_CELLS as readonly string[]).indexOf(name)
  return [(s % LONG) / LONG, 0.5 + Math.floor(s / LONG) / 8, 1 / LONG, 1 / 8]
}

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]

function styles(p: Plumage): Record<CellName, CellStyle> {
  // Fresh feathers have wide, pale edges. Wear narrows the edges and dulls the main color. Juveniles are paler overall
  const w = lerp(1.25, 0.45, p.wear),
    worn = p.wear * 0.18,
    soft = p.juvenile * 0.32 + p.pale * 0.08,
    dark = (c: Rgb) => mixRgb(mixRgb(c, [120, 100, 84], worn), [150, 126, 104], soft),
    fade = (c: Rgb) => mixRgb(c, [206, 186, 160], p.wear * 0.15 + p.juvenile * 0.25 + p.pale * 0.1),
    fray = 0.04 + p.wear * 0.09
  const quill = dark([68, 56, 48]),
    ink = dark([43, 33, 29]),
    buff = fade([184, 144, 101]),
    rust = fade([140, 92, 58]),
    white = fade([240, 233, 220]),
    shaftDark: Rgb = [58, 44, 36]
  const flight = (o: Partial<CellStyle>): CellStyle => ({
    size: [10, 60],
    shaft: [0.34, 0.4],
    shape: [0.1, 0.24, 0.8, 2.2],
    fray,
    loose: 0.06,
    down: 0.16,
    barb: 0.36,
    main: quill,
    outer: mixRgb(quill, buff, 0.12),
    edge: buff,
    widths: [0.5 * w, 0.3 * w, 0, 0],
    shaftColor: shaftDark,
    base: [150, 140, 130],
    ...o,
  })
  const tertial = (o: Partial<CellStyle>) =>
    flight({
      size: [11, 40],
      shaft: [0.46, 0.5],
      shape: [0.1, 0.32, 0.72, 2],
      main: mixRgb(ink, rust, 0.14),
      outer: mixRgb(ink, rust, 0.3),
      edge: mixRgb(buff, rust, 0.3),
      widths: [2.9 * w, 1.0 * w, 0, 0],
      ...o,
    })
  const covert = (o: Partial<CellStyle>): CellStyle => ({
    size: [8.5, 20],
    shaft: [0.45, 0.5],
    shape: [0.08, 0.4, 0.7, 2.1],
    fray: fray + 0.03,
    loose: 0.1,
    down: 0.3,
    barb: 0.32,
    main: ink,
    outer: mixRgb(ink, rust, 0.3),
    edge: mixRgb(rust, buff, 0.25),
    tip: mixRgb(white, buff, 0.22),
    widths: [2.2 * w, 1.15 * w, 0, 0],
    shaftColor: shaftDark,
    base: [120, 108, 98],
    ...o,
  })
  const back = (o: Partial<CellStyle>): CellStyle => ({
    size: [6, 12],
    shaft: [0.5, 0.5],
    shape: [0.04, 0.42, 0.62, 1.9],
    fray: 0.26,
    loose: 0.5,
    down: 0.4,
    barb: 0.3,
    lean: 1.9,
    main: fade([150, 105, 68]),
    edge: fade([184, 145, 104]),
    center: ink,
    widths: [0.7 * w, 0.4, 1.7, 0.93],
    base: [110, 98, 90],
    ...o,
  })
  const plain = (o: Partial<CellStyle>): CellStyle => ({
    size: [5, 9],
    shaft: [0.5, 0.5],
    shape: [0.02, 0.45, 0.5, 1.8],
    fray: 0.42,
    loose: 0.78,
    lean: 2.4,
    down: 0.45,
    barb: 0.27,
    main: [226, 226, 226],
    edge: [244, 244, 244],
    base: [186, 186, 186],
    widths: [0.8, 0.8, 0, 0],
    neutral: true,
    ...o,
  })
  const hair = (o: Partial<CellStyle> = {}) =>
    plain({
      size: [2.4, 4.4],
      barb: 0.42,
      lean: 5.5,
      loose: 0.95,
      fray: 0.6,
      shape: [0.0, 0.3, 0.36, 1.35],
      main: [214, 214, 214],
      base: [150, 150, 150],
      ...o,
    })
  const cells = {
    P9: flight({ size: [7.4, 59.5], shaft: [0.2, 0.18], shape: [0.1, 0.2, 0.64, 1.75], notch: 0.25, edge: fade([214, 194, 164]), widths: [0.42 * w, 0.2, 0, 0] }),
    P678: flight({ size: [8, 61], shaft: [0.24, 0.24], shape: [0.1, 0.2, 0.68, 1.75], notch: 0.42, patch: 0.85, widths: [0.5 * w, 0.22, 0, 0] }),
    P15: flight({ size: [8.6, 56], shaft: [0.3, 0.32], shape: [0.1, 0.22, 0.76, 1.95], notch: 0.1, patch: 0.4 }),
    P10: flight({ size: [2.6, 11], shaft: [0.35, 0.4], shape: [0.1, 0.4, 0.5, 1.6] }),
    S13: flight({ size: [10.4, 51], shape: [0.1, 0.26, 0.86, 2.6], edge: mixRgb(buff, rust, 0.35), widths: [1.2 * w, 0.4, 0, 0], patch: 0.25 }),
    S46: flight({ size: [10.6, 48], shape: [0.1, 0.28, 0.85, 2.6], edge: mixRgb(buff, rust, 0.45), widths: [1.5 * w, 0.45, 0, 0] }),
    S7: tertial({ size: [11, 44.5] }),
    S8: tertial({ size: [11, 38], widths: [3.1 * w, 1.1 * w, 0, 0] }),
    S9: tertial({ size: [9.6, 29.5], widths: [3.0 * w, 1.2 * w, 0, 0] }),
    R1: flight({ size: [9.6, 57.5], shaft: [0.46, 0.48], shape: [0.08, 0.3, 0.86, 2.3], main: dark([98, 78, 62]), outer: dark([104, 84, 66]), edge: fade([170, 138, 104]), widths: [0.9 * w, 0.4, 0, 0] }),
    R24: flight({ size: [9.6, 59.5], shaft: [0.36, 0.38], shape: [0.08, 0.3, 0.88, 2.5], main: dark([80, 65, 54]), outer: dark([92, 75, 61]), edge: fade([176, 148, 116]), widths: [0.6 * w, 0.3, 0, 0] }),
    R56: flight({ size: [9.2, 59.7], shaft: [0.24, 0.27], shape: [0.08, 0.3, 0.88, 2.4], main: dark([84, 70, 60]), outer: dark([120, 100, 82]), edge: fade([196, 172, 142]), widths: [0.7 * w, 0.3, 0, 0] }),
    GCO: covert({ size: [8.4, 20] }),
    GCI: covert({ size: [9.2, 19], widths: [2.6 * w, 1.0 * w, 0, 0], main: mixRgb(ink, [20, 14, 12], 0.3) }),
    PC: covert({ size: [5.2, 15.5], tip: undefined, main: dark([58, 47, 41]), outer: dark([62, 50, 43]), edge: mixRgb(rust, buff, 0.5), widths: [0.4 * w, 0.4, 0, 0], shape: [0.08, 0.35, 0.72, 1.9] }),
    AL: covert({ size: [4.6, 13], tip: undefined, main: dark([50, 40, 35]), outer: dark([54, 43, 37]), edge: buff, widths: [0.35 * w, 0.3, 0, 0], shape: [0.08, 0.3, 0.68, 1.8] }),
  } as Record<CellName, CellStyle> // prettier-ignore
  const many = (name: string, n: number, make: (i: number) => CellStyle) => {
    for (let i = 0; i < n; i++) cells[`${name}${i}` as CellName] = make(i)
  }
  many('MC', 2, (i) => ({
    ...covert({
      size: [7.4, 11],
      tip: white,
      widths: [0.9 * w, (2.9 - i * 0.4) * w, 0, 0],
      main: mixRgb(ink, [20, 14, 12], 0.5),
      outer: mixRgb(ink, [20, 14, 12], 0.4),
    }),
    shape: [0.05, 0.42, 0.74, 3],
  }))
  many('LC', 2, (i) =>
    back({
      size: [5.4, 8.5],
      main: fade([116, 66, 44]),
      edge: fade([134, 82, 56]),
      center: dark([72, 42, 32]),
      widths: [0.6, 0.5, 0.35 + i * 0.35, 0.7],
    }),
  )
  many('SC', 4, (i) =>
    back({
      size: [7.6, 14],
      main: fade([146, 97, 60]),
      edge: fade([168, 122, 82]),
      shape: [0.04, 0.4, 0.5, 1.6],
      widths: [0.8 * w, 0.4, 2.3 + (i % 2) * 0.7, 0.97],
      bias: i < 2 ? -0.85 : i === 2 ? -0.35 : 0.5,
    }),
  )
  many('MA', 4, (i) =>
    back({
      edge: fade([172, 130, 90]),
      shape: [0.04, 0.4, 0.5, 1.6],
      widths: [0.6 * w, 0.4, 1.2 + (i % 2) * 0.5, 0.95 + (i % 3) * 0.02],
      bias: i < 2 ? -0.6 : 0.4,
    }),
  )
  many('RU', 2, (i) =>
    back({
      size: [6, 11],
      main: fade([158, 126, 92]),
      edge: fade([180, 148, 112]),
      center: dark([118, 92, 68]),
      widths: [0.8, 0.8, 0.8 + i * 0.4, 0.8],
    }),
  )
  many('UT', 2, (i) =>
    back({
      size: [6.4, 15],
      main: fade([206, 192, 172]),
      edge: fade([228, 218, 202]),
      center: dark([150, 128, 104]),
      widths: [1.2, 1.2, 0.7 + i * 0.4, 0.86],
    }),
  )
  many('BO', 8, (i) =>
    plain({
      size: [5 + (i % 3) * 0.4, 9 + (i % 4) * 0.4],
      loose: 0.66 + (i % 4) * 0.06,
      shape: [0.02, 0.42 + (i % 3) * 0.05, 0.46 + (i % 2) * 0.06, 1.7 + (i % 3) * 0.2],
    }),
  )
  many('HA', 8, (i) => hair({ size: [2.2 + (i % 3) * 0.2, 4.2 + (i % 2) * 0.4] }))
  many('CH', 4, (i) => hair({ size: [2.2 + (i % 2) * 0.3, 4.8], barb: 0.46, lean: 6, loose: 1 }))
  many('BR', 2, () => hair({ size: [1.2, 3.4], barb: 0.6, lean: 7, loose: 1, fray: 0.7 }))
  many('DN', 2, () => plain({ size: [5, 9], loose: 1, down: 1, fray: 0.45, barb: 0.3 }))
  many('TH', 2, () => plain({ size: [2.6, 5.6], barb: 0.3, lean: 3.5, loose: 0.85 }))
  many('UW', 2, () => plain({ size: [6, 13], loose: 0.3, lean: 1.3, fray: 0.15, down: 0.3, shape: [0.04, 0.4, 0.6, 2] }))
  return cells
}

const FRAGMENT = /* glsl */ `
varying vec2 vP;
uniform float uLean, uMode, uSeed, uNotch, uFray, uLoose, uDown, uBarb, uBias, uPatch, uTexel;
uniform vec2 uSize, uShaft;
uniform vec4 uShape, uWidths;
uniform vec3 cMain, cOuter, cEdge, cTip, cCenter, cBase, cShaft;
uniform vec3 uHas; // tip color, center color, neutral
float h1( float n ) { return fract( sin( n * 91.345 + uSeed * 17.17 ) * 47453.5453 ); }
float noise( float x ) { float i = floor( x ), f = fract( x ); f = f * f * ( 3. - 2. * f ); return mix( h1( i ), h1( i + 1. ), f ); }
struct Cell { float alpha, x, w, outer, yo, id, fr, vane, shaft; };
float envelope( float v, float outer ) {
  float a = smoothstep( uShape.x, uShape.y, v );
  float b = clamp( ( v - uShape.z ) / ( 1. - uShape.z ), 0., 1. );
  float t = pow( max( 1. - pow( b, uShape.w ), 0. ), 1. / uShape.w );
  float n = 1. - uNotch * outer * smoothstep( 0.52, 0.66, v );
  return pow( a, 0.75 ) * t * n;
}
Cell cellAt( vec2 p ) {
  Cell c;
  float shaft = mix( uShaft.x, uShaft.y, p.y );
  // Gentle bend in the shaft
  shaft += 0.012 * sin( p.y * 5. + uSeed );
  float dx = ( p.x - shaft ) * uSize.x;
  c.outer = step( dx, 0. );
  c.x = abs( dx );
  float full = ( c.outer > .5 ? shaft : 1. - shaft ) * uSize.x * 0.95;
  float y = p.y * uSize.y;
  // Barbs slant from the shaft toward the tip, and lean further toward the tip as they go outward
  float k = ( c.outer > .5 ? 1.3 : 1. ) * uLean;
  float lean = k * c.x + 0.045 * k * c.x * c.x;
  c.yo = y - lean;
  c.id = floor( c.yo / uBarb );
  c.fr = c.yo / uBarb - c.id;
  float r = h1( c.id + 200. * c.outer );
  float clump = noise( c.id * 0.16 + 60. * c.outer );
  c.w = full * envelope( p.y, c.outer );
  float reach = c.w * ( 1. - uFray * ( 0.55 * r + 0.9 * clump * clump ) );
  float inside = 1. - smoothstep( reach - 0.05, reach + 0.03, c.x );
  // Toward the edge the barbs separate and show one by one
  float edge = clamp( c.x / max( c.w, 1e-3 ), 0., 1. );
  float open = uLoose * smoothstep( 1. - uLoose, 1., max( edge, smoothstep( 1. - uLoose * 0.6, 1.02, p.y ) ) );
  open = max( open, ( 1. - smoothstep( uDown * 0.5, uDown, p.y ) ) * 0.72 * step( 0.001, uDown ) );
  float half_ = mix( 0.62, 0.16, open );
  float strand = 1. - smoothstep( half_, half_ + 0.16, abs( c.fr - 0.5 ) );
  // Occasionally a bundle of barbs splits apart
  float g = c.yo / ( uBarb * 13. );
  float split = step( 0.80 + 0.2 * step( 1.6, uLean ), h1( floor( g ) + 500. + 77. * c.outer ) ) * ( 1. - uLoose );
  float cut = 1. - split * ( 1. - smoothstep( 0.0, 0.05 + 0.10 * edge, abs( fract( g ) - 0.5 ) ) ) * smoothstep( 0.45, 0.9, edge );
  c.vane = inside * strand * cut;
  float width = mix( uSize.x * 0.055, 0.05, pow( p.y, 0.7 ) ) * ( uHas.z > .5 ? 0.55 : 1. );
  c.shaft = 1. - smoothstep( width * 0.5 - uTexel * 0.5, width * 0.5 + uTexel * 0.6, c.x );
  c.shaft *= step( p.y, 0.985 );
  c.alpha = max( c.vane, c.shaft * ( uHas.z > .5 ? 0.7 : 1. ) );
  // The bases of coverts and scapulars are hidden under the feathers in front, so they are not drawn
  if ( uDown > 0.25 && uHas.z < .5 ) c.alpha *= smoothstep( 0.14, 0.30, p.y );
  return c;
}
float height( vec2 p ) {
  Cell c = cellAt( p );
  float b = 1. - pow( abs( c.fr - 0.5 ) * 2., 2. );
  float w = mix( uSize.x * 0.055, 0.05, pow( p.y, 0.7 ) );
  float s = sqrt( max( 0., 1. - pow( c.x / max( w * 0.55, 1e-3 ), 2. ) ) ) * w * 0.55;
  return b * uBarb * 0.15 / max( 1., uLean * 0.6 ) + s;
}
void main() {
  vec2 p = vP;
  Cell c = cellAt( p );
  if ( uMode > 0.5 ) {
    vec2 e = vec2( 0.05 ) / uSize;
    float hx = height( p + vec2( e.x, 0. ) ) - height( p - vec2( e.x, 0. ) );
    float hy = height( p + vec2( 0., e.y ) ) - height( p - vec2( 0., e.y ) );
    vec3 n = normalize( vec3( -hx / 0.1, -hy / 0.1, 1. ) );
    // Light transmission. The shaft blocks light, and the inner vane is thin
    float t = ( 1. - c.shaft ) * mix( 1., 0.72, c.outer );
    float ao = mix( 0.72, 1., 1. - pow( abs( c.fr - 0.5 ) * 2., 2. ) );
    gl_FragColor = vec4( n.xy * .5 + .5, t, ao );
    return;
  }
  float r = h1( c.id + 200. * c.outer );
  float jitter = ( r - 0.5 ) * 0.5 + ( noise( c.id * 0.21 + 9. ) - 0.5 ) * 0.7;
  float v = p.y;
  vec3 col = mix( cMain, cOuter, c.outer );
  float toEdge = c.w - c.x;
  float side = c.outer > .5 ? 1. : 0.55;
  float edge = 1. - smoothstep( uWidths.x * side * 0.55, uWidths.x * side * 1.25, toEdge + jitter * uWidths.x * 0.5 );
  col = mix( col, cEdge, edge * smoothstep( uShape.x, uShape.x + 0.15, v ) );
  if ( uPatch > 0. ) {
    float b = smoothstep( 0.27, 0.33, v ) * ( 1. - smoothstep( 0.44, 0.52, v + jitter * 0.03 ) );
    col = mix( col, cEdge, uPatch * b * c.outer );
  }
  if ( uHas.y > .5 ) {
    float lean = c.outer > .5 ? 1. + uBias : 1. - uBias;
    float cw = uWidths.z * max( lean, 0.12 ) * smoothstep( 0.0, 0.35, v ) * sqrt( max( 0., 1. - pow( clamp( v / uWidths.w, 0., 1. ), 3.5 ) ) );
    float m = 1. - smoothstep( cw - 0.18, cw + 0.22, c.x + jitter * 0.7 );
    col = mix( col, cCenter, m );
  }
  if ( uHas.x > .5 ) {
    float d = ( 1. - v ) * uSize.y - 0.22 * c.x + jitter * 0.8;
    // The dark color cuts slightly into the white tip along the shaft
    float t = 1. - smoothstep( uWidths.y * 0.8, uWidths.y * 1.15, d + 0.55 * ( 1. - smoothstep( 0.05, 0.45, c.x ) ) );
    col = mix( col, cTip, t );
  }
  float down = 1. - smoothstep( uDown * 0.55, uDown * 1.1, v );
  col = mix( col, cBase, down * ( uHas.z > .5 ? 0.6 : 0.8 ) );
  float barb = 1. - pow( abs( c.fr - 0.5 ) * 2., 2. );
  col *= uHas.z > .5 ? mix( 0.66, 1.08, barb ) * ( 0.84 + 0.30 * r ) : mix( 0.80, 1.07, barb ) * ( 0.92 + 0.16 * r );
  col = mix( col, uHas.z > .5 ? col * 0.93 : cShaft, c.shaft );
  gl_FragColor = vec4( clamp( col, 0., 1. ), c.alpha );
}
`

const v3 = (c: Rgb | undefined) => (c ? new Vector3(c[0] / 255, c[1] / 255, c[2] / 255) : new Vector3())

/** Atlas of feather color and surface detail. Redrawn when the plumage settings change. */
export class FeatherAtlas {
  /** RGB = color (left in sRGB), A = coverage */
  readonly color: WebGLRenderTarget
  /** RG = normal, B = light transmission, A = shade between barbs */
  readonly detail: WebGLRenderTarget
  readonly size: number
  /** Whether the atlas has been drawn. When birds share one, only the first bird draws it */
  baked = false

  constructor(size: number) {
    this.size = size
    const make = () => {
      const t = new WebGLRenderTarget(size, size, {
        format: RGBAFormat,
        type: UnsignedByteType,
        colorSpace: NoColorSpace,
        depthBuffer: false,
        generateMipmaps: true,
        minFilter: LinearMipmapLinearFilter,
        magFilter: LinearFilter,
      })
      t.texture.anisotropy = 8
      return t
    }
    this.color = make()
    this.detail = make()
  }

  bake(renderer: WebGLRenderer, plumage: Plumage): void {
    this.baked = true
    const all = styles(plumage),
      scene = new Scene(),
      camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1),
      uniforms = {
        uMode: { value: 0 },
        uSeed: { value: 0 },
        uTexel: { value: 0 },
        uNotch: { value: 0 },
        uFray: { value: 0 },
        uLoose: { value: 0 },
        uDown: { value: 0 },
        uBarb: { value: 0 },
        uBias: { value: 0 },
        uLean: { value: 1.15 },
        uPatch: { value: 0 },
        uSize: { value: new Vector2() },
        uShaft: { value: new Vector2() },
        uShape: { value: new Vector4() },
        uWidths: { value: new Vector4() },
        uHas: { value: new Vector3() },
        cMain: { value: new Vector3() },
        cOuter: { value: new Vector3() },
        cEdge: { value: new Vector3() },
        cTip: { value: new Vector3() },
        cCenter: { value: new Vector3() },
        cBase: { value: new Vector3() },
        cShaft: { value: new Vector3() },
      },
      material = new ShaderMaterial({
        uniforms,
        vertexShader: 'varying vec2 vP; void main() { vP = uv; gl_Position = vec4( position.xy, 0., 1. ); }',
        fragmentShader: FRAGMENT,
        depthTest: false,
        depthWrite: false,
      }),
      quad = new Mesh(new PlaneGeometry(2, 2), material)
    quad.frustumCulled = false
    scene.add(quad)
    const target = renderer.getRenderTarget(),
      auto = renderer.autoClear
    renderer.autoClear = false
    for (const [mode, rt] of [this.color, this.detail].entries()) {
      uniforms.uMode.value = mode
      // Generate the mipmaps only once, when the last cell is drawn
      rt.texture.generateMipmaps = false
      const names = [...LONG_CELLS, ...SHORT_CELLS]
      names.forEach((name, i) => {
        const c = all[name],
          [x, y, w, h] = cellRect(name),
          s = this.size
        uniforms.uSeed.value = i * 1.37 + 0.5
        uniforms.uTexel.value = c.size[0] / (w * s)
        uniforms.uNotch.value = c.notch ?? 0
        uniforms.uFray.value = c.fray
        uniforms.uLoose.value = c.loose
        uniforms.uDown.value = c.down
        uniforms.uBarb.value = c.barb
        uniforms.uBias.value = c.bias ?? 0
        uniforms.uLean.value = c.lean ?? 1.15
        uniforms.uPatch.value = c.patch ?? 0
        uniforms.uSize.value.set(...c.size)
        uniforms.uShaft.value.set(...c.shaft)
        uniforms.uShape.value.set(...c.shape)
        uniforms.uWidths.value.set(...(c.widths ?? [0, 0, 0, 0]))
        uniforms.uHas.value.set(c.tip ? 1 : 0, c.center ? 1 : 0, c.neutral ? 1 : 0)
        uniforms.cMain.value.copy(v3(c.main))
        uniforms.cOuter.value.copy(v3(c.outer ?? c.main))
        uniforms.cEdge.value.copy(v3(c.edge ?? c.main))
        uniforms.cTip.value.copy(v3(c.tip))
        uniforms.cCenter.value.copy(v3(c.center))
        uniforms.cBase.value.copy(v3(c.base ?? c.main))
        uniforms.cShaft.value.copy(v3(c.shaftColor ?? c.main))
        rt.viewport.set(x * s, y * s, w * s, h * s)
        rt.scissor.copy(rt.viewport)
        rt.scissorTest = true
        if (i === names.length - 1) rt.texture.generateMipmaps = true
        renderer.setRenderTarget(rt)
        renderer.render(scene, camera)
      })
    }
    renderer.setRenderTarget(target)
    renderer.autoClear = auto
    quad.geometry.dispose()
    material.dispose()
  }

  dispose(): void {
    this.color.dispose()
    this.detail.dispose()
  }
}

/**
 * Real-world dimensions, feather layout, colors and quality settings for the tree sparrow.
 * Lengths are written in mm and multiplied by MM to get m when passed to meshes and bones (1 unit = 1 m).
 * Axes: +Y up, +Z forward, +X left.
 */
export const MM = 0.001
export const DEG = Math.PI / 180

/**
 * Approximate dimensions of the reference bird. Total length and wingspan come from the Wild Bird Society of Japan.
 * The rest are starting values chosen for this model from measurements of tree sparrows in Japan, not measurements of any one bird.
 */
export const DIM = {
  total: 145,
  wingspan: 225,
  mass: 0.024,
  wing: 68,
  tail: 55,
  tarsus: 18,
  culmen: 12,
} as const

/** Gravitational acceleration (m/s²) and the simulation step */
export const GRAVITY = 9.81
export const STEP = 1 / 120

/** Tilt of the body axis when standing (degrees). The model is built in this pose. */
export const BODY_TILT = 35

/** Bone lengths (mm). All but the tarsus are starting values chosen from the proportions of closely related sparrows. */
export const BONE = {
  femur: 17,
  tibia: 27,
  tarsus: DIM.tarsus,
  humerus: 17.5,
  ulna: 21.3,
  hand: 11,
  digit: 7,
  /** From the base of the neck to the head joint, fully extended */
  neck: 34,
  neckJoints: 6,
} as const

/** Toe segments (mm). The last one is the claw. Listed from toe 1 to toe 4. */
export const TOES: readonly { bones: readonly number[]; yaw: number; radius: number }[] = [
  { bones: [7.2, 6.2], yaw: 176, radius: 0.86 },
  { bones: [4.6, 4.0, 4.4], yaw: -21, radius: 0.72 },
  { bones: [5.0, 4.2, 3.9, 4.9], yaw: 1, radius: 0.76 },
  { bones: [3.3, 3.0, 2.8, 2.7, 4.2], yaw: 23, radius: 0.66 },
]

/**
 * Full lengths of the flight and tail feathers (mm), including the hidden part at the base.
 * Values are from Featherbase #5211, a feather specimen of an adult from Japan.
 * P counts from the wrist to the wingtip, S from the wrist to the body, and R from the center outward. S7 to S9 are the tertials.
 */
export const FLIGHT = {
  P: [52.5, 54.5, 55.5, 57.5, 60, 61.5, 61, 60.5, 59.5, 11],
  S: [50.5, 51.5, 51, 49.5, 48.5, 47, 44.5, 38, 29.5],
  R: [57.5, 59, 59.5, 59.5, 60, 59.5],
} as const

export type Quality = 'ultra' | 'high' | 'medium' | 'low'
export interface QualitySpec {
  /** Multiplier for the number of body feathers. 1 = all of them */
  body: number
  /** Segments along and across each body feather */
  bodySeg: [number, number]
  /** Segments along and across each flight or tail feather */
  flightSeg: [number, number]
  /** Whether the shafts are modeled as solid geometry */
  rachis: boolean
  atlas: number
  /** Segments around toes, eyes and other round parts */
  radial: number
  /** Number of steps between updates of the secondary feather motion */
  dynamicsEvery: number
}
export const QUALITY: Record<Quality, QualitySpec> = {
  ultra: { body: 1, bodySeg: [6, 2], flightSeg: [16, 6], rachis: true, atlas: 4096, radial: 16, dynamicsEvery: 1 },
  high: { body: 0.72, bodySeg: [4, 2], flightSeg: [10, 4], rachis: true, atlas: 2048, radial: 12, dynamicsEvery: 1 },
  medium: { body: 0.36, bodySeg: [3, 2], flightSeg: [6, 2], rachis: false, atlas: 1024, radial: 8, dynamicsEvery: 2 },
  low: { body: 0.13, bodySeg: [2, 1], flightSeg: [3, 1], rachis: false, atlas: 512, radial: 5, dynamicsEvery: 4 },
}

export type PlumageName = 'adultSpring' | 'adultFresh' | 'adultWorn' | 'winter' | 'juvenile' | 'wet'
/** Age, season, base color and so on are independent values. A preset is a named combination of them. */
export interface Plumage {
  /** 0 = adult, 1 = just fledged */
  juvenile: number
  /** 0 = dark chestnut bird, 1 = pale bird */
  pale: number
  /** Darkness of the black cheek patch and bib */
  patch: number
  /** Wear of the feather edges. 0 = just molted, 1 = worn */
  wear: number
  /** Yellow at the base of the bill. Adults also turn yellow there at some times of year */
  billYellow: number
  /** Body size factor */
  build: number
  /** Relative tail length. Below 1 in juveniles that are still growing */
  tail: number
  /** Baseline for how fluffed the feathers are at rest */
  fluff: number
  wet: number
}
const adult: Plumage = { juvenile: 0, pale: 0.25, patch: 1, wear: 0.35, billYellow: 0, build: 1, tail: 1, fluff: 0.12, wet: 0 }
export const PLUMAGE: Record<PlumageName, Plumage> = {
  adultSpring: adult,
  adultFresh: { ...adult, wear: 0, billYellow: 0.45, pale: 0.35, fluff: 0.16 },
  adultWorn: { ...adult, wear: 1, pale: 0.15 },
  winter: { ...adult, wear: 0.15, billYellow: 0.35, fluff: 0.75 },
  juvenile: { ...adult, juvenile: 1, pale: 0.75, patch: 0.4, wear: 0.05, billYellow: 0.9, tail: 0.62, build: 0.97, fluff: 0.3 },
  wet: { ...adult, wet: 1, fluff: 0.35 },
}

/** Body regions whose feathers can be raised separately: neck, back, breast, flank, belly and so on. */
export const REGIONS = ['head', 'neck', 'back', 'breast', 'flank', 'belly', 'rump', 'thigh'] as const
export type Region = (typeof REGIONS)[number]
export const REGION: Record<Region, number> = { head: 0, neck: 1, back: 2, breast: 3, flank: 4, belly: 5, rump: 6, thigh: 7 }

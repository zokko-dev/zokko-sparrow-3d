import { Vector3 } from 'three'

/**
 * What the sparrow needs to know about its surroundings. The ground, perches, food and obstacles are supplied from outside.
 * Lengths are in m, times in seconds.
 */
export interface Perch {
  id: string
  /** Both ends of the centerline when the perch is not swaying */
  a: Vector3
  b: Vector3
  radius: number
  /** Offset of the centerline due to sway. If it can also be evaluated at future times, it can be used to predict landings */
  offset(time: number, out: Vector3): Vector3
}
export interface Seed {
  id: number
  position: Vector3
  state: 'ground' | 'bill' | 'eaten'
}
export interface Zone {
  kind: 'water' | 'dust'
  center: Vector3
  radius: number
}
export interface Obstacle {
  center: Vector3
  radius: number
}
export interface SparrowWorld {
  height(x: number, z: number): number
  normal(x: number, z: number, out: Vector3): Vector3
  perches: Perch[]
  seeds: Seed[]
  zones: Zone[]
  obstacles: Obstacle[]
}
/** A world with nothing but flat ground */
export const flatWorld = (): SparrowWorld => ({
  height: () => 0,
  normal: (_x, _z, out) => out.set(0, 1, 0),
  perches: [],
  seeds: [],
  zones: [],
  obstacles: [],
})

/** Events reported to the outside. Sounds, particles and logs are made from these */
export type SparrowEvent =
  | { type: 'chirp' | 'alarm'; time: number }
  | { type: 'takeoff' | 'touchdown' | 'hop' | 'land'; time: number; speed: number }
  | { type: 'pick' | 'husk' | 'swallow'; time: number; seed: Seed; position: Vector3 }
  | { type: 'splash' | 'dust' | 'shake'; time: number; position: Vector3; strength: number }
  | { type: 'action'; time: number; name: string }

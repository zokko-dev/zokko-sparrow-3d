/** A simple world and one bird, shared by the motion tests */
import { Vector3 } from 'three'
import { STEP } from '../src/sparrow/SparrowConfig.ts'
import { Sparrow } from '../src/sparrow/Sparrow.ts'
import { flatWorld, type Perch, type SparrowWorld } from '../src/sparrow/SparrowWorld.ts'

export const branch = (id: string, a: [number, number, number], b: [number, number, number], radius: number): Perch => ({
  id, a: new Vector3(...a), b: new Vector3(...b), radius, offset: (_t, out) => out.set(0, 0, 0),
}) // prettier-ignore
export function world(): SparrowWorld {
  const w = flatWorld()
  w.perches = [branch('a', [-0.25, 0.26, 0.6], [0.25, 0.26, 0.6], 0.006), branch('b', [0.2, 0.2, -0.7], [0.5, 0.2, -0.8], 0.012)]
  w.seeds = [0.148, 0.24, -0.2].map((z, id) => ({ id, position: new Vector3(id * 0.03, 0.0008, z), state: 'ground' as const }))
  w.zones = [{ kind: 'water', center: new Vector3(-0.4, 0, 0.2), radius: 0.1 }, { kind: 'dust', center: new Vector3(-0.4, 0, -0.2), radius: 0.1 }] // prettier-ignore
  return w
}
export const bird = (seed = 1, autonomous = false, w = world()) => new Sparrow({ world: w, quality: 'low', seed, autonomous })
export const run = (s: Sparrow, seconds: number, each?: () => void) => {
  for (let i = 0; i < Math.round(seconds / STEP); i++) {
    s.update(STEP)
    each?.()
  }
}

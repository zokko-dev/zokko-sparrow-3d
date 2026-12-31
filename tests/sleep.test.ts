import { FrontSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { STEP } from '../src/sparrow/SparrowConfig.ts'
import { SparrowModel } from '../src/sparrow/SparrowModel.ts'
import { billSurface } from '../src/sparrow/SparrowParts.ts'
import { C } from '../src/sparrow/SparrowPose.ts'
import { body } from '../src/sparrow/SparrowShape.ts'
import { bird, run } from './bird.ts'

describe('sleep', () => {
  const s = bird(5),
    { rig } = s.model,
    /** Height of the head joint above the base of the neck (mm) */
    height = () => (rig.pos[rig.id('head')].y - rig.pos[rig.id('cervical0')].y) * 1000,
    yaw = () => Math.abs(s.anim.pose[C.headYaw]),
    /** Lowest the head gets while the bill still points over the breast or the shoulder */
    lowest = (seconds: number) => {
      let low = 99
      run(s, seconds, () => {
        if (yaw() > 0.6 && yaw() < 2) low = Math.min(low, height())
      })
      return low
    },
    asleep = (side: 1 | -1) => {
      s.reset()
      const { sign } = s.rng
      s.rng.sign = () => side
      s.play('Sleep')
      s.update(STEP)
      s.rng.sign = sign
    }

  for (const side of [1, -1] as const)
    it(`turns the head ${side > 0 ? 'left' : 'right'} above the shoulder, going to sleep and waking up`, () => {
      asleep(side)
      expect(lowest(4), 'going to sleep').toBeGreaterThan(14)
      // Face over the back, and the head close to the midline of the body
      expect(s.anim.pose[C.headYaw] * side).toBeGreaterThan(2.6)
      expect(Math.abs(s.anim.pose[C.neckX])).toBeLessThan(4)
      expect(s.anim.pose[C.lidLower]).toBeGreaterThan(0.95)
      s.wakeUp()
      expect(lowest(1.2), 'waking up').toBeGreaterThan(14)
      expect(s.anim.tuck).toBe(0)
    })
  it('brings the head out the same way when another action cuts the sleep short', () => {
    for (const name of ['Hop', 'Peck', 'Alert'] as const) {
      asleep(1)
      run(s, 4)
      s.play(name)
      expect(lowest(0.45), name).toBeGreaterThan(14)
      expect(s.anim.tuck, name).toBe(0)
    }
  })
})

describe('base of the bill', () => {
  it('no gap around the bill lets the inside of the head show', () => {
    for (const quality of ['low', 'high'] as const) {
      const hull = new Mesh(new SparrowModel(quality).meshes.hull.geometry, new MeshBasicMaterial({ side: FrontSide })),
        ray = new Raycaster(),
        edge = new Vector3(),
        bill = new Vector3()
      hull.geometry.computeBoundingSphere()
      for (let i = 0; i < 48; i++) {
        const th = (i / 48) * Math.PI * 2
        body.point(0, th, edge)
        billSurface(edge.z + 6, th, bill)
        // Look straight at the middle of the seam from the front
        const at = edge.clone().lerp(bill, 0.5)
        ray.set(new Vector3(at.x, at.y, 60).multiplyScalar(0.001), new Vector3(0, 0, -1))
        const hit = ray.intersectObject(hull)[0]
        expect(hit, `${quality}, angle ${i}`).toBeDefined()
        expect(edge.z - hit.point.z * 1000, `${quality}, depth at angle ${i}`).toBeLessThan(1.5)
      }
    }
  })
})

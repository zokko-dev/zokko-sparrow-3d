import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import type { ActionName } from '../src/sparrow/SparrowActions.ts'
import { STEP } from '../src/sparrow/SparrowConfig.ts'
import { bird } from './bird.ts'

describe('floor clearance', () => {
  const s = bird(3),
    v = new Vector3(),
    o = new Vector3(),
    q = new Quaternion(),
    long = s.model.feathers.filter((f) => 'PSTR'.includes(f.row))
  // Water and dust bathing are left out because they put the feathers in the water or dust on purpose
  const names: ActionName[] = [
    'ShortFlight',
    'LandGround',
    'EscapeFlight',
    'Hop',
    'Peck',
    'StretchWingLeg',
    'ShakeBody',
    'FanTail',
    'Alert',
  ]
  for (const name of names)
    it(`${name} keeps the tips of the flight and tail feathers out of the floor`, () => {
      s.reset()
      s.play(name)
      let low = 1
      for (let i = 0; i < 380; i++) {
        s.update(STEP)
        if (s.loco.perch) continue
        s.object.updateMatrixWorld(true)
        for (const f of long) {
          const b = s.model.rig.bones[f.bone]
          low = Math.min(
            low,
            v
              .set(0, f.length / 1000, 0)
              .applyQuaternion(b.getWorldQuaternion(q))
              .add(b.getWorldPosition(o)).y,
          )
        }
      }
      expect(low * 1000, 'lowest feather tip (mm)').toBeGreaterThan(-1)
    })
})

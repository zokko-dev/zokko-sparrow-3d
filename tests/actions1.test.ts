import { describe, expect, it } from 'vitest'
import { ACTION_NAMES } from '../src/sparrow/SparrowActions.ts'
import { bird, world } from './bird.ts'
import { checkActions } from './actions.ts'

describe('actions 1/3', () => {
  it('has all 48 actions', () => {
    const list =
      'IdleGround IdlePerch LookAround TiltHead LookUp Hop HopSeries TurnHopLeft TurnHopRight HopUp HopDown Peck HandleSeed Forage WipeBill Chirp AlarmCall Alert Freeze TakeOffGround TakeOffPerch EscapeFlight ShortFlight ClimbFlight FlapFlight BoundFlight BankLeft BankRight Approach Flare LandGround LandPerch Regrip FoldWings FanTail Ruffle FluffUp SleekDown PreenChest PreenWing ScratchHead StretchWingLeg ShakeBody WaterBathe DustBathe Doze Sleep WakeUp'
    expect([...ACTION_NAMES].sort()).toEqual(list.split(' ').sort())
  })
  it('does not start bathing when there is no water or dust to bathe in', () => {
    const w = world()
    w.zones = []
    const s = bird(11, false, w)
    expect(s.play('WaterBathe')).toBe(false)
    expect(s.play('DustBathe')).toBe(false)
  })

  checkActions(0, 3)
})

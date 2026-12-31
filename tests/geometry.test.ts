import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { BONE, DIM, FLIGHT, TOES } from '../src/sparrow/SparrowConfig.ts'
import { SparrowModel } from '../src/sparrow/SparrowModel.ts'
import { SparrowPosture } from '../src/sparrow/SparrowPosture.ts'
import { C, makePose, type Channel, type Pose } from '../src/sparrow/SparrowPose.ts'
import { patches } from '../src/sparrow/SparrowPlumage.ts'
import { BILL_TIP } from '../src/sparrow/SparrowParts.ts'

const model = new SparrowModel('low'),
  posture = new SparrowPosture(model),
  { rig } = model,
  ground = { distance: (p: Vector3) => p.y }

function stand(o: Partial<Record<Channel, number>> = {}): Pose {
  const p = makePose()
  p[C.y] = 0.0394
  for (const s of ['L', 'R'] as const) {
    p[C[`footX${s}`]] = (s === 'L' ? 1 : -1) * 0.0093
    p[C[`footY${s}`]] = 0.0019
    p[C[`footZ${s}`]] = 0.0048
  }
  for (const [k, v] of Object.entries(o)) p[C[k as Channel]] = v
  return p
}
const spread = (o: Partial<Record<Channel, number>> = {}) => stand({ foldL: 0, foldR: 0, elbowL: 1, elbowR: 1, wristL: 1, wristR: 1, ...o })
const solve = (p: Pose) => {
  posture.solve(p, { L: ground, R: ground }, 0)
  model.group.updateMatrixWorld(true)
}
const at = (name: string) => rig.bones[rig.id(name)].getWorldPosition(new Vector3()).multiplyScalar(1000)
/** Feather tip position (mm), measured along a straight shaft without the curvature */
const tip = (name: string) => {
  const f = model.feathers.find((x) => x.name === name)!,
    b = rig.bones[f.bone]
  return new Vector3(0, f.length, 0).applyQuaternion(b.getWorldQuaternion(new Quaternion())).add(at(name))
}
const dist = (a: string, b: string) => at(a).distanceTo(at(b))

/** Poses used to check that the bones keep their lengths */
const POSES: Record<string, Pose> = {
  standing: stand(),
  fluffed: stand({ y: 0.034, neckY: 11, neckZ: 4.5, fluffBreast: 1, fluffBelly: 1 }),
  alert: stand({ y: 0.045, pitch: 0.3, neckY: 28, neckZ: 5 }),
  pecking: stand({ pitch: -0.5, y: 0.031, headPitch: -0.9, reach: 1, billY: 0.001, billZ: 0.041 }),
  'wings fully spread': spread(),
  upstroke: stand({ flap: 1, phase: 0.75, stroke: 2.5, power: 1, flex: 1 }),
  downstroke: stand({ flap: 1, phase: 0.25, stroke: 2.5, power: 1, flex: 1 }),
  'face tucked into the back': stand({ headYaw: 2.5, headPitch: -0.3 }),
}

describe('real-world dimensions', () => {
  it('wingspan and natural wing length match the reference values', () => {
    solve(spread())
    const span = Math.max(...FLIGHT.P.map((_, i) => tip(`P${i + 1}L`).x)) * 2
    expect(Math.abs(span - DIM.wingspan)).toBeLessThan(6)
    solve(stand())
    const wrist = at('handL'),
      wing = Math.max(...FLIGHT.P.map((_, i) => tip(`P${i + 1}L`).distanceTo(wrist)))
    expect(Math.abs(wing - DIM.wing)).toBeLessThan(2)
  })
  it('the tarsus is 18 mm long', () => {
    solve(stand())
    const foot = new Vector3(9.3, 1.9, 4.8)
    expect(at('tarsusL').distanceTo(foot)).toBeCloseTo(DIM.tarsus, 1)
  })
  it('P10 is less than 20% of P6, the longest, and only S7 to S9 are tertials', () => {
    expect(FLIGHT.P[9] / FLIGHT.P[5]).toBeLessThan(0.2)
    expect(Math.max(...FLIGHT.P)).toBe(FLIGHT.P[5])
    const names = model.feathers.map((f) => f.name)
    expect(new Set(names).size).toBe(names.length)
    expect(model.feathers.filter((f) => f.side === 'L' && f.row === 'P')).toHaveLength(10)
    expect(model.feathers.filter((f) => f.side === 'L' && f.row === 'S')).toHaveLength(6)
    expect(model.feathers.filter((f) => f.side === 'L' && f.row === 'T')).toHaveLength(3)
    expect(model.feathers.filter((f) => f.row === 'R')).toHaveLength(12)
  })
  it('total length is close to 145 mm in a measuring pose with a straight body axis and an unstretched neck', () => {
    // Level the body axis, align the head and tail with it, and measure from bill tip to tail tip
    solve(stand({ pitch: (-35 * Math.PI) / 180, headPitch: 0, neckY: 8, neckZ: 6.5, tailPitch: -0.04 }))
    const r = Math.max(...[1, 2, 3, 4, 5, 6].map((k) => posture.head.billTip.z * 1000 - tip(`R${k}L`).z))
    expect(Math.abs(r - DIM.total), `${r.toFixed(1)} mm`).toBeLessThan(5)
  })
})

describe('bone lengths', () => {
  for (const [name, pose] of Object.entries(POSES))
    it(`${name}: the neck, wings, legs and toes do not stretch or shrink`, () => {
      solve(pose)
      for (let i = 1; i < BONE.neckJoints; i++) expect(dist(`cervical${i - 1}`, `cervical${i}`)).toBeCloseTo(BONE.neck / BONE.neckJoints, 1)
      for (const s of ['L', 'R']) {
        expect(dist(`humerus${s}`, `ulna${s}`)).toBeCloseTo(BONE.humerus, 2)
        expect(dist(`ulna${s}`, `hand${s}`)).toBeCloseTo(BONE.ulna, 2)
        expect(dist(`femur${s}`, `tibia${s}`)).toBeCloseTo(BONE.femur, 2)
        expect(dist(`tibia${s}`, `tarsus${s}`)).toBeCloseTo(BONE.tibia, 1)
        TOES.forEach((t, i) =>
          t.bones
            .slice(0, -1)
            .forEach((len, j) => expect(dist(`toe${i + 1}${'abcde'[j]}${s}`, `toe${i + 1}${'abcde'[j + 1]}${s}`)).toBeCloseTo(len, 2)),
        )
      }
      // The pelvis and the synsacrum do not move relative to each other
      expect(dist('synsacrum', 'pelvis')).toBeCloseTo(3.35, 1)
    })
  it('left and right mirror each other', () => {
    solve(spread({ elevationL: 0.4, elevationR: 0.4 }))
    for (const n of ['hand', 'P7', 'S3', 'S8', 'GC4', 'R5', 'femur']) {
      const a = at(`${n}L`),
        b = at(`${n}R`)
      expect(a.x).toBeCloseTo(-b.x, 3)
      expect(a.y).toBeCloseTo(b.y, 3)
      expect(a.z).toBeCloseTo(b.z, 3)
    }
  })
})

describe('wing shape', () => {
  it('when folded, the elbow is at the back, the wrist is at the front, and the flight feathers point backward', () => {
    solve(stand())
    expect(at('ulnaL').z).toBeLessThan(at('humerusL').z)
    expect(at('handL').z).toBeGreaterThan(at('humerusL').z)
    expect(tip('P7L').z).toBeLessThan(at('ulnaL').z - 30)
  })
  it('the flight feathers stay in order whether the wing opens or closes', () => {
    // Seen from the body, the direction must turn steadily from P9 to S9, measured as angles in the plane of the wing
    const names = [9, 8, 7, 6, 5, 4, 3, 2, 1].map((k) => `P${k}L`).concat([1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => `S${k}L`))
    for (const e of [1, 0.75, 0.5]) {
      solve(spread({ elbowL: e, elbowR: e, wristL: e, wristR: e }))
      const q = rig.quat[rig.id('thorax')].clone().invert(),
        angle = names.map((n) => {
          const d = tip(n).sub(at(n)).applyQuaternion(q)
          return Math.atan2(d.z, d.x)
        })
      for (let i = 1; i < angle.length; i++) expect(angle[i], `${names[i]} (extension ${e})`).toBeLessThan(angle[i - 1] + 0.05)
    }
  })
  it('the wingtip takes different paths on the downstroke and the upstroke', () => {
    const path = (ph: number) => {
      solve(stand({ flap: 1, phase: ph, stroke: 2.4, power: 0.9, flex: 1, y: 0.2 }))
      return tip('P8L')
    }
    // At two phases that pass through the same height, the positions must differ
    const down = path(0.27),
      up = [0.7, 0.73, 0.76, 0.79, 0.82].map(path).reduce((a, b) => (Math.abs(a.y - down.y) < Math.abs(b.y - down.y) ? a : b))
    expect(Math.hypot(down.x - up.x, down.z - up.z)).toBeGreaterThan(12)
  })
  it('the tail opens and closes without changing direction and keeps its feathers in order', () => {
    for (const t of [0, 0.5, 1]) {
      solve(stand({ tailSpread: t }))
      for (let k = 2; k <= 6; k++) expect(tip(`R${k}L`).x).toBeGreaterThan(tip(`R${k - 1}L`).x)
    }
    solve(stand({ tailSpread: 0 }))
    const a = rig.quat[rig.id('pygostyle')].clone()
    solve(stand({ tailSpread: 1 }))
    expect(rig.quat[rig.id('pygostyle')].angleTo(a)).toBeLessThan(1e-6)
  })
})

describe('feet and bill', () => {
  it('the knee bends forward and the ankle bends backward', () => {
    solve(stand())
    const hip = at('femurL'),
      knee = at('tibiaL'),
      ankle = at('tarsusL')
    expect(knee.z).toBeGreaterThan(hip.z + 5)
    expect(knee.z).toBeGreaterThan(ankle.z + 5)
    expect(ankle.z).toBeLessThan(4.8 - 5)
  })
  it('toes wrap further around a thinner perch, each joint bends by a different angle, and the claws stay out of its core', () => {
    const wrap = (radius: number) => {
      const c = new Vector3(0, 0.0019 - 0.0019 - radius, 0.0048),
        branch = { distance: (p: Vector3) => Math.hypot(p.y - c.y, p.z - c.z) - radius },
        p = stand({ gripL: 0.6, gripR: 0.6 })
      posture.solve(p, { L: branch, R: branch }, 0)
      // How far the middle front toe has bent between its base and the claw
      const q = rig.quat[rig.id('toe3aL')],
        angles = ['b', 'c'].map((j) => rig.quat[rig.id(`toe3${j}L`)].angleTo(q))
      for (const claw of posture.feet.claws.L) expect(Math.hypot(claw.y - c.y, claw.z - c.z)).toBeGreaterThan(radius * 0.55)
      return { bend: angles[1], angles, touch: posture.feet.touching.L.filter(Boolean).length }
    }
    const [a, b, c] = [0.003, 0.006, 0.012].map(wrap)
    expect(a.bend).toBeGreaterThan(b.bend)
    expect(b.bend).toBeGreaterThan(c.bend)
    expect(b.angles[0]).not.toBeCloseTo(b.angles[1], 1)
    for (const t of [a, b, c]) expect(t.touch).toBeGreaterThanOrEqual(3)
    // The first toe, at the back, grips the perch against the three front toes
    const hallux = rig.pos[rig.id('toe1bL')],
      middle = rig.pos[rig.id('toe3bL')]
    expect(hallux.z).toBeLessThan(0.0048)
    expect(middle.z).toBeGreaterThan(0.0048)
  })
  it('the bill tip meets a seed within reach, and the neck does not stretch toward one that is too far away', () => {
    solve(stand({ pitch: -0.5, y: 0.031, headPitch: -0.9, reach: 1, billY: 0.001, billZ: 0.041 }))
    expect(posture.head.billError).toBeLessThan(1e-5)
    solve(stand({ reach: 1, billY: 0.001, billZ: 0.2 }))
    expect(posture.head.billError).toBeGreaterThan(0.08)
    expect(at('cervical0').distanceTo(at('head'))).toBeLessThanOrEqual(BONE.neck)
  })
  it('fluffing up does not change how the eyes, head and bill are placed relative to each other', () => {
    const size = () => [
      dist('eyeL', 'eyeR'),
      dist('head', 'billUpper'),
      at('head').distanceTo(posture.head.billTip.clone().multiplyScalar(1000)),
    ]
    solve(stand())
    const a = size()
    solve(stand({ fluffHead: 1, fluffNeck: 1, fluffBreast: 1, fluffBelly: 1 }))
    size().forEach((v, i) => expect(v).toBeCloseTo(a[i], 5))
    expect(BILL_TIP.z).toBeGreaterThan(0)
  })
})

describe('plumage', () => {
  it('white feathers separate the black cheek patch from the black around the eye and the bib', () => {
    const cheek = patches(12, 27.9, 24.3, 0)
    expect(cheek.cheek).toBeGreaterThan(0.9)
    // Between the cheek patch and the black lores, and between the cheek patch and the bib
    for (const [y, z] of [
      [28.5, 30.2],
      [24, 31.5],
    ]) {
      const m = patches(11, y, z, 0)
      expect(m.cheek + m.face + m.cap).toBeLessThan(0.1)
    }
    expect(patches(2, 20, 38, 0).face).toBeGreaterThan(0.9)
    expect(patches(3, 42, 30, 0).cap).toBeGreaterThan(0.9)
  })
})

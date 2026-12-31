import {
  AnimationClip,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  type DataTexture,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  SRGBColorSpace,
  Vector3,
  VectorKeyframeTrack,
  type KeyframeTrack,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { ACTION_NAMES, ACTIONS, REACH, type ActionName } from './SparrowActions.ts'
import { STEP, type Plumage, type Quality } from './SparrowConfig.ts'
import { C } from './SparrowPose.ts'
import { Sparrow } from './Sparrow.ts'
import { CARD } from './SparrowFeathers.ts'
import { packGlb } from './SparrowGlb.ts'
import { SOLE } from './SparrowPerch.ts'
import type { SparrowWorld } from './SparrowWorld.ts'

/** Actions to export and their lengths (seconds). The wingbeat is one finely sampled cycle */
const CLIPS: readonly { name: string; action?: ActionName; seconds: number; fps: number }[] = [
  { name: 'IdleGround', seconds: 3, fps: 30 },
  { name: 'LookAround', action: 'LookAround', seconds: 2.4, fps: 30 },
  { name: 'Hop', action: 'Hop', seconds: 0.7, fps: 60 },
  { name: 'PeckAndHandle', action: 'Peck', seconds: 3.2, fps: 60 },
  { name: 'PreenWing', action: 'PreenWing', seconds: 2.8, fps: 30 },
  { name: 'FlyToPerch', action: 'ShortFlight', seconds: 2.4, fps: 60 },
]

/** Actions with wingbeats or quick shaking. At up to 22 beats per second they need more frames than the rest */
const QUICK: ReadonlySet<ActionName> = new Set<ActionName>([
  'TakeOffGround', 'TakeOffPerch', 'EscapeFlight', 'ShortFlight', 'ClimbFlight', 'FlapFlight', 'BoundFlight', 'BankLeft', 'BankRight',
  'Approach', 'Flare', 'LandGround', 'LandPerch', 'ShakeBody', 'WaterBathe', 'DustBathe',
]) // prettier-ignore
/** Which geometry and which clips to export: a few clips for a small file, every action, or none (for the coarser levels of detail) */
export interface ExportOptions {
  quality?: Quality
  clips?: 'few' | 'all' | 'none'
}

/** Applies the same math as the feather-raising vertex shader once, for the standing pose, because a GLB cannot carry the shader */
function bakeBody(g: BufferGeometry, cards: DataTexture, tuck: number): BufferGeometry {
  // Expand the per-feather values (root, normal, flow, color, press) back into per-vertex arrays
  const data = cards.image.data as Float32Array,
    per = cards.userData.vertices as number,
    pos = g.getAttribute('position'),
    at = (texel: number, size: number) => {
      const a = new BufferAttribute(new Float32Array(pos.count * size), size)
      for (let i = 0; i < pos.count; i++)
        for (let k = 0; k < size; k++) a.setComponent(i, k, data[(Math.floor(i / per) * CARD.texels + texel) * 4 + k])
      return a
    },
    root = at(0, 3),
    nor = at(1, 3),
    flow = at(2, 3),
    aux = at(4, 4),
    index = g.getIndex()!,
    keep: number[] = [],
    out = g.clone().setAttribute('color', at(3, 3)),
    p = out.getAttribute('position') as BufferAttribute,
    d = new Vector3(),
    n = new Vector3(),
    r = new Vector3(),
    f = new Vector3()
  for (let i = 0; i < pos.count; i++) {
    r.fromBufferAttribute(root, i)
    n.fromBufferAttribute(nor, i)
    d.fromBufferAttribute(pos, i).sub(r)
    d.addScaledVector(n, -d.dot(n) * aux.getY(i) * tuck * 0.92)
    // Rotation that raises only the feather tip (the axis is perpendicular to the feather's flow and normal)
    f.fromBufferAttribute(flow, i).cross(n).normalize()
    d.applyAxisAngle(f, tuck * aux.getX(i) * 0.3)
    d.addScaledVector(n, tuck * (aux.getX(i) * 0.0005 - aux.getY(i) * 0.0003)).add(r)
    p.setXYZ(i, d.x, d.y, d.z)
  }
  // As the wing folds, the shader pulls the small underwing and leading edge feathers into the trunk. In a GLB they stick out, so drop them
  for (let i = 0; i < index.count; i += 3)
    if (Math.abs(aux.getW(index.getX(i))) < 0.5) keep.push(index.getX(i), index.getX(i + 1), index.getX(i + 2))
  out.setIndex(keep)
  return out
}
/** Applies the standing pose's curvature to the feathers that have bones */
function bakeRig(g: BufferGeometry, state: Float32Array): BufferGeometry {
  const out = g.clone(),
    p = out.getAttribute('position') as BufferAttribute,
    id = g.getAttribute('aFeather'),
    v = g.getAttribute('aLocal')
  for (let i = 0; i < p.count; i++) {
    const u = v.getY(i)
    p.setZ(i, p.getZ(i) + 4 * state[id.getX(i) * 4] * u * (1 - u))
  }
  return out
}
/** Drops custom vertex attributes, leaving only those any software can read */
function clean(g: BufferGeometry): BufferGeometry {
  const out = new BufferGeometry()
  for (const n of ['position', 'normal', 'uv', 'color', 'skinIndex', 'skinWeight'])
    if (g.hasAttribute(n)) out.setAttribute(n, g.getAttribute(n))
  out.setIndex(g.getIndex())
  return compact(out)
}
/** Removes unused vertices */
function compact(g: BufferGeometry): BufferGeometry {
  const index = g.getIndex()!,
    count = g.getAttribute('position').count,
    map = new Int32Array(count).fill(-1)
  let n = 0
  const next: number[] = []
  for (let i = 0; i < index.count; i++) {
    const k = index.getX(i)
    if (map[k] < 0) map[k] = n++
    next.push(map[k])
  }
  if (n === count) return g
  const out = new BufferGeometry()
  for (const [name, a] of Object.entries(g.attributes)) {
    const Type = a.array.constructor as new (n: number) => Float32Array,
      data = new Type(n * a.itemSize)
    for (let i = 0; i < count; i++)
      if (map[i] >= 0) for (let j = 0; j < a.itemSize; j++) data[map[i] * a.itemSize + j] = a.array[i * a.itemSize + j]
    out.setAttribute(name, new BufferAttribute(data, a.itemSize, a.normalized))
  }
  out.setIndex(next)
  return out
}

/** Reads the GPU-rendered atlas back into an image */
function image(renderer: WebGLRenderer, target: WebGLRenderTarget, normal: boolean): CanvasTexture {
  const s = target.width,
    px = new Uint8Array(s * s * 4)
  renderer.readRenderTargetPixels(target, 0, 0, s, s, px)
  const c = document.createElement('canvas')
  c.width = c.height = s
  const g = c.getContext('2d')!,
    img = g.createImageData(s, s)
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const a = ((s - 1 - y) * s + x) * 4,
        b = (y * s + x) * 4
      if (normal) {
        const nx = px[a] / 127.5 - 1,
          ny = px[a + 1] / 127.5 - 1
        img.data.set([px[a], px[a + 1], (Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)) + 1) * 127.5, 255], b)
      } else img.data.set([px[a], px[a + 1], px[a + 2], px[a + 3]], b)
    }
  g.putImageData(img, 0, 0)
  if (normal && s > 1024) {
    // Half size is enough for normals
    const half = document.createElement('canvas')
    half.width = half.height = 1024
    half.getContext('2d')!.drawImage(c, 0, 0, 1024, 1024)
    const t = new CanvasTexture(half)
    t.colorSpace = NoColorSpace
    return t
  }
  const t = new CanvasTexture(c)
  t.colorSpace = normal ? NoColorSpace : SRGBColorSpace
  return t
}

export interface ExportResult {
  data: ArrayBuffer
  clips: string[]
  bones: number
  /** Source values for checking the export (bone world positions, m), by clip name and time */
  samples: { clip: string; time: number; bones: Record<string, [number, number, number]> }[]
}
const CHECK = ['root', 'head', 'handL', 'handR', 'P7L', 'P7R', 'R6L', 'tarsusL', 'toe3cR', 'billUpper']

/**
 * Packs the geometry, skeleton, weights, basic materials and representative actions into a GLB.
 * Feather raising and follow-through, transmitted light, toe adaptation to surfaces and autonomous behavior live in code, not in the GLB.
 */
export async function exportSparrow(
  renderer: WebGLRenderer,
  world: SparrowWorld,
  plumage: Plumage,
  { quality = 'high', clips: which = 'few' }: ExportOptions = {},
): Promise<ExportResult> {
  const s = new Sparrow({ world, quality, plumage, seed: 20 })
  s.prepare(renderer)
  const { model } = s,
    { rig, meshes, materials } = model,
    color = image(renderer, model.atlas.color, false),
    detail = image(renderer, model.atlas.detail, true),
    feather = (name: string, roughness: number) =>
      new MeshStandardMaterial({ name, map: color, normalMap: detail, vertexColors: true, roughness, side: DoubleSide, alphaTest: 0.42 }),
    root = new Group()
  root.name = 'Sparrow'
  const bones = rig.bones,
    // The eyes and nictitating membranes are separate meshes that follow bones, so reattach them for export
    held = [...model.eyes, ...model.nictitans].map((m) => [m, m.parent!] as const)
  for (const [m] of held) m.removeFromParent()
  root.add(bones[0])
  const skeleton = new Skeleton(bones, rig.skeleton.boneInverses),
    add = (name: string, g: BufferGeometry, m: MeshStandardMaterial) => {
      const mesh = new SkinnedMesh(g, m)
      mesh.name = name
      mesh.bind(skeleton, new Matrix4())
      root.add(mesh)
    }
  add('Hull', clean(meshes.hull.geometry), new MeshStandardMaterial({ name: 'Down', vertexColors: true, roughness: 1 }))
  add('BodyFeathers', clean(bakeBody(meshes.body.geometry, materials.uniforms.uCards.value!, 1)), feather('BodyFeather', 0.9))
  add('FlightFeathers', clean(bakeRig(meshes.rig.geometry, materials.state)), feather('FlightFeather', 0.68))
  add('BillAndFeet', clean(meshes.parts.geometry), new MeshStandardMaterial({ name: 'Keratin', vertexColors: true, roughness: 0.5 }))
  const iris = new MeshPhysicalMaterial({
      name: 'Eye',
      vertexColors: true,
      roughness: 1,
      specularIntensity: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.03,
    }),
    eyes = model.eyes
      .filter((_, i) => i % 2 === 1) // use the cornea geometry
      .map((e, i) => {
        const g = new BufferGeometry(),
          dir = e.geometry.getAttribute('aEye'),
          tint = new Float32Array(dir.count * 3)
        for (let k = 0; k < dir.count; k++) {
          const a = Math.acos(Math.min(1, Math.max(-1, dir.getX(k))))
          tint.set(a > 0.5 && a < 0.78 ? [0.012, 0.0055, 0.003] : [0.0015, 0.0015, 0.0015], k * 3)
        }
        for (const n of ['position', 'normal']) g.setAttribute(n, e.geometry.getAttribute(n))
        g.setAttribute('color', new BufferAttribute(tint, 3))
        g.setIndex(e.geometry.getIndex())
        const m = new Mesh(g, iris)
        m.name = i ? 'EyeR' : 'EyeL'
        bones[rig.id(i ? 'eyeR' : 'eyeL')].add(m)
        return m
      })

  const samples: ExportResult['samples'] = [],
    clips: AnimationClip[] = [],
    rest = bones.map((b) => [...b.position.toArray(), ...b.quaternion.toArray()]),
    // Every clip starts at the origin facing forward, wherever in the world the action was played
    origin = new Vector3(),
    turn = new Quaternion(),
    begin = () => {
      s.loco.middle(origin)
      origin.y -= SOLE * s.loco.scale
      turn.setFromAxisAngle(new Vector3(0, 1, 0), -s.loco.yaw)
    },
    home = () => {
      bones[0].position.sub(origin).applyQuaternion(turn)
      bones[0].quaternion.premultiply(turn)
    }
  const bake = (name: string, seconds: number, each: (t: number) => void, fps: number): void => {
    const n = Math.round(seconds * fps),
      times = new Float32Array(n + 1),
      pos = bones.map(() => new Float32Array((n + 1) * 3)),
      rot = bones.map(() => new Float32Array((n + 1) * 4))
    for (let i = 0; i <= n; i++) {
      times[i] = i / fps
      each(i)
      home()
      bones.forEach((b, k) => {
        b.position.toArray(pos[k], i * 3)
        b.quaternion.toArray(rot[k], i * 4)
      })
      if (i === Math.round(n * 0.4) || i === Math.round(n * 0.75)) {
        root.updateMatrixWorld(true)
        const at: Record<string, [number, number, number]> = {}
        for (const b of CHECK) at[b] = bones[rig.id(b)].getWorldPosition(new Vector3()).toArray()
        samples.push({ clip: name, time: times[i], bones: at })
      }
    }
    const tracks: KeyframeTrack[] = []
    bones.forEach((b, k) => {
      // Skip bones that never leave the initial pose. Keep bones that differ from it, even if they stay constant through the clip
      const moves = (a: Float32Array, size: number, from: number) =>
        a.some((v, i) => Math.abs(v - rest[k][from + (i % size)]) > (size === 3 ? 1e-7 : 1e-6))
      if (moves(pos[k], 3, 0)) tracks.push(new VectorKeyframeTrack(`${b.name}.position`, times, pos[k]))
      if (moves(rot[k], 4, 3)) tracks.push(new QuaternionKeyframeTrack(`${b.name}.quaternion`, times, rot[k]))
    })
    clips.push(new AnimationClip(name, times[n], tracks))
  }
  const seeds = world.seeds.map((seed) => ({ seed, at: seed.position.clone() })),
    start = (action?: ActionName) => {
      // Lay the seeds out as they were, without the ones that actions have added
      for (const { seed, at } of seeds) {
        seed.state = 'ground'
        seed.position.copy(at)
      }
      world.seeds.splice(0, Infinity, ...seeds.map((x) => x.seed))
      // Peck on the spot, at a seed straight ahead, instead of hopping over to the nearest one
      if (action === 'Peck') world.seeds.splice(1)
      if (action === 'Peck' && world.seeds.length) world.seeds[0].position.set(0, seeds[0].at.y, REACH * s.model.plumage.build)
      const zone = action === 'WaterBathe' ? 'water' : action === 'DustBathe' ? 'dust' : null
      s.reset({
        perch: action && ACTIONS[action].where === 'perch' ? world.perches[0] : undefined,
        position: zone ? world.zones.find((z) => z.kind === zone)?.center.clone() : undefined,
      })
      begin()
      if (action) s.play(action)
    },
    advance = (fps: number) => (i: number) => {
      for (let k = 0; i && k < 120 / fps; k++) s.update(STEP)
    }
  if (which === 'few')
    for (const c of CLIPS) {
      start(c.action)
      bake(c.name, c.seconds, advance(c.fps), c.fps)
    }
  if (which === 'all')
    for (const name of ACTION_NAMES) {
      // Play it once to see how long it takes until the bird is still again, then record it
      start(name)
      let n = 0
      while (n < 120 * 6 && (n < 12 || s.busy)) {
        s.update(STEP)
        n++
      }
      start(name)
      const fps = QUICK.has(name) ? 120 : 60
      bake(name, Math.ceil((n + 48) / 12) / 10, advance(fps), fps)
    }
  // One wingbeat cycle, sampled at fine phase steps and loopable as is
  s.reset({ position: new Vector3() })
  begin()
  Object.assign(s.overrides, {
    flap: 1,
    power: 0.75,
    stroke: 2.3,
    strokeCenter: 0.14,
    plane: 0.25,
    flex: 1,
    pitch: -0.3,
    neckY: 13.5,
    neckZ: 14.5,
    y: 0.2,
  })
  for (const k of ['L', 'R'] as const)
    Object.assign(s.overrides, { [`contact${k}`]: 0, [`curl${k}`]: 1, [`footY${k}`]: 0.18, [`footZ${k}`]: 0 })
  if (which !== 'none') bake('WingBeat', 1 / 18, (i) => {
    s.phaseOverride = i / 32
    s.update(0)
  }, 32 * 18) // prettier-ignore
  for (const k of Object.keys(s.overrides)) delete s.overrides[k as keyof typeof C]
  s.phaseOverride = null

  // Make the GLB open in the standing pose when no clip is playing. It has to be exactly the pose that the skipped bones were compared with
  start()
  bones.forEach((b, k) => {
    b.position.fromArray(rest[k])
    b.quaternion.fromArray(rest[k], 3)
  })
  const data = await packGlb(
    (await new GLTFExporter().parseAsync(root, { binary: true, animations: clips, onlyVisible: false })) as ArrayBuffer,
  )
  for (const m of eyes) m.removeFromParent()
  for (const [m, parent] of held) parent.add(m)
  model.group.add(bones[0])
  color.dispose()
  detail.dispose()
  s.dispose()
  return { data, clips: clips.map((c) => c.name), bones: bones.length, samples }
}

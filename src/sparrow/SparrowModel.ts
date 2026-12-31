import {
  Group,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  SkinnedMesh,
  type BufferGeometry,
  type DataTexture,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from 'three'
import { PLUMAGE, QUALITY, type Plumage, type Quality } from './SparrowConfig.ts'
import { FeatherAtlas } from './SparrowFeatherAtlas.ts'
import { buildBodyFeathers, buildHull, buildRigFeathers } from './SparrowFeathers.ts'
import { SparrowMaterials } from './SparrowMaterials.ts'
import { buildEye, buildNictitans, buildParts } from './SparrowParts.ts'
import { SIDES, SparrowSkeleton, signOf } from './SparrowSkeleton.ts'
import { SparrowTail } from './SparrowTail.ts'
import { SparrowWingRig, type RigFeather } from './SparrowWingRig.ts'

type Part = 'hull' | 'body' | 'rig' | 'parts'
type Shapes = Record<Part, BufferGeometry> & { eyes: BufferGeometry[]; cards: DataTexture }

/**
 * Birds with the same plumage and quality share geometry and textures. Users are counted, and the data is disposed of when none remain.
 * The bone order is the same for every bird, so the geometry can be reused as is.
 */
const pool = new Map<string, { value: unknown; users: number; free: () => void }>()
function borrow<T>(key: string, make: () => T, free: (v: T) => void): T {
  let e = pool.get(key)
  if (!e) {
    const value = make()
    e = { value, users: 0, free: () => free(value) }
    pool.set(key, e)
  }
  e.users++
  return e.value as T
}
function giveBack(key: string): void {
  const e = pool.get(key)
  if (!e || --e.users > 0) return
  e.free()
  pool.delete(key)
}
/** Key made only of the settings that affect geometry and textures. Build and wetness are left out */
const look = (p: Plumage) => [p.juvenile, p.pale, p.patch, p.wear, p.billYellow].join()

/** The body of one bird: skeleton, feathers, bill and legs. Contains no motion */
export class SparrowModel {
  readonly group = new Group()
  readonly rig = new SparrowSkeleton()
  readonly wings: SparrowWingRig
  readonly tail: SparrowTail
  /** Feathers that each have their own bone */
  readonly feathers: RigFeather[]
  readonly materials: SparrowMaterials
  readonly meshes = {} as Record<Part, SkinnedMesh>
  readonly eyes: Mesh[] = []
  readonly nictitans: Mesh[] = []
  private readonly membrane = new MeshPhysicalMaterial({
    name: 'nictitating membrane',
    color: 0x7d7772,
    roughness: 0.45,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  })
  atlas!: FeatherAtlas
  /** The chosen quality level, and the detail level actually drawn at the current distance */
  quality: Quality
  detail: Quality
  plumage: Plumage

  constructor(quality: Quality = 'high', plumage: Plumage = PLUMAGE.adultSpring) {
    this.quality = this.detail = quality
    this.plumage = { ...plumage }
    let id = 0
    const next = () => id++
    this.wings = new SparrowWingRig(this.rig, next)
    this.tail = new SparrowTail(this.rig, next)
    this.feathers = [...this.wings.feathers, ...this.tail.feathers].sort((a, b) => a.id - b.id)
    this.materials = new SparrowMaterials(this.feathers.length)
    this.rig.build()
    this.group.name = 'Sparrow'
    // The bones themselves are not drawn. Mark them invisible so the render traversal does not walk all 310 every time
    this.rig.bones[0].visible = false
    this.group.add(this.rig.bones[0])
    this.takeAtlas()
    this.createMeshes()
  }

  /** Geometry per quality level. Kept once built, so switching by distance does not rebuild it */
  private readonly shapes = new Map<Quality, Shapes>()
  private readonly keys: string[] = []
  private atlasKey = ''
  /** Switches to the atlas that matches the current plumage and quality */
  private takeAtlas(): void {
    const size = QUALITY[this.quality].atlas,
      key = `atlas|${size}|${look(this.plumage)}`,
      old = this.atlasKey
    if (key === old) return
    this.atlas = borrow(
      key,
      () => new FeatherAtlas(size),
      (a) => a.dispose(),
    )
    this.atlasKey = key
    if (old) giveBack(old)
    this.materials.setAtlas(this.atlas)
  }
  private shape(level: Quality): Shapes {
    let g = this.shapes.get(level)
    if (!g) {
      const q = QUALITY[level],
        key = `shapes|${level}|${look(this.plumage)}`
      g = borrow<Shapes>(
        key,
        () => ({
          hull: buildHull(this.rig, this.plumage, q),
          ...buildBodyFeathers(this.rig, this.plumage, q),
          rig: buildRigFeathers(this.feathers, q),
          parts: buildParts(this.rig, this.plumage, q),
          eyes: SIDES.flatMap((s) => [buildEye(signOf(s), false, q), buildEye(signOf(s), true, q)]),
        }),
        (v) => [v.hull, v.body, v.rig, v.parts, v.cards, ...v.eyes].forEach((x) => x.dispose()),
      )
      this.keys.push(key)
      this.shapes.set(level, g)
    }
    return g
  }
  /** Builds the geometry for a quality level before it is needed, so switching to it causes no delay */
  prebuild(level: Quality): void {
    this.shape(level)
  }

  private cover!: SkinnedMesh
  private createMeshes(): void {
    const m = this.materials,
      g = this.shape(this.detail),
      make = (name: Part, material: Material, depth: Material | null) => {
        const mesh = new SkinnedMesh(g[name], material)
        mesh.name = name
        mesh.bind(this.rig.skeleton, new Matrix4())
        // The bones move this mesh a long way, so off-screen culling is done for the whole bird at once
        mesh.frustumCulled = false
        mesh.castShadow = mesh.receiveShadow = true
        if (depth) mesh.customDepthMaterial = depth
        this.meshes[name] = mesh
        this.group.add(mesh)
      }
    m.setCards(g.cards)
    make('hull', m.hull, m.hullDepth)
    make('body', m.body, m.bodyDepth)
    make('rig', m.rig, m.rigDepth)
    make('parts', m.keratin, null)
    // Draw the down layer's depth alone, before anything else. Feathers on the far side and the floor behind the body then skip shading
    const cover = new SkinnedMesh(g.hull, m.cover)
    cover.name = 'cover'
    cover.bind(this.rig.skeleton, new Matrix4())
    cover.frustumCulled = false
    cover.renderOrder = -1
    this.cover = cover
    this.meshes.hull.add(cover)
    SIDES.forEach((s, i) => {
      const bone = this.rig.bones[this.rig.id(`eye${s}`)],
        ball = new Mesh(g.eyes[i * 2], m.iris),
        cornea = new Mesh(g.eyes[i * 2 + 1], m.cornea),
        nict = new Mesh(buildNictitans(signOf(s)), this.membrane)
      ball.name = `eyeball${s}`
      cornea.name = `cornea${s}`
      nict.name = `nictitans${s}`
      cornea.renderOrder = 3
      nict.renderOrder = 2
      nict.visible = false
      ball.receiveShadow = true
      this.ride(ball, bone)
      this.ride(cornea, bone)
      this.ride(nict, this.rig.bones[this.rig.id(`nictitans${s}`)])
      this.eyes.push(ball, cornea)
      this.nictitans.push(nict)
    })
  }
  /** Makes a mesh follow a bone exactly. It shares the bone's matrix, so its own transform is never computed */
  private ride(mesh: Mesh, bone: Object3D): void {
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false
    mesh.matrixWorld = bone.matrixWorld
    this.group.add(mesh)
  }
  /** Changes only the drawn detail. Bones and pose stay as they are, so the switch does not interrupt motion */
  setDetail(level: Quality): void {
    this.detail = level
    const g = this.shape(level)
    for (const n of ['hull', 'body', 'rig', 'parts'] as const) this.meshes[n].geometry = g[n]
    this.cover.geometry = g.hull
    this.eyes.forEach((e, i) => (e.geometry = g.eyes[i]))
    this.materials.setCards(g.cards)
  }
  private forget(): void {
    for (const k of this.keys) giveBack(k)
    this.keys.length = 0
    this.shapes.clear()
  }

  /** Bakes the feather atlas. Call once before the first render */
  prepare(renderer: WebGLRenderer): void {
    if (this.atlas.baked) return
    this.atlas.bake(renderer, this.plumage)
  }

  setQuality(quality: Quality): void {
    if (quality === this.quality) return
    this.quality = quality
    this.takeAtlas()
    this.setDetail(quality)
  }

  setPlumage(p: Partial<Plumage>): void {
    const before = look(this.plumage)
    Object.assign(this.plumage, p)
    // If only build or wetness changed, keep the geometry
    if (look(this.plumage) === before) return
    this.takeAtlas()
    // Feather colors are also stored in the vertices, so rebuild the geometry too
    this.forget()
    this.setDetail(this.detail)
  }

  dispose(): void {
    this.group.removeFromParent()
    this.forget()
    for (const m of this.nictitans) m.geometry.dispose()
    this.membrane.dispose()
    this.materials.dispose()
    giveBack(this.atlasKey)
    this.rig.skeleton.dispose()
  }
}

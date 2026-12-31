import { AnimationMixer, Box3, Quaternion, Vector3, type Bone, type SkinnedMesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { exportSparrow, type ExportResult } from '../sparrow/SparrowExport.ts'
import { FLIGHT } from '../sparrow/SparrowConfig.ts'
import { Stage } from './Stage.ts'
import type { SparrowViewer } from './SparrowViewer.ts'

/** Exports the sparrow in its current plumage as a GLB and saves it */
export async function exportGLB(v: SparrowViewer): Promise<Blob> {
  const r = await exportSparrow(v.renderer, new Stage(), v.sparrow.model.plumage),
    blob = new Blob([r.data], { type: 'model/gltf-binary' }),
    a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'sparrow.glb'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  return blob
}

export interface GlbReport {
  bytes: number
  meshes: number
  triangles: number
  bones: number
  clips: string[]
  textures: string[]
  /** Overall size in the standing pose (mm) */
  size: [number, number, number]
  wing: number
  /** Whether the bill points forward (+Z) and the left wing is on the +X side */
  facing: boolean
  leftIsPlusX: boolean
  /** Largest bone position error against the source, per action (mm) */
  error: Record<string, number>
}
/** Loads the exported GLB back and checks its dimensions, axes, left and right, and sample poses against the source values */
export async function verifyGLB(r: ExportResult): Promise<GlbReport> {
  const gltf = await new GLTFLoader().parseAsync(r.data, ''),
    find = (n: string) => gltf.scene.getObjectByName(n) as Bone,
    at = (n: string) => find(n).getWorldPosition(new Vector3())
  gltf.scene.updateMatrixWorld(true)
  let triangles = 0,
    meshes = 0
  const box = new Box3(),
    maps = new Set<string>(),
    p = new Vector3()
  gltf.scene.traverse((o) => {
    const m = o as SkinnedMesh
    if (!m.isMesh) return
    meshes++
    const g = m.geometry
    triangles += (g.index ? g.index.count : g.getAttribute('position').count) / 3
    const mat = m.material as {
      map?: { image: { width: number; height: number } }
      normalMap?: { image: { width: number; height: number } }
    }
    if (mat.map) maps.add(`color ${mat.map.image.width}×${mat.map.image.height}`)
    if (mat.normalMap) maps.add(`normal ${mat.normalMap.image.width}×${mat.normalMap.image.height}`)
    const c = g.getAttribute('position').count
    for (let i = 0; i < c; i += 7)
      box.expandByPoint(
        m.localToWorld(
          m.isSkinnedMesh
            ? m.applyBoneTransform(i, p.fromBufferAttribute(g.getAttribute('position'), i))
            : p.fromBufferAttribute(g.getAttribute('position'), i),
        ),
      )
  })
  const wrist = at('handL'),
    wing = Math.max(
      ...FLIGHT.P.map((len, i) => {
        const b = find(`P${i + 1}L`)
        return new Vector3(0, len / 1000, 0).applyQuaternion(b.getWorldQuaternion(new Quaternion())).add(at(b.name)).distanceTo(wrist)
      }),
    )
  const facing = at('billUpper').z > at('pygostyle').z,
    leftIsPlusX = at('handL').x > 0 && at('handR').x < 0,
    size = box.getSize(new Vector3()).multiplyScalar(1000).toArray(),
    error: Record<string, number> = {},
    mixer = new AnimationMixer(gltf.scene)
  for (const s of r.samples) {
    const clip = gltf.animations.find((a) => a.name === s.clip)!
    mixer.stopAllAction()
    mixer.clipAction(clip).play()
    mixer.setTime(s.time)
    gltf.scene.updateMatrixWorld(true)
    for (const [n, q] of Object.entries(s.bones)) error[s.clip] = Math.max(error[s.clip] ?? 0, at(n).distanceTo(new Vector3(...q)) * 1000)
  }
  return {
    bytes: r.data.byteLength,
    meshes,
    triangles,
    bones: r.bones,
    clips: gltf.animations.map((a) => a.name),
    textures: [...maps],
    size: size as [number, number, number],
    wing: wing * 1000,
    facing,
    leftIsPlusX,
    error,
  }
}

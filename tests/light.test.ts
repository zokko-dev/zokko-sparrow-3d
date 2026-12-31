import { deflateSync, inflateSync } from 'node:zlib'
import { Skeleton, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { CARD } from '../src/sparrow/SparrowFeathers.ts'
import { packGlb, repackPng } from '../src/sparrow/SparrowGlb.ts'
import { SparrowModel } from '../src/sparrow/SparrowModel.ts'
import { bird, run } from './bird.ts'

/** Checks that the shortcuts taken for speed and size do not change the results */
describe('optimizations', () => {
  it('bone matrices match what three.js computes', () => {
    const s = bird(3)
    s.play('PreenWing')
    run(s, 1)
    s.object.updateMatrixWorld(true)
    const k = s.model.rig.skeleton
    k.update()
    const fast = Float32Array.from(k.boneMatrices!)
    Skeleton.prototype.update.call(k)
    expect(fast).toEqual(Float32Array.from(k.boneMatrices!))
  })
  it('the eyes follow their bones', () => {
    const s = bird(3)
    s.play('LookAround')
    run(s, 0.7)
    s.object.updateMatrixWorld(true)
    const [eye] = s.model.eyes,
      bone = s.model.rig.bones[s.model.rig.id('eyeL')]
    expect(new Vector3().setFromMatrixPosition(eye.matrixWorld).distanceTo(bone.getWorldPosition(new Vector3()))).toBe(0)
  })
  it('the root of a body feather can be looked up from its vertex index', () => {
    for (const q of ['high', 'medium'] as const) {
      const m = new SparrowModel(q),
        pos = m.meshes.body.geometry.getAttribute('position'),
        cards = m.materials.uniforms.uCards.value!,
        data = cards.image.data as Float32Array,
        per = cards.userData.vertices as number
      expect(pos.count / per).toBe(m.meshes.body.geometry.userData.feathers)
      // The middle of the card's first row of 3 vertices is the root itself
      for (let i = 0; i < pos.count; i += per) {
        const at = (i / per) * CARD.texels * 4
        expect([pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1)]).toEqual([data[at], data[at + 1], data[at + 2]])
      }
      m.dispose()
    }
  })
})

/** Builds the simplest possible PNG, with no prediction filter */
const png = (w: number, h: number, px: Uint8Array): Uint8Array => {
  const rows = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) rows.set(px.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1)
  const chunk = (kind: string, d: Uint8Array) => {
      const b = Buffer.alloc(d.length + 12)
      b.writeUInt32BE(d.length)
      b.write(kind, 4, 'latin1')
      b.set(d, 8)
      return b
    },
    head = Buffer.alloc(13)
  head.writeUInt32BE(w)
  head.writeUInt32BE(h, 4)
  head.set([8, 6, 0, 0, 0], 8)
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', head),
      chunk('IDAT', deflateSync(rows, { level: 1 })),
      chunk('IEND', new Uint8Array(0)),
    ]),
  )
}
/** Decodes a repacked PNG back to pixels with a separate implementation */
const open = (b: Uint8Array): { channels: number; px: number[] } => {
  const d = Buffer.from(b),
    w = d.readUInt32BE(16),
    h = d.readUInt32BE(20),
    n = d[25] === 2 ? 3 : 4,
    size = d.readUInt32BE(33),
    raw = inflateSync(d.subarray(41, 41 + size)),
    px: number[] = []
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w * n; x++) {
      const at = (i: number, j: number) => (i < 0 || j < 0 ? 0 : px[j * w * n + i]),
        [a, u, c] = [at(x - n, y), at(x, y - 1), x < n ? 0 : at(x - n, y - 1)],
        p = a + u - c,
        near = [a, u, c].reduce((best, v) => (Math.abs(p - v) < Math.abs(p - best) ? v : best), a)
      px.push((raw[y * (w * n + 1) + 1 + x] + [0, a, u, (a + u) >> 1, near][raw[y * (w * n + 1)]]) & 255)
    }
  return { channels: n, px }
}
describe('GLB repacking', () => {
  const w = 40,
    h = 24,
    px = Uint8Array.from({ length: w * h * 4 }, (_, i) => {
      const x = (i >> 2) % w,
        y = Math.floor((i >> 2) / w)
      return [x * 5, y * 9 + (x % 3), (x * y) & 255, x < 20 ? 255 : (x * 7 + y) & 255][i % 4]
    })
  it('a PNG gets smaller without changing any pixels', async () => {
    const a = png(w, h, px),
      b = await repackPng(a),
      o = open(b)
    expect(b.length).toBeLessThan(a.length)
    expect(o).toEqual({ channels: 4, px: [...px] })
  })
  it('a PNG that the exporter padded with zeros still gets repacked', async () => {
    const a = png(w, h, px)
    for (const zeros of [1, 2, 3]) {
      const padded = new Uint8Array(a.length + zeros)
      padded.set(a)
      expect(open(await repackPng(padded))).toEqual({ channels: 4, px: [...px] })
    }
  })
  it('an opaque PNG drops its alpha channel and keeps the same colors', async () => {
    const solid = px.map((v, i) => (i % 4 === 3 ? 255 : v)),
      o = open(await repackPng(png(w, h, solid)))
    expect(o.channels).toBe(3)
    expect(o.px).toEqual([...solid.filter((_, i) => i % 4 !== 3)])
  })
  it('identical time data is shared, bones that do not move keep only their first and last keys, and values do not change', async () => {
    const time = [0, 0.1, 0.2, 0.3],
      still = time.flatMap(() => [1, 2, 3]),
      moves = [0, 0, 0, 1, 0, 0, 2, 1, 0, 3, 1, 5],
      points = [0, 0, 0, 1, 0, 0, 0, 1, 0],
      lists = [points, time, still, [...time], moves],
      bin = Buffer.from(Float32Array.from(lists.flat()).buffer)
    let at = 0
    const views = lists.map((l) => ({ buffer: 0, byteOffset: (at += l.length * 4) - l.length * 4, byteLength: l.length * 4 })),
      acc = (bufferView: number, count: number, type: string) => ({ bufferView, count, type, componentType: 5126 }),
      json = {
        asset: { version: '2.0' },
        buffers: [{ byteLength: at }],
        bufferViews: views,
        accessors: [acc(0, 3, 'VEC3'), acc(1, 4, 'SCALAR'), acc(2, 4, 'VEC3'), acc(3, 4, 'SCALAR'), acc(4, 4, 'VEC3')],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        animations: [{ channels: [], samplers: [{ input: 1, output: 2 }, { input: 3, output: 4 }, { input: 1, output: 4 }] }],
      } // prettier-ignore
    const text = Buffer.from(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4)),
      head = Buffer.alloc(20),
      mid = Buffer.alloc(8)
    ;[0x46546c67, 2, 28 + text.length + bin.length, text.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i * 4))
    mid.writeUInt32LE(bin.length)
    mid.writeUInt32LE(0x004e4942, 4)
    const out = Buffer.from(await packGlb(new Uint8Array(Buffer.concat([head, text, mid, bin])).buffer)),
      n = out.readUInt32LE(12),
      j = JSON.parse(out.subarray(20, 20 + n).toString()),
      read = (i: number) => {
        const a = j.accessors[i],
          from = 28 + n + j.bufferViews[a.bufferView].byteOffset + (a.byteOffset ?? 0),
          count = a.count * (a.type === 'VEC3' ? 3 : 1)
        return Array.from({ length: count }, (_, k) => out.readFloatLE(from + k * 4))
      },
      [a, b, c] = j.animations[0].samplers
    expect(out.readUInt32LE(8)).toBe(out.length)
    expect(read(j.meshes[0].primitives[0].attributes.POSITION)).toEqual(points)
    expect(read(a.input)).toEqual([0, Math.fround(0.3)])
    expect(read(a.output)).toEqual([1, 2, 3, 1, 2, 3])
    expect(b).toEqual(c)
    expect(read(b.input)).toEqual(time.map(Math.fround))
    expect(read(b.output)).toEqual(moves)
  })
})

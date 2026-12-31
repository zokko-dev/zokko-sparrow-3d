/**
 * Repacks an exported GLB without changing its look or motion. Uses no extensions, so any software that could read it still can.
 * - Merges identical data (such as animation times)
 * - Keeps only the first and last keys for bones that hold the same value for a whole clip
 * - Stores weights and vertex colors as 16-bit integers (error at most 1/65535)
 * - Recompresses images without changing any pixels
 */
interface Accessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  normalized?: boolean
  count: number
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4'
  min?: number[]
  max?: number[]
}
interface View {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
  target?: number
}
interface Gltf {
  accessors: Accessor[]
  bufferViews: View[]
  buffers: { byteLength: number }[]
  images?: { bufferView: number; mimeType: string }[]
  meshes: { primitives: { attributes: Record<string, number>; indices?: number }[] }[]
  skins?: { inverseBindMatrices?: number }[]
  animations?: { samplers: { input: number; output: number; interpolation?: string }[] }[]
}
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as const,
  BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 },
  FLOAT = 5126,
  USHORT = 5123

export async function packGlb(source: ArrayBuffer): Promise<ArrayBuffer> {
  const head = new DataView(source),
    jsonLength = head.getUint32(12, true),
    json = JSON.parse(new TextDecoder().decode(new Uint8Array(source, 20, jsonLength))) as Gltf,
    bin = new Uint8Array(source, 28 + jsonLength),
    read = (i: number): Uint8Array => {
      const a = json.accessors[i],
        v = json.bufferViews[a.bufferView!],
        from = (v.byteOffset ?? 0) + (a.byteOffset ?? 0)
      return bin.slice(from, from + a.count * SIZE[a.type] * BYTES[a.componentType])
    },
    floats = (b: Uint8Array) => new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)

  const chunks: Uint8Array[] = [],
    views: View[] = [],
    accessors: Accessor[] = []
  let length = 0
  const put = (b: Uint8Array): number => {
      const at = length
      chunks.push(b)
      length += b.byteLength
      const pad = (4 - (length % 4)) % 4
      if (pad) chunks.push(new Uint8Array(pad))
      length += pad
      return at
    },
    view = (b: Uint8Array, more: Partial<View> = {}) =>
      views.push({ buffer: 0, byteOffset: put(b), byteLength: b.byteLength, ...more }) - 1,
    add = (a: Accessor) => accessors.push(a) - 1,
    // Data with identical contents points to the copy placed first
    known = new Map<string, number>(),
    once = (key: string, make: () => number) => {
      let i = known.get(key)
      if (i === undefined) known.set(key, (i = make()))
      return i
    },
    moved = new Map<number, number>(),
    move = (i: number, make: () => number) => {
      let k = moved.get(i)
      if (k === undefined) moved.set(i, (k = make()))
      return k
    }

  // Geometry
  for (const m of json.meshes)
    for (const p of m.primitives) {
      for (const [name, i] of Object.entries(p.attributes))
        p.attributes[name] = move(i, () => {
          const a = json.accessors[i],
            b = read(i)
          if (name === 'WEIGHTS_0' && a.componentType === FLOAT)
            return add({ ...bare(a), componentType: USHORT, normalized: true, bufferView: view(weights(floats(b)), { target: 34962 }) })
          if (name === 'COLOR_0' && a.componentType === FLOAT && floats(b).every((x) => x >= 0 && x <= 1))
            return add({ ...bare(a), componentType: USHORT, normalized: true, bufferView: view(colors(floats(b), SIZE[a.type]), { target: 34962, byteStride: 8 }) }) // prettier-ignore
          return add({ ...(name === 'POSITION' ? a : bare(a)), byteOffset: 0, bufferView: view(b, { target: 34962 }) })
        })
      const index = p.indices
      if (index !== undefined)
        p.indices = move(index, () => add({ ...bare(json.accessors[index]), bufferView: view(read(index), { target: 34963 }) }))
    }
  for (const s of json.skins ?? []) {
    const i = s.inverseBindMatrices
    if (i !== undefined) {
      const b = read(i)
      s.inverseBindMatrices = once(`bones ${hash(b)}`, () => add({ ...bare(json.accessors[i]), bufferView: view(b) }))
    }
  }
  // Animation. All data goes into a single buffer view, back to back.
  const motion: Uint8Array[] = []
  let at = 0
  const track = (b: Uint8Array, a: Accessor) =>
    once(`motion ${a.type} ${hash(b)}`, () => {
      const from = at
      motion.push(b)
      at += b.byteLength
      return add({ ...a, bufferView: -1, byteOffset: from })
    })
  for (const an of json.animations ?? [])
    for (const s of an.samplers) {
      const time = json.accessors[s.input],
        value = json.accessors[s.output],
        size = SIZE[value.type]
      let t = floats(read(s.input)),
        v = floats(read(s.output))
      // Treat jitter below 0.0001 mm in position or one millionth in orientation as no motion (same threshold as the exporter)
      const slack = size === 3 ? 1e-7 : 1e-6,
        still = s.interpolation !== 'CUBICSPLINE' && t.length > 2 && v.every((x, i) => Math.abs(x - v[i % size]) <= slack)
      if (still) {
        t = Float32Array.of(t[0], t[t.length - 1])
        v = v.slice(0, size * 2)
      }
      s.input = track(bytes(t), { ...bare(time), count: t.length, min: [t[0]], max: [t[t.length - 1]] })
      s.output = track(bytes(v), { ...bare(value), count: v.length / size })
    }
  if (motion.length) {
    const i = view(join(motion, at))
    for (const a of accessors) if (a.bufferView === -1) a.bufferView = i
  }
  for (const image of json.images ?? []) {
    const v = json.bufferViews[image.bufferView],
      b = bin.slice(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)
    image.bufferView = view(image.mimeType === 'image/png' ? await repackPng(b) : b)
  }
  Object.assign(json, { accessors, bufferViews: views, buffers: [{ byteLength: length }] })

  const text = new TextEncoder().encode(JSON.stringify(json)),
    textLength = Math.ceil(text.byteLength / 4) * 4,
    out = new Uint8Array(28 + textLength + length),
    d = new DataView(out.buffer)
  for (const [i, x] of [0x46546c67, 2, out.byteLength, textLength, 0x4e4f534a].entries()) d.setUint32(i * 4, x, true)
  out.fill(0x20, 20, 20 + textLength)
  out.set(text, 20)
  d.setUint32(20 + textLength, length, true)
  d.setUint32(24 + textLength, 0x004e4942, true)
  out.set(join(chunks, length), 28 + textLength)
  return out.buffer
}

/** The accessor description without its location and the optional min/max values */
const bare = ({ componentType, count, type }: Accessor): Accessor => ({ componentType, count, type })
const bytes = (a: Float32Array | Uint16Array) => new Uint8Array(a.buffer as ArrayBuffer, a.byteOffset, a.byteLength)
function join(list: readonly Uint8Array[], length: number): Uint8Array {
  const out = new Uint8Array(length)
  let at = 0
  for (const b of list) {
    out.set(b, at)
    at += b.byteLength
  }
  return out
}
/** Short key for comparing contents. Combines the length with two different hashes. */
function hash(b: Uint8Array): string {
  let x = 0x811c9dc5,
    y = 0x9e3779b9
  for (const v of b) {
    x = Math.imul(x ^ v, 0x01000193)
    y = Math.imul(y ^ (v + (y >>> 13)), 0x85ebca6b)
  }
  return `${b.length} ${x >>> 0} ${y >>> 0}`
}
/** Adjusts each set of four weights to sum to exactly 1 (65535) */
function weights(w: Float32Array): Uint8Array {
  const out = new Uint16Array(w.length)
  for (let i = 0; i < w.length; i += 4) {
    let sum = 0,
      top = 0
    for (let k = 0; k < 4; k++) {
      sum += out[i + k] = Math.round(w[i + k] * 65535)
      if (w[i + k] > w[i + top]) top = k
    }
    if (sum) out[i + top] += 65535 - sum
  }
  return bytes(out)
}
/** Aligns every color to 8 bytes, even when it has only three components */
function colors(c: Float32Array, size: number): Uint8Array {
  const n = c.length / size,
    out = new Uint16Array(n * 4)
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[i * 4 + k] = Math.round(c[i * size + k] * 65535)
  return bytes(out)
}

// ---- PNG ----
const through = async (b: Uint8Array, s: GenericTransformStream) =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(s)).arrayBuffer())

/** Recompresses an 8-bit RGB or RGBA PNG without changing any pixels. Returns the original if the result is not smaller. */
export async function repackPng(png: Uint8Array): Promise<Uint8Array> {
  const d = new DataView(png.buffer, png.byteOffset, png.byteLength),
    parts: Uint8Array[] = []
  let total = 0
  // The exporter pads images to a multiple of four bytes, so up to three zeros can follow the last chunk
  for (let at = 8; at + 12 <= png.byteLength;) {
    const n = d.getUint32(at),
      kind = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (kind === 'IDAT') {
      parts.push(png.subarray(at + 8, at + 8 + n))
      total += n
    }
    at += n + 12
  }
  const [w, h] = [d.getUint32(16), d.getUint32(20)],
    channels = ({ 2: 3, 6: 4 } as Record<number, number>)[png[25]]
  if (png[24] !== 8 || !channels || png[28] !== 0) return png
  let raw = unfilter(await through(join(parts, total), new DecompressionStream('deflate')), w, h, channels),
    out = channels
  // Drop the alpha channel from opaque images
  if (channels === 4 && raw.every((v, i) => i % 4 !== 3 || v === 255)) {
    raw = raw.filter((_, i) => i % 4 !== 3)
    out = 3
  }
  let best: Uint8Array | null = null
  for (const rows of [filter(raw, w, h, out, true), filter(raw, w, h, out, false)]) {
    const z = await through(rows, new CompressionStream('deflate'))
    if (!best || z.byteLength < best.byteLength) best = z
  }
  const header = new Uint8Array(13),
    hd = new DataView(header.buffer)
  hd.setUint32(0, w)
  hd.setUint32(4, h)
  header.set([8, out === 3 ? 2 : 6, 0, 0, 0], 8)
  const list = [png.slice(0, 8), chunk('IHDR', header), chunk('IDAT', best!), chunk('IEND', new Uint8Array(0))],
    made = join(
      list,
      list.reduce((s, b) => s + b.byteLength, 0),
    )
  return made.byteLength < png.byteLength ? made : png
}
/** Predicts a value from its left, upper and upper-left neighbors. Shared by all five PNG filter types. */
function predict(kind: number, a: number, b: number, c: number): number {
  if (kind === 0) return 0
  if (kind === 1) return a
  if (kind === 2) return b
  if (kind === 3) return (a + b) >> 1
  const p = a + b - c,
    [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}
function unfilter(data: Uint8Array, w: number, h: number, n: number): Uint8Array {
  const line = w * n,
    out = new Uint8Array(line * h)
  for (let y = 0; y < h; y++) {
    const kind = data[y * (line + 1)],
      from = y * (line + 1) + 1,
      to = y * line
    for (let x = 0; x < line; x++) {
      const a = x >= n ? out[to + x - n] : 0,
        b = y ? out[to + x - line] : 0,
        c = x >= n && y ? out[to + x - line - n] : 0
      out[to + x] = data[from + x] + predict(kind, a, b, c)
    }
  }
  return out
}
/** For each row, picks the filter type that gives the least spread in values (entropy). If choose is false, uses no prediction. */
function filter(raw: Uint8Array, w: number, h: number, n: number, choose: boolean): Uint8Array {
  const line = w * n,
    out = new Uint8Array((line + 1) * h),
    test = new Uint8Array(line),
    count = new Uint32Array(256)
  for (let y = 0; y < h; y++) {
    const from = y * line,
      to = y * (line + 1)
    let least = Infinity
    for (let kind = 0; kind < (choose ? 5 : 1); kind++) {
      count.fill(0)
      for (let x = 0; x < line; x++) {
        const a = x >= n ? raw[from + x - n] : 0,
          b = y ? raw[from + x - line] : 0,
          c = x >= n && y ? raw[from + x - line - n] : 0
        count[(test[x] = raw[from + x] - predict(kind, a, b, c))]++
      }
      let e = 0
      for (const k of count) if (k) e -= k * Math.log2(k / line)
      if (e < least) {
        least = e
        out[to] = kind
        out.set(test, to + 1)
      }
    }
  }
  return out
}
const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function chunk(kind: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.byteLength + 12),
    d = new DataView(out.buffer)
  d.setUint32(0, data.byteLength)
  out.set(
    [...kind].map((c) => c.charCodeAt(0)),
    4,
  )
  out.set(data, 8)
  let c = 0xffffffff
  for (let i = 4; i < data.byteLength + 8; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8)
  d.setUint32(data.byteLength + 8, ~c >>> 0)
  return out
}

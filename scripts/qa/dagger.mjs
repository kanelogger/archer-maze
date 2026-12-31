// Offline art build for Poly Haven's Ornate Medieval Dagger by Sofia
// Pahaoja (CC0). Supply the extracted 1k glTF directory and sharp.
// Run from the project root with node scripts/qa/dagger.mjs <input>.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const sharp = (await import(process.env.SHARP_MODULE || 'sharp')).default
const [source, output] = process.argv.slice(2)
const name = 'ornate_medieval_dagger'
const gltf = JSON.parse(readFileSync(join(source, name + '_1k.gltf'), 'utf8'))
const bin = readFileSync(join(source, gltf.buffers[0].uri))
const mesh = gltf.meshes[0].primitives[0]
function data(index) {
  const attr = gltf.accessors[index], view = gltf.bufferViews[attr.bufferView]
  if (view.byteStride || attr.sparse) throw Error('Unexpected interleaved mesh')
  const Type = attr.componentType === 5123 ? Uint16Array : Float32Array
  return new Type(bin.buffer, bin.byteOffset + view.byteOffset + (attr.byteOffset ?? 0),
    view.byteLength / Type.BYTES_PER_ELEMENT)
}
const p = data(mesh.attributes.POSITION), n = data(mesh.attributes.NORMAL)
const tex = data(mesh.attributes.TEXCOORD_0), indices = data(mesh.indices)
if (p.length !== 2523 * 3 || indices.length !== 12684) throw Error('Expected Poly Haven 1K glTF, 2523 vertices')

// The 1K release stores four disconnected components in contiguous runs.
// Keep only the engraved guard and pommel. Fit their collars to the existing
// glove and blade without touching the hand pose, edge or strike trajectory.
const points = [], triangles = []
const hardware = new Map()
for (let i = 838; i < 2523; i++) {
  if (i >= 1708 && i < 1967) continue
  const guard = i >= 1967, j = 3 * i
  const sx = guard ? 1.95 : 1.72, sy = guard ? 1.96 : 1.32, sz = guard ? 1.63 : 1.72
  const x = (p[j + 2] - .0000056) * sx
  const y = guard ? .001 + (p[j + 1] - .03781) * sy : -.109 + (p[j + 1] + .03654) * sy
  const z = (p[j] + .0002976) * sz
  const nx = n[j + 2] / sx, ny = n[j + 1] / sy, nz = n[j] / sz
  const len = Math.hypot(nx, ny, nz)
  const row = tex[i * 2 + 1] * 1024
  if (row > 416 && row < 864) throw Error('Unmapped ornament')
  const uv = [tex[i * 2], 1 - (row > 416 ? row - 448 : row) / 576]
  const packed = [x, y, z, nx / len, ny / len, nz / len, ...uv]
    .map((v, j) => Math.round(v * (j < 3 ? 180000 : 32760)))
  if (packed.some(v => !Number.isFinite(v) || Math.abs(v) > 32767)) throw Error('Vertex out of range')
  hardware.set(i, points.length / 8)
  points.push(...packed)
}
for (let i = 0; i < indices.length; i += 3) {
  const face = Array.from(indices.subarray(i, i + 3), k => hardware.get(k))
  if (face.every(k => k === undefined)) continue
  if (face.some(k => k === undefined)) throw Error('Unexpected component boundary')
  triangles.push(...face)
}
const header = Buffer.alloc(4)
header.writeUInt16LE(points.length / 8)
header.writeUInt16LE(triangles.length, 2)
const model = Buffer.concat([header, Buffer.from(Int16Array.from(points).buffer), Buffer.from(Uint16Array.from(triangles).buffer)])
writeFileSync(join(output ?? 'src/scene/meshes', 'dagger.bin'), model)

// One linear sample for both pieces. Store tangent normal XY, occluded
// metal luminance and roughness. Drop the unused middle of the atlas.
const get = key => sharp(join(source, 'textures', name + '_' + key + '_1k.jpg')).removeAlpha().raw().toBuffer()
const [diffuse, arm, normal] = await Promise.all(['diff', 'arm', 'nor_gl'].map(get))
const width = 1024, height = 576
const detail = Buffer.alloc(width * height * 4)
// Most of the remaining texels still belong to the scabbard or handle.
// Use conservative padded triangle bounds to keep all hardware mip borders.
const used = new Uint8Array(width * height)
for (let i = 0; i < triangles.length; i += 3) {
  const face = triangles.slice(i, i + 3)
  const u = face.map(k => points[k * 8 + 6] * width / 32760)
  const v = face.map(k => (1 - points[k * 8 + 7] / 32760) * height)
  const left = Math.max(0, Math.floor(Math.min(...u)) - 5)
  const right = Math.min(width, Math.ceil(Math.max(...u)) + 5)
  const bottom = Math.min(height, Math.ceil(Math.max(...v)) + 5)
  for (let j = Math.max(0, Math.floor(Math.min(...v)) - 5); j < bottom; j++) {
    used.fill(1, j * width + left, j * width + right)
  }
}
for (let i = 0; i < width * height; i++) {
  if (!used[i]) continue
  const j = 3 * (i + (i < 416 * width ? 0 : 448 * width))
  const k = 4 * i
  detail[k] = normal[j]
  detail[k + 1] = normal[j + 1]
  detail[k + 2] = Math.round(diffuse[j + 1] * (.42 + .58 * arm[j] / 255))
  detail[k + 3] = 128 + (arm[j + 1] >> 1)
}
const encoded = await sharp(detail, { raw: { width, height, channels: 4 } }).resize(640, 360).raw().toBuffer()
for (let i = 0; i < encoded.length; i++) {
  const step = i % 4 === 3 ? 8 : 4
  encoded[i] = Math.min(255, Math.round(encoded[i] / step) * step)
}
const texture = await sharp(encoded, { raw: { width: 640, height: 360, channels: 4 } })
  .webp({ lossless: true, effort: 6 }).toFile(join(output ?? 'public/art', 'dagger.webp'))
console.log({ vertices: hardware.size, triangles: triangles.length / 3, model: model.length, texture: texture.size })

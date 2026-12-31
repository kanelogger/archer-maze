import type { Mesh } from '@babylonjs/core/Meshes/mesh'

/** Check the topology once, before a bad index can wrap in the typed buffer.
 * WebGL 2 reserves 0xffff for primitive restart. */
export function garmentIndices(vertices: number, corners: readonly number[]) {
  if (!Number.isInteger(vertices) || vertices < 0 || vertices > 0xffff) {
    throw new RangeError('Garment exceeds the 16-bit vertex range')
  }
  if (corners.length % 3) throw new RangeError('Incomplete garment triangle')
  for (const index of corners) {
    if (!Number.isInteger(index) || index < 0 || index >= vertices) {
      throw new RangeError('Garment index outside vertex buffer')
    }
  }
  return new Uint16Array(corners)
}

/** Moving cloth uses fixed topology and reusable Float32 buffers. Keep this
 * hot loop specialized to those buffers. Each face contributes a unit normal
 * in vertex order, matching Babylon's left-handed, equal-weight shading. */
export function garmentNormals(p: Float32Array, indices: Uint16Array, normals: Float32Array, active?: Uint8Array) {
  normals.fill(0)
  if (!active) return rangeNormals(p, indices, normals, 0, indices.length, 0, normals.length)
  // Each actor owns a closed, independent slice of both arrays. Hidden
  // bodies collapse to zero triangles and make no normal contributions.
  const vertices = normals.length / active.length, corners = indices.length / active.length
  for (let slot = 0; slot < active.length; slot++) {
    if (!active[slot]) continue
    rangeNormals(p, indices, normals, slot * corners, (slot + 1) * corners, slot * vertices, (slot + 1) * vertices)
  }
}

function rangeNormals(p: Float32Array, indices: Uint16Array, normals: Float32Array,
  first: number, end: number, v0: number, v1: number) {
  for (let i = first; i < end; i += 3) {
    const a = indices[i] * 3,
      b = indices[i + 1] * 3,
      c = indices[i + 2] * 3
    const ax = p[a] - p[b],
      ay = p[a + 1] - p[b + 1],
      az = p[a + 2] - p[b + 2]
    const cx = p[c] - p[b],
      cy = p[c + 1] - p[b + 1],
      cz = p[c + 2] - p[b + 2]
    const nx = ay * cz - az * cy,
      ny = az * cx - ax * cz,
      nz = ax * cy - ay * cx
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (length === 0) continue // Hidden actors collapse to zero-area triangles.
    const x = nx / length,
      y = ny / length,
      z = nz / length
    normals[a] += x
    normals[a + 1] += y
    normals[a + 2] += z
    normals[b] += x
    normals[b + 1] += y
    normals[b + 2] += z
    normals[c] += x
    normals[c + 1] += y
    normals[c + 2] += z
  }
  for (let i = v0; i < v1; i += 3) {
    const x = normals[i],
      y = normals[i + 1],
      z = normals[i + 2]
    const length = Math.sqrt(x * x + y * y + z * z)
    if (length === 0) continue
    normals[i] = x / length
    normals[i + 1] = y / length
    normals[i + 2] = z / length
  }
}

/** Cloth has one contiguous index run per actor. Don't send hidden
 * zero-area panels through the main, shadow or glow vertex programs.
 * Positions, normals, UVs and ownership stay in their original slots. */
export class GarmentSlices {
  private readonly groups: Uint16Array[]
  private bits: number
  readonly draw: Uint16Array

  constructor(indices: Uint16Array, slots: number) {
    const width = indices.length / slots
    this.groups = Array.from({ length: slots }, (_, i) => indices.subarray(i * width, (i + 1) * width))
    this.bits = (1 << slots) - 1
    this.draw = indices.slice()
  }

  sync(mesh: Mesh, active: Uint8Array) {
    let bits = 0
    for (let i = 0; i < active.length; i++) bits |= active[i] << i
    if (bits === this.bits) return
    this.bits = bits
    let count = 0
    for (let i = 0; i < active.length; i++) {
      if (!active[i]) continue
      const section = this.groups[i]
      this.draw.set(section, count)
      count += section.length
    }
    mesh.setEnabled(!!count)
    if (count) mesh.updateIndices(this.draw, 0, true)
    mesh.subMeshes[0].indexCount = count
  }
}

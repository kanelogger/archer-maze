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
export function garmentNormals(p: Float32Array, indices: Uint16Array, normals: Float32Array) {
  normals.fill(0)
  for (let i = 0; i < indices.length; i += 3) {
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
  for (let i = 0; i < normals.length; i += 3) {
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

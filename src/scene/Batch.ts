import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import type { Scene } from '@babylonjs/core/scene'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Material } from '@babylonjs/core/Materials/material'
import '@babylonjs/core/Meshes/thinInstanceMesh'
import type { Vec3 } from '../core/types'

const up = Vector3.Up()
const direction = new Vector3(),
  size = new Vector3(),
  position = new Vector3()
const transform = new Matrix(),
  orientation = new Quaternion()
const identity = Quaternion.Identity()

// The alpha lane of opaque instance colours is reserved for a character
// slot. 1.0 marks fixed scenery. This keeps a banner from fading as if it
// were a limb when the shoulder camera brushes a wall.
export const actorSlot = (id: number) => 1 - (id + 1) / 16

export function material(scene: Scene, name: string, light = 0) {
  const mat = new StandardMaterial(name, scene)
  mat.specularColor = Color3.Black()
  mat.emissiveColor = new Color3(light, light, light)
  return mat
}

/** All instances of one primitive share geometry, lighting, and a draw call. */
export class Batch<T extends Material = StandardMaterial> {
  private static readonly dormant = new WeakMap<AbstractMesh, Batch<Material>>()
  slot = 1
  private matrices: Float32Array
  private colors: Float32Array
  private count = 0
  private dirty = true

  constructor(
    readonly mesh: Mesh,
    readonly mat: T,
    capacity = 64,
  ) {
    Batch.dormant.set(mesh, this)
    mesh.material = mat
    mesh.alwaysSelectAsActiveMesh = true
    mesh.doNotSyncBoundingInfo = true
    mesh.isPickable = false
    this.matrices = new Float32Array(capacity * 16)
    this.colors = new Float32Array(capacity * 4)
  }

  add(p: Vec3, sx: number, sy: number, sz: number, tint: number, q = identity) {
    this.addAt(p.x, p.y, p.z, sx, sy, sz, tint, q)
  }

  // Link midpoints and object positions share the same upload path.
  // Keep numbers unboxed instead of allocating a midpoint per segment.
  private addAt(x: number, y: number, z: number, sx: number, sy: number, sz: number, tint: number, q: Quaternion) {
    if (this.count * 16 >= this.matrices.length) {
      const matrices = new Float32Array(this.matrices.length * 2)
      const colors = new Float32Array(this.colors.length * 2)
      matrices.set(this.matrices)
      colors.set(this.colors)
      this.matrices = matrices
      this.colors = colors
      this.dirty = true
    }
    Matrix.ComposeToRef(size.set(sx, sy, sz), q, position.set(x, y, z), transform)
    transform.copyToArray(this.matrices, this.count * 16)
    const idx = this.count++ * 4
    this.colors[idx] = (tint >> 16) / 255
    this.colors[idx + 1] = ((tint >> 8) & 255) / 255
    this.colors[idx + 2] = (tint & 255) / 255
    this.colors[idx + 3] = this.slot
  }

  link(a: Vec3, b: Vec3, width: number, tint: number, depth = width) {
    direction.set(b.x - a.x, b.y - a.y, b.z - a.z)
    const length = direction.length()
    if (length < 1e-6) return
    Quaternion.FromUnitVectorsToRef(up, direction.normalize(), orientation)
    this.addAt(
      (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2,
      width,
      length,
      depth,
      tint,
      orientation,
    )
  }

  // The static scenery pass compacts *these same* buffers in place. No
  // second mesh, VAO, shader variant or draw is needed for the visible set.
  staticInstances() {
    return { mesh: this.mesh, matrices: this.matrices, colors: this.colors }
  }

  private attach() {
    this.mesh.thinInstanceSetBuffer('matrix', this.matrices, 16, false)
    this.mesh.thinInstanceSetBuffer('color', this.colors, 4, false)
    this.dirty = false
  }

  // Inactive wards and particles have no instances on the loading screen.
  // Bind their final attributes before asking Babylon to compile. A count
  // of one selects the instanced shader only during this readiness check.
  static prepareShader(mesh: AbstractMesh) {
    const batch = Batch.dormant.get(mesh)
    if (!batch || mesh.isEnabled()) return mesh.isReady(true)
    if (batch.dirty) batch.attach()
    batch.mesh.thinInstanceCount = 1
    try {
      return mesh.isReady(true)
    } finally {
      batch.mesh.thinInstanceCount = 0
    }
  }

  flush() {
    const mesh = this.mesh
    mesh.setEnabled(this.count > 0)
    if (!this.count) return
    if (!mesh.thinInstanceCount) Batch.dormant.delete(mesh)
    if (this.dirty) {
      this.attach()
      mesh.thinInstanceCount = this.count
    } else {
      mesh.thinInstanceCount = this.count
      mesh.thinInstanceBufferUpdated('matrix')
      mesh.thinInstanceBufferUpdated('color')
    }
    this.count = 0
  }
}

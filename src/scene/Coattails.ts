import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { Lighting } from './Lighting'
import type { Actor, Maze } from '../core/types'
import { Doublet, patterns } from './Doublet'
import { garmentIndices, garmentNormals } from './GarmentNormals'
import { actorSlot } from './Batch'
import { clamp } from '../core/math'
import { wallFraction } from '../core/collision'

const columns = 24,
  rows = 14
const panelSize = (columns + 1) * (rows + 1)
const stride = panelSize * 2
const palette = [0xe8eefb, 0xbebbdf, 0xb0daff, 0xaddec5, 0xeecead, 0xebb5d9, 0xe5bda5, 0xdde4bb]

/** Split riding coat. Pin the top edge to the belt. Drape each side over the
 * animated thigh capsules and let the hem lag behind the turn. */
export class Coattails {
  readonly doublet: Doublet
  private mesh: Mesh
  private positions = new Float32Array(stride * 8 * 3)
  private normals = new Float32Array(this.positions.length)
  private readonly indices: Uint16Array
  private lag = new Float32Array(8)
  private yaw = new Float32Array(8)
  private breeze = new Float32Array(8)
  private cloth = new Float32Array(this.positions.length)
  private velocity = new Float32Array(this.positions.length)
  // Arc, ripple and hem height never change with pose. Preserve the full
  // precision of their original expressions until the final vertex upload.
  private readonly cut = new Float64Array(this.positions.length)
  private active = new Uint8Array(8)
  private lastFrame = new Uint8Array(8)

  constructor(scene: Scene, light: Lighting, glow: GlowLayer) {
    this.doublet = new Doublet(scene, light, glow)
    this.mesh = new Mesh('riding coat', scene)
    const triangles: number[] = [],
      uv: number[] = [],
      colors: number[] = []
    for (let i = 0; i < 8; i++) {
      const dye = palette[i]
      const { hunter, scout, skirt } = patterns[i]
      for (let panel = 0; panel < 2; panel++) {
        const sign = panel === 0 ? -1 : 1
        for (let row = 0; row <= rows; row++) {
          const v = row / rows,
            flow = v * v
          for (let col = 0; col <= columns; col++) {
            const u = col / columns
            const k = uv.length / 2
            const arc = 0.47 + 0.32 * flow + u * (Math.PI - 0.35 - 0.49 * flow)
            const ripple = 0.012 * Math.sin(arc * 12 + v * 4 + panel) + 0.017 * Math.cos(arc * 6 - 0.8 * v + i)
            const vent = hunter
              ? 0.089 * flow * u ** 4
              : scout
                ? 0.046 * sign * flow * Math.sin(Math.PI * u)
                : 0
            this.cut[k * 3] = arc
            this.cut[k * 3 + 1] = ripple * (0.24 + v)
            this.cut[k * 3 + 2] = -(0.295 + 0.208 * u + 0.023 * Math.sin(arc * 4)) * v * skirt + vent
            const warp = 0.024 * Math.sin(3.5 * v + panel * 2.4 + i) * Math.sin(Math.PI * u)
            uv.push((panel ? 0.88 - u * 0.83 : 0.1 + u * 0.89) + warp, 1 - v)
            const gain = (0.84 + 0.16 * v) * (1 - 0.18 * Math.pow(Math.cos(8 * Math.PI * u + panel), 4))
            colors.push(
              ((dye >> 16) / 255) * gain,
              (((dye >> 8) & 255) / 255) * gain,
              ((dye & 255) / 255) * gain,
              actorSlot(i),
            )
            if (row > 0 && col > 0) {
              const k0 = k - columns - 1
              triangles.push(k0 - 1, k0, k, k - 1, k0 - 1, k)
            }
          }
        }
      }
    }
    this.indices = garmentIndices(this.positions.length / 3, triangles)
    const data = new VertexData()
    Object.assign(data, {
      positions: this.positions,
      indices: this.indices,
      normals: this.normals,
      colors,
      uvs: uv,
    })
    data.applyToMesh(this.mesh, true)
    this.mesh.material = light.surface('cloak')
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.doNotSyncBoundingInfo = true
    this.mesh.isPickable = false
    light.cast(this.mesh)
    glow.addIncludedOnlyMesh(this.mesh)
  }

  begin() {
    this.doublet.begin()
    this.lastFrame.set(this.active)
    this.active.fill(0)
    this.positions.fill(0)
  }
  drape(
    a: Actor,
    belt: Vector3,
    knees: Vector3[],
    scale: number,
    twist: number,
    time: number,
    dt: number,
    maze?: Maze,
  ) {
    const id = a.id
    const { hunter, scout } = patterns[id]
    this.active[id] = 1
    const change = a.yaw - this.yaw[id]
    const delta = Math.atan2(Math.sin(change), Math.cos(change))
    this.yaw[id] = a.yaw
    this.lag[id] = (this.lag[id] - clamp(delta, -0.23, 0.23)) * Math.exp(-11 * dt)
    const yaw = a.yaw + twist
    const sn = Math.sin(yaw),
      cs = Math.cos(yaw)
    const along = (a.vx * sn + a.vz * cs) / a.speed
    const across = (a.vx * cs - a.vz * sn) / a.speed
    this.breeze[id] += (along - this.breeze[id]) * (1 - Math.exp(-10 * dt))
    // Every coordinate in a row has the same spring parameters. Keep the
    // semi-implicit substep below 0.45 / frequency even on a slow frame.
    const duration = Math.min(0.08, dt)
    const steps = this.lastFrame[id] ? Math.ceil(duration * 120) : 0
    const h = steps ? duration / steps : 0
    let k = id * stride * 3
    for (let panel = 0; panel < 2; panel++) {
      const sign = panel === 0 ? -1 : 1
      const knee = knees[panel]
      for (let row = 0; row <= rows; row++) {
        const v = row / rows
        const flow = v * v
        const frequency = 50 - 31 * flow
        const friction = 1 / (1 + 1.48 * frequency * h)
        const count = row === 0 ? 0 : steps
        const rx = 0.165 + (hunter ? 0.084 : scout ? 0.129 : 0.102) * v
        const rz = 0.124 + 0.092 * v
        const lift = 0.091 * flow * Math.abs(this.breeze[id])
        for (let col = 0; col <= columns; col++) {
          const arc = this.cut[k]
          const wave = this.cut[k + 1] + flow * 0.021 * Math.sin(time * 5 + arc * 4 + id + 0.41 * panel)
          const angle = arc * sign + this.lag[id] * flow
          const x = Math.sin(angle) * (rx + wave) - 0.14 * across * flow
          const z = Math.cos(angle) * (rz + wave) - (0.045 + 0.235 * this.breeze[id]) * flow
          const y = this.cut[k + 2] + lift + wave
          // Simulate each panel in belt-relative world axes. Pin the top,
          // allow the fabric below to follow turns with inertia, and release
          // accumulated energy on respawn or after the body leaves view.
          let wx = belt.x + this.follow(k, (x * cs + z * sn) * scale, count, h, frequency, friction)
          let wz = belt.z + this.follow(k + 2, (z * cs - x * sn) * scale, count, h, frequency, friction)
          const wy = Math.max(0.007, belt.y + this.follow(k + 1, y * scale, count, h, frequency, friction))
          // Push to the outside of a tapered hip-to-knee segment.
          const f = clamp((wy - belt.y) / Math.min(-0.01, knee.y - belt.y), 0, 1)
          const dx = wx - (belt.x + sign * cs * 0.096 * scale * (1 - f) + (knee.x - belt.x) * f)
          const dz = wz - (belt.z - sign * sn * 0.096 * scale * (1 - f) + (knee.z - belt.z) * f)
          const r = (0.098 - 0.011 * f) * scale
          const d = Math.max(0.001, Math.sqrt(dx * dx + dz * dz))
          if (d < r) {
            wx += dx * (r / d - 1)
            wz += dz * (r / d - 1)
            this.cloth[k] = wx - belt.x
            this.cloth[k + 2] = wz - belt.z
            const inward = (dx * this.velocity[k] + dz * this.velocity[k + 2]) / (d * d)
            if (inward < 0) {
              this.velocity[k] -= inward * dx
              this.velocity[k + 2] -= inward * dz
            }
          }
          // Only the free hem can leave the collision capsule. Clip its
          // travel along the current radius, retaining tangential motion.
          if (maze) {
            const dx = wx - a.x,
              dz = wz - a.z
            if (dx * dx + dz * dz > a.radius * a.radius) {
              const f = wallFraction(maze, a, dx, dz)
              if (f <= 1) {
                wx = a.x + dx * f * 0.978
                wz = a.z + dz * f * 0.978
                this.cloth[k] = wx - belt.x
                this.cloth[k + 2] = wz - belt.z
              }
            }
          }
          this.positions[k++] = wx
          this.positions[k++] = wy
          this.positions[k++] = wz
        }
      }
    }
  }

  private follow(k: number, target: number, steps: number, h: number, frequency: number, friction: number) {
    if (!steps || Math.abs(target - this.cloth[k]) > 0.53) {
      this.cloth[k] = target
      this.velocity[k] = 0
      return target
    }
    let x = this.cloth[k],
      v = this.velocity[k]
    for (let j = 0; j < steps; j++) {
      v = (v + (target - x) * frequency * frequency * h) * friction
      x += v * h
    }
    this.velocity[k] = v
    this.cloth[k] = x
    return x
  }

  flush() {
    this.doublet.flush()
    garmentNormals(this.positions, this.indices, this.normals)
    this.mesh.updateVerticesData('position', this.positions)
    this.mesh.updateVerticesData('normal', this.normals)
  }
}

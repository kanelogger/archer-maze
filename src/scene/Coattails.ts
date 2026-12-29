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
const palette = [0xadb9ca, 0xbebbdf, 0xb0daff, 0xaddec5, 0xeecead, 0xebb5d9, 0xe5bda5, 0xdde4bb]

// Tailors leave the front open for a lifted knee. At the side seam
// each cut has its own fall, from a short hip vent to a pointed flap.
function hemCut(head: typeof patterns[number]['head'], u: number, side: number) {
  const peak = (at: number, width: number) => Math.max(0, 1 - Math.abs(u - at) / width)
  switch (head) {
    case 'crest': return -.067 * peak(.58, .35)
    case 'helm': return .073 * peak(.44, .23) - .03 * peak(.77, .23)
    case 'mantle': return -.094 * peak(.3, .55) * (1 - .46 * side)
    case 'brim': return .086 * side * Math.sin(Math.PI*u)
    case 'plume': return -.087 * peak(side < 0 ? .22 : .68, .31)
    case 'headwrap': return .105 * peak(.64, .3)
    case 'felt': return -.079 * peak(.78, .22) + .068 * peak(.21, .4)
    default: return 0
  }
}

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
  // Wind phase and the diagonal of a crease running from hip to knee.
  // No per-vertex trigonometry for either term during animation.
  private readonly folds = new Float32Array(this.positions.length)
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
      const { hunter, scout, skirt, head, braid } = patterns[i]
      for (let panel = 0; panel < 2; panel++) {
        const sign = panel === 0 ? -1 : 1
        for (let row = 0; row <= rows; row++) {
          const v = row / rows,
            flow = v * v
          for (let col = 0; col <= columns; col++) {
            const u = col / columns
            const k = uv.length / 2
            const front = Math.max(0, 1 - u * 2.5)
            const arc = .47 + .32 * flow + u * (Math.PI - .35 - .49 * flow) -
              front * (.12 + v * (hunter ? .21 : scout ? .36 : .29))
            const ripple = 0.012 * Math.sin(arc * 12 + v * 4 + panel) + 0.017 * Math.cos(arc * 6 - 0.8 * v + i)
            const vent = hunter
              ? 0.089 * flow * u ** 4
              : scout
                ? 0.046 * sign * flow * Math.sin(Math.PI * u)
                : 0
            this.cut[k * 3] = arc
            this.cut[k * 3 + 1] = ripple * (0.24 + v)
            // The player's panels clear the leading thigh but retain a
            // longer weathered back corner and an off-centre open vent.
            const split = i ? 0 : -.091 * Math.sin(Math.PI * u) ** 2 + .062 * front + .027 * sign * Math.sin(Math.PI * u)
            this.cut[k * 3 + 2] = split * flow + -(0.295 + 0.208 * u + 0.023 * Math.sin(arc * 4)) * v * skirt +
              vent + flow * hemCut(head, u, sign)
            const phase = arc * 4 + i + .41 * panel
            this.folds[k*3] = .021 * flow * Math.cos(phase)
            this.folds[k*3+1] = .021 * flow * Math.sin(phase)
            const pinch = Math.max(0, 1 - Math.abs(u - .32) / .49)
            this.folds[k*3+2] = .068 * v * (1-v) * pinch * Math.sin(v * 17 + u * 9 - sign)
            const warp = 0.024 * Math.sin(3.5 * v + panel * 2.4 + i) * Math.sin(Math.PI * u)
            uv.push((panel ? 0.88 - u * 0.83 : 0.1 + u * 0.89) + warp, 1 - v)
            // A turned-under edge and narrow woven binding follow the
            // same shaped hem, including the split above the leading leg.
            const edge = row === rows || col === 0 || col === columns
            const tape = row === rows - 1 || col === 1
            const tint = tape ? braid : dye
            const gain = (0.84 + 0.16 * v) * (1 - 0.18 * Math.pow(Math.cos(8 * Math.PI * u + panel), 4)) *
              (edge ? .43 : tape ? 1.60 : 1)
            colors.push(
              ((tint >> 16) / 255) * gain,
              (((tint >> 8) & 255) / 255) * gain,
              ((tint & 255) / 255) * gain,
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

  resetFilm() {
    this.active.fill(0)
    this.lag.fill(0)
    this.velocity.fill(0)
    this.breeze.fill(0)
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
    const windSin = Math.sin(5 * time), windCos = Math.cos(5 * time)
    let k = id * stride * 3
    for (let panel = 0; panel < 2; panel++) {
      const sign = panel === 0 ? -1 : 1
      const knee = knees[panel]
      const forward = ((knee.x - belt.x) * sn + (knee.z - belt.z) * cs) / scale
      const kneeLift = (knee.y - belt.y) / scale + .46
      const gather = clamp(3.2 * kneeLift + 1.7 * (forward - .135), 0, 1)
      for (let row = 0; row <= rows; row++) {
        const v = row / rows
        const flow = v * v
        const frequency = 50 - 31 * flow
        const friction = 1 / (1 + 1.48 * frequency * h)
        const count = row < 3 ? 0 : steps
        const knife = a.role === 'assassin'
        const rx = 0.165 + (knife ? .069 : hunter ? 0.084 : scout ? 0.129 : 0.102) * v
        const rz = 0.124 + 0.092 * v
        const lift = 0.091 * flow * Math.abs(this.breeze[id])
        for (let col = 0; col <= columns; col++) {
          const arc = this.cut[k]
          const crease = gather * this.folds[k+2]
          const wave = this.cut[k + 1] + windSin * this.folds[k] + windCos * this.folds[k+1] + crease
          const angle = arc * sign + this.lag[id] * flow
          const x = Math.sin(angle) * (rx + wave) - 0.14 * across * flow
          // The forward flap must ride over the advancing thigh. It
          // catches less wind than the unrestrained tails at the back.
          const apron = Math.max(0, 1 - col / 9) * v
          const z = Math.cos(angle) * (rz + wave) - (.045 + .235 * this.breeze[id]) * flow +
            apron * (.058 + .86 * forward + .235 * v * this.breeze[id])
          const vent = knife ? (.066 + .073 * Math.max(0, Math.cos(arc * 2))) * v : 0
          const y = this.cut[k + 2] + lift + wave + vent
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
          // The skirt is gathered under the cinch. Keep the top inside
          // its ellipse even while a raised knee pushes out the panel.
          const below = (belt.y - wy) / scale
          if (below < .092) {
            const ux = wx - belt.x, uz = wz - belt.z
            const across = (cs * ux - sn * uz) / (.176 * scale)
            const depth = (sn * ux + cs * uz) / (.128 * scale)
            const radius = Math.hypot(across, depth)
            if (radius > 1) {
              const pull = clamp((.092 - below) / .036, 0, 1) * (1 - 1 / radius)
              wx -= ux * pull
              wz -= uz * pull
              this.cloth[k] = wx - belt.x
              this.cloth[k + 2] = wz - belt.z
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

import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import type { Scene } from '@babylonjs/core/scene'
import { ASSASSIN_ARC, CELL, SIZE, STEP, VISION } from '../config/balance'
import { hasLineOfSight, moveCircle } from '../core/collision'
import { center } from '../core/maze'
import { windAt } from '../core/Weather'
import { contactDelay } from '../core/slashTiming'
import { clamp, distanceSq, rng } from '../core/math'
import type { Actor, GameEvent, Maze, Vec2, Vec3 } from '../core/types'
import { Batch } from './Batch'
import type { Lighting } from './Lighting'

const turn = 2 * Math.PI
const reach2 = (VISION + 3) ** 2
const colours = [0xeac6a7, 0xe4c7ad, 0xcddba7]
const fronds = [0xb7d5a0, 0xcce3b5, 0xaac29d, 0xd0dcaa]
const directions = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

interface Leaf extends Vec3 {
  previous: Vec3
  size: number
  yaw: number
  spin: number
  kind: number
  base: number
  velocity: Vec3
  landed: number
  tumble: number
}

interface Fern extends Vec3 {
  size: number
  yaw: number
  tint: number
  tilt: number
}

function foliageMesh(scene: Scene, fern: boolean) {
  // Fold both halves about the central vein. The fern grows out of the
  // first row and bends under its own weight. Fallen leaves pivot in the middle.
  const columns = 4,
    rows = fern ? 8 : 4
  const positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = [],
    normals: number[] = []
  for (let row = 0; row <= rows; row++) {
    const v = row / rows
    for (let column = 0; column <= columns; column++) {
      const u = column / columns,
        x = u - 0.5
      const rise = fern
        ? 0.84 * Math.sin(v * 2.13) - 0.29 * x * x * v + 0.048 * v * Math.sin(v * 5 + x * 2)
        : 0.35 * x * x + 0.15 * (v - 0.49) ** 2 + 0.024 * Math.sin(v * 7) * x
      positions.push(x, rise, fern ? v * (0.36 + 0.43 * v) : v - 0.5)
      uvs.push(u, v)
      const i = row * (columns + 1) + column
      if (row && column) indices.push(i - columns - 2, i - columns - 1, i - 1, i - 1, i - columns - 1, i)
    }
  }
  VertexData.ComputeNormals(positions, indices, normals)
  const mesh = new Mesh(fern ? 'fern fronds' : 'fallen leaves', scene)
  const data = new VertexData()
  Object.assign(data, { positions, indices, uvs, normals })
  data.applyToMesh(mesh)
  return mesh
}

/** Independent scenery particles, always driven by fixed simulation steps.
 * No access to the gameplay RNG, scores, motion inputs or projectile pool. */
export class LeafBed {
  readonly leaves: Leaf[] = []
  readonly ferns: Fern[] = []
  private moving = new Set<Leaf>()
  private cuts: Array<{ leaf: Leaf; due: number; x: number; z: number; spin: number; lift: number }> = []
  private candidates: Actor[] = []
  private canopy: {
    leaf: Leaf
    x: number
    z: number
    dx: number
    dz: number
    next: number
    interval: number
  }[] = []

  constructor(
    private maze: Maze,
    private readonly seed: number,
  ) {
    const random = rng(seed ^ 0x35cfae)
    const randomBetween = (a: number, b: number) => a + (b - a) * random()
    for (const tile of maze.open) {
      const p = center(tile)
      const drop = (x: number, z: number) => {
        const size = randomBetween(0.106, 0.235),
          base = randomBetween(0.005, 0.013)
        const kind = Math.floor(random() * 3)
        const leaf = {
          x,
          y: base,
          z,
          size,
          base,
          kind,
          yaw: turn * random(),
          spin: 0,
          tumble: 0,
          previous: { x, y: base, z },
          velocity: { x: 0, y: 0, z: 0 },
          landed: -1,
        }
        this.leaves.push(leaf)
        return leaf
      }
      // A few strays in the open; most litter is swept into small banks
      // against masonry. All positions stay inside the owning floor tile.
      const loose = Math.floor(2 + random() * 5)
      for (let i = 0; i < loose; i++) drop(p.x + randomBetween(-1.92, 1.92), p.z + randomBetween(-1.92, 1.92))
      for (const [dx, dz] of directions) {
        if (!maze.walls[tile + dx + dz * SIZE]) continue
        const along = randomBetween(-1.33, 1.33)
        const bank = Math.floor(random() * 12)
        for (let j = 0; j < bank; j++) {
          const u = along + randomBetween(-0.62, 0.62),
            r = CELL * 0.5 - 0.19 - random() ** 2 * 0.94
          const leaf = drop(p.x + dx * r + dz * u, p.z + dz * r - dx * u)
          if (j === 0 && bank >= 7) {
            this.canopy.push({
              leaf,
              x: leaf.x,
              z: leaf.z,
              dx: -dx,
              dz: -dz,
              next: randomBetween(0, 22),
              interval: randomBetween(13, 31),
            })
          }
        }
        if (random() > 0.52) continue
        const x = p.x + dx * (CELL * 0.5 - 0.15) + dz * along
        const z = p.z + dz * (CELL * 0.5 - 0.15) - dx * along
        const facing = Math.atan2(-dx, -dz)
        const spread = 3 + Math.floor(random() * 4)
        for (let j = 0; j < spread; j++) {
          const u = j / (spread - 1) - 0.5
          this.ferns.push({
            x,
            y: 0.005,
            z,
            yaw: facing + 2.16 * u + randomBetween(-0.14, 0.14),
            size: randomBetween(0.32, 0.7) * (1 - 0.49 * Math.abs(u)),
            tilt: randomBetween(-0.32, 0.46),
            tint: fronds[Math.floor(random() * fronds.length)],
          })
        }
      }
    }
  }

  resetFilm(time: number) {
    const layout = new LeafBed(this.maze, this.seed)
    this.moving.clear()
    this.cuts.length=0
    this.leaves.length = 0
    this.leaves.push(...layout.leaves)
    this.canopy = layout.canopy
    for (const item of this.canopy) {
      if (item.next < time) item.next += item.interval * Math.ceil((time - item.next) / item.interval)
    }
  }

  /** The travelling front arrives in the same angular order as blade
   * contacts. Reuse loose litter rather than spawning decorative copies. */
  cut(slash: GameEvent, reach: number, time: number, viewer: Vec2, eye: Vec2) {
    const yaw = slash.yaw ?? 0, side = slash.side ?? 1
    const sn = Math.sin(yaw), cs = Math.cos(yaw)
    const sector = Math.cos(ASSASSIN_ARC / 2)
    if (!hasLineOfSight(this.maze, viewer, slash) || !hasLineOfSight(this.maze, eye, slash)) return
    for (const leaf of this.leaves) {
      if (this.cuts.length >= 48) break
      const dx = leaf.x - slash.x, dz = leaf.z - slash.z
      const d2 = dx * dx + dz * dz
      if (d2 > reach * reach || d2 < .16 || this.moving.has(leaf) || time - leaf.landed < .24) continue
      const d = Math.sqrt(d2)
      if (dx * sn + dz * cs < sector * d || !hasLineOfSight(this.maze, slash, leaf)) continue
      if (!hasLineOfSight(this.maze, viewer, leaf) || !hasLineOfSight(this.maze, eye, leaf)) continue
      const force = (1.16 - .59 * d / reach) * (.86 + leaf.size)
      this.cuts.push({
        leaf, due: time + contactDelay(slash, yaw, side, leaf) + .021,
        x: force * (dx * 1.63 - side * dz * 2.18) / d,
        z: force * (dz * 1.63 + side * dx * 2.18) / d,
        spin: side * (7 + leaf.kind) * force,
        lift: (1.72 + leaf.size) * force,
      })
    }
  }

  step(actors: Actor[], time: number) {
    const player = actors[0]
    let pending = 0
    for (const gust of this.cuts) {
      if (time < gust.due) {
        this.cuts[pending++] = gust
        continue
      }
      const { leaf } = gust
      if (this.moving.has(leaf)) continue
      leaf.velocity.x = gust.x
      leaf.velocity.z = gust.z
      leaf.velocity.y = gust.lift
      leaf.spin = gust.spin
      this.moving.add(leaf)
    }
    this.cuts.length = pending
    // Release a few leaves from the parapet. A leaf is never recycled
    // while near the viewer or still in flight. The pool stays bounded.
    for (const source of this.canopy) {
      if (time < source.next) continue
      source.next += source.interval
      const { leaf, x, z, dx, dz } = source
      if (this.moving.has(leaf) || distanceSq(player, leaf) < 12 * 12) continue
      leaf.x = x
      leaf.z = z
      leaf.y = 3.76
      leaf.velocity.x = dx * 0.83
      leaf.velocity.z = dz * 0.83
      leaf.velocity.y = -0.34
      leaf.spin = 3.2 * Math.sin(x + z)
      this.moving.add(leaf)
    }
    this.candidates.length = 0
    for (const a of actors) {
      if (!a.hp || a.vx * a.vx + a.vz * a.vz < 6.25) continue
      // Never use moving debris as a locator for a hidden runner.
      if (a !== player && (distanceSq(player, a) > VISION * VISION || !hasLineOfSight(this.maze, player, a)))
        continue
      this.candidates.push(a)
    }
    if (this.candidates.length)
      for (const leaf of this.leaves) {
        if (this.moving.has(leaf) || time - leaf.landed < 0.55 || distanceSq(leaf, player) > reach2) continue
        for (const a of this.candidates) {
          const dx = leaf.x - a.x,
            dz = leaf.z - a.z
          const radius = a.radius + 0.29
          const d2 = dx * dx + dz * dz
          if (d2 >= radius * radius || dx * a.vx + dz * a.vz < -0.44) continue
          if (!hasLineOfSight(this.maze, leaf, a)) continue
          const impulse =
            clamp(Math.hypot(a.vx, a.vz) * 0.14, 0.3, 1.32) * (1 - (0.63 * d2) / (radius * radius))
          const inv = 1 / Math.max(0.1, Math.sqrt(d2))
          const side = dz * a.vx >= dx * a.vz ? 1 : -1
          leaf.velocity.x = (1.26 * dx * inv + 0.125 * a.vx) * impulse
          leaf.velocity.z = (1.26 * dz * inv + 0.125 * a.vz) * impulse
          leaf.velocity.y = (1.15 + leaf.size * 3.7) * impulse
          leaf.spin = side * impulse * (6 + leaf.kind)
          this.moving.add(leaf)
          break
        }
      }
    const wind = windAt(time)
    for (const leaf of this.moving) {
      const vel = leaf.velocity
      leaf.previous.x = leaf.x
      leaf.previous.y = leaf.y
      leaf.previous.z = leaf.z
      if (leaf.y > 0.14) {
        // Alternating lift as the leaf rolls exposes its two faces to air.
        const flutter = 4.6 * Math.sin(leaf.tumble * 0.7 + leaf.yaw) * STEP
        vel.x += flutter * Math.sin(leaf.yaw) + .87 * wind.x * STEP
        vel.z += flutter * Math.cos(leaf.yaw) + .87 * wind.z * STEP
      }
      const delta = { x: vel.x * STEP, z: vel.z * STEP }
      const p = moveCircle(this.maze, leaf, delta, leaf.size * 0.72)
      if (Math.abs(p.x - leaf.x - delta.x) > 1e-5) vel.x *= -0.21
      if (Math.abs(p.z - leaf.z - delta.z) > 1e-5) vel.z *= -0.21
      leaf.x = p.x
      leaf.z = p.z
      leaf.y += vel.y * STEP
      vel.y += (-9.8 - vel.y * Math.abs(vel.y) * (vel.y > 0 ? 1.45 : 3.7)) * STEP
      vel.x *= 0.961
      vel.z *= 0.961
      leaf.yaw += leaf.spin * STEP
      leaf.spin *= 0.977
      leaf.tumble += STEP * (7 + Math.abs(leaf.spin))
      if (leaf.y <= leaf.base && vel.y < 0) {
        leaf.y = leaf.base
        leaf.tumble = leaf.spin = 0
        leaf.landed = time
        Object.assign(leaf.velocity, { x: 0, y: 0, z: 0 })
        Object.assign(leaf.previous, { x: leaf.x, y: leaf.base, z: leaf.z })
        this.moving.delete(leaf)
      }
    }
  }
}

export class GroundCover extends LeafBed {
  private readonly blades: Batch<ShaderMaterial>
  private readonly litter: Batch<ShaderMaterial>
  private readonly point = new Vector3()
  private readonly rotation = new Quaternion()

  constructor(scene: Scene, light: Lighting, maze: Maze, seed: number) {
    super(maze, seed)
    const material = light.surface('foliage')
    this.blades = new Batch(foliageMesh(scene, true), material, 320)
    this.litter = new Batch(foliageMesh(scene, false), material, 640)
    this.blades.slot = 5
    light.cast(this.blades.mesh)
    light.cast(this.litter.mesh)
  }

  render(view: Vec2, alpha: number) {
    for (const f of this.ferns) {
      const d2 = distanceSq(view, f)
      if (d2 >= reach2) continue
      const size = f.size * clamp((reach2 - d2) / 160, 0.001, 1)
      Quaternion.RotationYawPitchRollToRef(f.yaw, f.tilt, 0.08 * Math.cos(f.yaw * 3), this.rotation)
      this.blades.add(f, 0.64 * size, size, size, f.tint, this.rotation)
    }
    for (const leaf of this.leaves) {
      const d2 = distanceSq(view, leaf)
      if (d2 >= 18 * 18) continue
      const size = leaf.size * clamp((18 * 18 - d2) / 146, 0.001, 1)
      const last = leaf.previous
      this.point.set(
        last.x + (leaf.x - last.x) * alpha,
        last.y + (leaf.y - last.y) * alpha,
        last.z + (leaf.z - last.z) * alpha,
      )
      const amplitude = clamp((this.point.y - leaf.base) / size, 0, 1.3)
      Quaternion.RotationYawPitchRollToRef(
        leaf.yaw,
        Math.sin(leaf.tumble) * amplitude,
        Math.sin(leaf.tumble * 0.67) * 0.62 * amplitude,
        this.rotation,
      )
      this.litter.slot = 2 + leaf.kind
      this.litter.add(this.point, size, size, size, colours[leaf.kind], this.rotation)
    }
    this.blades.flush()
    this.litter.flush()
  }
}

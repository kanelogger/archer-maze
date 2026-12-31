import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import type { Scene } from '@babylonjs/core/scene'
import { ASSASSIN_ARC, CELL, SIZE, STEP, VISION } from '../config/balance'
import { hasLineOfSight, moveCircle } from '../core/collision'
import { visibleFaces } from '../core/Courtyard'
import { stepIndex, stepLength, stepTicks } from '../core/Footing'
import { cell, center } from '../core/maze'
import { weatherAt, windAt } from '../core/Weather'
import { wetnessAt } from '../core/StoneSurface'
import { contactDelay } from '../core/slashTiming'
import { clamp, distanceSq, rng } from '../core/math'
import type { Actor, GameEvent, Maze, Rng, Vec2, Vec3 } from '../core/types'
import { Batch } from './Batch'
import type { Fountains } from './Fountains'
import type { Lighting } from './Lighting'
import { windrow } from './Stonework'

const turn = 2 * Math.PI
const reach2 = (VISION + 3) ** 2
type Water = Pick<Fountains, 'outlets' | 'depth'>
const colours = [0xdcbda2, 0xd6bda4, 0xcddba7]
const litter = [0x806759, 0x746968, 0xae8e75, 0xbaa586, 0xafa493, 0xe5ce92]
const fronds = [0xb7d5a0, 0xcce3b5, 0xaac29d, 0xd0dcaa]
const directions = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

interface Leaf extends Vec3 {
  id: number
  previous: Vec3
  size: number
  yaw: number
  spin: number
  kind: number
  tint: number
  base: number
  velocity: Vec3
  landed: number
  tumble: number
}

interface Fern extends Vec3 {
  id: number
  size: number
  yaw: number
  tint: number
  tilt: number
  bend: number
  previous: number
  speed: number
  twist: number
  swept: number
}

function foliageMesh(scene: Scene, fern: boolean) {
  // Fold both halves about the central vein. The fern grows out of the
  // first row and bends under its own weight. Fallen leaves pivot in the middle.
  const columns = fern ? 4 : 2,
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

function fallen(x: number, z: number, size: number, base: number, kind: number, yaw: number, tint = colours[kind]): Leaf {
  return {
    id: 0, x, y: base, z, size, base, kind, tint, yaw, spin: 0, tumble: 0,
    previous: { x, y: base, z },
    velocity: { x: 0, y: 0, z: 0 },
    landed: -1,
  }
}

/** Independent scenery particles, always driven by fixed simulation steps.
 * No access to the gameplay RNG, scores, motion inputs or projectile pool. */
export class LeafBed {
  readonly leaves: Leaf[] = []
  readonly ferns: Fern[] = []
  private moving = new Set<Leaf>()
  private bent = new Set<Fern>()
  private displaced = new Set<Leaf>()
  private touched = new Set<Fern>()
  private readonly initial: Float64Array
  private readonly basins = new Map<number, Set<Leaf>>()
  private wake = new Float32Array(8)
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
    private readonly water?: Water,
  ) {
    const random = rng(seed ^ 0x35cfae)
    const randomBetween = (a: number, b: number) => a + (b - a) * random()
    for (const tile of maze.open) {
      const p = center(tile)
      const drop = (x: number, z: number) => {
        const size = randomBetween(0.106, 0.235),
          base = randomBetween(0.005, 0.013)
        const kind = Math.floor(random() * 3)
        const leaf = fallen(x, z, size, base, kind, turn * random())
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
            id: this.ferns.length,
            x,
            y: 0.005,
            z,
            yaw: facing + 2.16 * u + randomBetween(-0.14, 0.14),
            size: randomBetween(0.32, 0.7) * (1 - 0.49 * Math.abs(u)),
            tilt: randomBetween(-0.32, 0.46),
            tint: fronds[Math.floor(random() * fronds.length)],
            bend: 0, previous: 0, speed: 0, twist: 0, swept: -1,
          })
        }
      }
    }
    this.accumulate()
    if (water) for (const { sector } of water.outlets) this.basins.set(sector, new Set())
    // Immutable layout shared by every seek. A replay reuses the same
    // particles, fern roots and canopy sources, including their object IDs.
    this.initial = new Float64Array(this.leaves.length * 4 + this.canopy.length)
    for (let i = 0; i < this.leaves.length; i++) {
      const leaf = this.leaves[i]
      leaf.id = i
      this.nearBasin(leaf)
      this.initial[4 * i] = leaf.x
      this.initial[4 * i + 1] = leaf.z
      this.initial[4 * i + 2] = leaf.base
      this.initial[4 * i + 3] = leaf.yaw
    }
    for (let i = 0; i < this.canopy.length; i++) this.initial[this.leaves.length * 4 + i] = this.canopy[i].next
  }

  private accumulate() {
    // A compact hump of older damp leaves breaks into strays on the
    // paving. The greyest layer collects in the same basins as rainwater.
    const drop = (p: Vec2, random: Rng, height: number) => {
      const wet = wetnessAt(p.x, p.z, 0.71)
      const top = random() * height * (1 - 0.53 * wet)
      const kind = random() < 0.46 ? 0 : random() < 0.76 ? 1 : 2
      const dye = clamp(Math.floor(5 * random() + top - 1.71 * wet), 0, litter.length - 1)
      const base = 0.005 + 0.006 * random() + top * 0.027
      this.leaves.push(fallen(p.x, p.z, 0.094 + 0.137 * random(), base, kind, turn * random(), litter[dye]))
    }
    for (const f of visibleFaces(this.maze)) {
      const drift = windrow(this.maze, f, this.seed)
      if (!drift) continue
      const { u, side, length, breadth, key } = drift
      const random = rng(key ^ 0xed8c92)
      const count = Math.floor(8 + 13 * length * breadth + 8 * random())
      for (let j = 0; j < count; j++) {
        const t = 1.17 * random() ** 1.76 - 0.17
        const x = clamp(u - side * t * length, -2.05, 2.05)
        const r = random() ** 1.41
        const depth = 0.185 + breadth * (r + 0.45 * t * t)
        drop(f.point(x, 0, depth), random, (1 - r) * (1 - Math.abs(t)))
      }
    }
    // Fragments of three eddies caught at the outside of the dial. Keep
    // the engraved register visible and let a bell's crest scatter them.
    for (const tile of this.maze.plazas) {
      const p = center(tile)
      const random = rng(this.seed ^ Math.imul(tile, 0x93add1))
      const start = turn * random()
      for (let i = 0; i < 3; i++) {
        const angle = start + (i * turn) / 3 + 0.76 * random()
        const radius = 4.06 + random() * 0.94
        const count = 9 + Math.floor(10 * random())
        for (let j = 0; j < count; j++) {
          const t = random() ** 1.55
          const a = angle + 0.72 * t
          const r = radius + 0.58 * (random() - 0.5) + 0.59 * t * t
          drop({ x: p.x + r * Math.cos(a), z: p.z + r * Math.sin(a) }, random, 0)
        }
      }
    }
  }

  private launch(leaf: Leaf) {
    this.moving.add(leaf)
    this.displaced.add(leaf)
  }

  private depth(at: Vec2, wet: number) {
    return this.water ? this.water.depth(at, wet) : wetnessAt(at.x, at.z, wet)
  }

  // The whole flow stays in its outlet's cell. A displaced leaf can
  // enter a new pool only when it lands or is restored from film.
  private nearBasin(l: Leaf) {
    this.basins.get(cell(l))?.add(l)
  }

  private wash(time: number) {
    if (!this.water) return
    const wet = weatherAt(time).wet
    for (const { pool, axis, sector } of this.water.outlets) {
      const rate = STEP * (.114 + .157 * wet + .037 * Math.sin(11 * time + sector))
      const leaves = this.basins.get(sector)!
      for (const l of leaves) {
        if (cell(l) !== sector) {
          leaves.delete(l)
          continue
        }
        const x = l.x - pool.x, z = l.z - pool.z
        const d2 = x * x + z * z
        if (d2 > .64 ** 2 || this.moving.has(l)) continue
        // A broad leaf travels further across a flooded joint. Smaller
        // leaves lodge on the higher setts. Both stay within boot reach.
        const rim = .375 + .56 * l.size + .126 * wetnessAt(l.x, l.z, wet)
        if (d2 >= rim * rim) continue
        const force = rate * Math.sqrt(1 - d2 / (rim * rim)) * (1.18 - 1.63 * l.size)
        const inv = 1 / Math.max(.059, Math.sqrt(d2))
        const delta = { x: (x * inv + .43 * axis.x) * force, z: (z * inv + .43 * axis.z) * force }
        const p = moveCircle(this.maze, l, delta, l.size * .72)
        const dx = p.x - l.x, dz = p.z - l.z
        if (dx * dx + dz * dz < 1e-11) continue
        this.displaced.add(l)
        l.x = l.previous.x = p.x
        l.z = l.previous.z = p.z
        if (l.base > .013) l.y = l.previous.y = l.base = .005 + .028 * l.size
        l.yaw += (dx * axis.z - dz * axis.x) * 2.41
      }
    }
  }

  /** Sparse keyframe. Five doubles for each displaced leaf, ten more
   * while in flight. A negative ID marks a moving leaf or bending fern.
   * Use the same precision as live flight so that the very next step
   * can cross a wall, ground or delayed impulse at exactly the same time. */
  capture() {
    const state = new Float64Array(3 + this.canopy.length + 5 * this.displaced.size + 10 * this.moving.size +
      6 * this.touched.size + 6 * this.cuts.length)
    let k = 0
    state[k++] = this.displaced.size
    state[k++] = this.touched.size
    state[k++] = this.cuts.length
    for (const source of this.canopy) state[k++] = source.next
    for (const l of this.displaced) {
      const moving = this.moving.has(l)
      state[k++] = moving ? -1 - l.id : l.id
      state[k++] = l.x
      state[k++] = l.z
      state[k++] = l.yaw
      state[k++] = l.landed
      if (!moving) continue
      state[k++] = l.base
      state[k++] = l.y
      state[k++] = l.spin
      state[k++] = l.tumble
      state[k++] = l.previous.x
      state[k++] = l.previous.y
      state[k++] = l.previous.z
      state[k++] = l.velocity.x
      state[k++] = l.velocity.y
      state[k++] = l.velocity.z
    }
    for (const f of this.touched) {
      state[k++] = this.bent.has(f) ? -1 - f.id : f.id
      state[k++] = f.bend
      state[k++] = f.previous
      state[k++] = f.speed
      state[k++] = f.twist
      state[k++] = f.swept
    }
    for (const cut of this.cuts) {
      state[k++] = cut.leaf.id
      state[k++] = cut.due
      state[k++] = cut.x
      state[k++] = cut.z
      state[k++] = cut.spin
      state[k++] = cut.lift
    }
    return state
  }

  resetFilm(time: number, state?: Float64Array) {
    // Undo only the changes made by the previous playback before applying
    // the new snapshot. Never retain references into the live scene.
    for (const l of this.displaced) {
      const k = l.id * 4
      l.x = l.previous.x = this.initial[k]
      l.z = l.previous.z = this.initial[k + 1]
      l.y = l.previous.y = l.base = this.initial[k + 2]
      l.yaw = this.initial[k + 3]
      l.velocity.x = l.velocity.y = l.velocity.z = l.spin = l.tumble = 0
      l.landed = -1
      this.nearBasin(l)
    }
    for (const f of this.touched) {
      f.bend = f.previous = f.speed = f.twist = 0
      f.swept = -1
    }
    this.moving.clear()
    this.bent.clear()
    this.displaced.clear()
    this.touched.clear()
    this.cuts.length = 0
    if (!state) {
      for (let i = 0; i < this.canopy.length; i++) {
        const item = this.canopy[i]
        item.next = this.initial[4 * this.leaves.length + i]
        if (item.next < time) item.next += item.interval * Math.ceil((time - item.next) / item.interval)
      }
      return
    }
    let k = 3
    for (const source of this.canopy) source.next = state[k++]
    for (let i = 0; i < state[0]; i++) {
      const id = state[k++]
      const l = this.leaves[id < 0 ? -id - 1 : id]
      this.displaced.add(l)
      l.x = state[k++]
      l.z = state[k++]
      l.yaw = state[k++]
      l.landed = state[k++]
      if (id >= 0) {
        if (l.base > .013) l.base = .005 + .028 * l.size
        l.previous.x = l.x
        l.previous.z = l.z
        l.previous.y = l.y = l.base
        this.nearBasin(l)
        continue
      }
      this.moving.add(l)
      l.base = state[k++]
      l.y = state[k++]
      l.spin = state[k++]
      l.tumble = state[k++]
      l.previous.x = state[k++]
      l.previous.y = state[k++]
      l.previous.z = state[k++]
      l.velocity.x = state[k++]
      l.velocity.y = state[k++]
      l.velocity.z = state[k++]
    }
    for (let i = 0; i < state[1]; i++) {
      const id = state[k++]
      const f = this.ferns[id < 0 ? -id - 1 : id]
      this.touched.add(f)
      f.bend = state[k++]
      f.previous = state[k++]
      f.speed = state[k++]
      f.twist = state[k++]
      f.swept = state[k++]
      if (id < 0) this.bent.add(f)
    }
    for (let i = 0; i < state[2]; i++) {
      this.cuts.push({
        leaf: this.leaves[state[k++]], due: state[k++], x: state[k++], z: state[k++],
        spin: state[k++], lift: state[k++],
      })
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

  /** Impact pushes loose litter away from the loaded sole. Water adds
   * mass, so a soaked leaf slides and rolls with substantially less lift. */
  land(a: Actor, boot: Vec2, impact: number, wet: number, time: number, viewer: Vec2) {
    if (!a.hp || a.y > 0 || impact <= 0 || distanceSq(viewer, boot) > reach2 ||
        !hasLineOfSight(this.maze, viewer, boot)) return
    const reach = .49 + .36 * impact * Math.sqrt(a.scale)
    this.brush(a, boot, reach, impact, time)
    for (const leaf of this.leaves) {
      const dx = leaf.x - boot.x, dz = leaf.z - boot.z
      const d2 = dx * dx + dz * dz
      if (d2 > reach * reach || this.moving.has(leaf) || time - leaf.landed < .31) continue
      if (!hasLineOfSight(this.maze, leaf, boot) || !hasLineOfSight(this.maze, viewer, leaf)) continue
      const d = Math.max(.072, Math.sqrt(d2))
      const depth = this.depth(leaf, wet)
      const impulse = impact * (1 - .81 * d / reach) * (.87 + leaf.size)
      const push = impulse * (1 - .25 * depth)
      leaf.velocity.x = (dx * 2.21 / d + a.vx * .102) * push
      leaf.velocity.z = (dz * 2.21 / d + a.vz * .102) * push
      leaf.velocity.y = (1.67 + 3.2 * leaf.size) * impulse * (1 - .62 * depth)
      leaf.spin = (leaf.kind === 1 ? -9 : 8) * push
      this.launch(leaf)
    }
  }

  /** The shoe strikes the wall above the bank. The wash falls off
   * steeply with height. A low pivot can redirect leaves already lifted
   * by the incoming dash, leaving a displaced trail on the wet side. */
  kick(e: GameEvent, time: number, viewer: Vec2, eye: Vec2) {
    const hit = e.hit
    if (e.type !== 'kick' || !hit || e.yaw === undefined || distanceSq(e, viewer) > reach2) return
    if (!hasLineOfSight(this.maze, viewer, e) || !hasLineOfSight(this.maze, eye, e)) return
    const load = 1 / (1 + (hit.y / .598) ** 4)
    const gap = Math.hypot(e.x - hit.x, e.z - hit.z)
    if (gap < .01 || load < .016) return
    const nx = (e.x - hit.x) / gap, nz = (e.z - hit.z) / gap
    const tx = Math.sin(e.yaw), tz = Math.cos(e.yaw)
    const radius = .66 + .89 * Math.sqrt(load)
    this.brush({ vx: nx - tx, vz: nz - tz }, e, radius, 1.27 * load, time, viewer, eye)
    const wet = weatherAt(time).wet
    for (const l of this.leaves) {
      const dx = l.x - hit.x, dz = l.z - hit.z
      const d2 = dx * dx + dz * dz
      if (d2 >= radius * radius || l.y > .42 || !hasLineOfSight(this.maze, e, l)) continue
      if (!hasLineOfSight(this.maze, viewer, l) || !hasLineOfSight(this.maze, eye, l)) continue
      const depth = this.depth(l, wet)
      const force = load * (1 - d2 / (radius * radius)) * (.87 + l.size) * (this.moving.has(l) ? .63 : 1)
      const push = force * (1 - .32 * depth)
      const radial = 1.16 / Math.max(.1, Math.sqrt(d2))
      l.velocity.x += (1.72 * nx - .88 * tx + dx * radial) * push
      l.velocity.z += (1.72 * nz - .88 * tz + dz * radial) * push
      l.velocity.y += (2.04 + 3.3 * l.size) * force * (1 - .68 * depth)
      l.spin += (l.kind === 1 ? -11 : 9) * push
      this.launch(l)
    }
  }

  /** A planted frond keeps its root. The load is a single impulse as a
   * runner enters its reach. Short stems settle before the broad blades. */
  private brush(a: Pick<Actor, 'vx' | 'vz'>, from: Vec2, radius: number, force: number, time: number,
    viewer?: Vec2, eye?: Vec2) {
    const speed = Math.max(1, Math.hypot(a.vx, a.vz))
    for (const f of this.ferns) {
      const dx = f.x - from.x, dz = f.z - from.z
      const d2 = dx * dx + dz * dz
      if (d2 > radius * radius || time - f.swept < .34 || !hasLineOfSight(this.maze, from, f)) continue
      if ((viewer && !hasLineOfSight(this.maze, viewer, f)) || (eye && !hasLineOfSight(this.maze, eye, f))) continue
      const impulse = (1 - d2 / (radius * radius)) * force * (.71 + .65 * f.size)
      const x = dx / radius + a.vx / speed, z = dz / radius + a.vz / speed
      f.twist = clamp(Math.cos(f.yaw) * x - Math.sin(f.yaw) * z, -1, 1)
      f.speed = Math.min(10, f.speed + 10.4 * impulse)
      f.swept = time
      this.touched.add(f)
      this.bent.add(f)
    }
  }

  // The returning crest lifts the leaves already lying on its path.
  // Distances and launch times use the same front as the projectile sweep.
  crest(centre: Vec2, start: number, radius: number, duration: number) {
    const wet = weatherAt(start).wet
    for (const leaf of this.leaves) {
      const d2=distanceSq(centre,leaf)
      if (d2>radius**2 || d2<.01 || this.moving.has(leaf)) continue
      if (this.cuts.length>=48) break
      const d=Math.sqrt(d2)
      const impulse=(1-.45*d/radius)*(1-.48*this.depth(leaf,wet))
      this.cuts.push({ leaf,due:start+duration*d/radius,
        x:(leaf.x-centre.x)*impulse*3.4/d,z:(leaf.z-centre.z)*impulse*3.4/d,
        spin:impulse*(leaf.kind%2?-10:12),lift:impulse*(2.1+leaf.size*3.7) })
    }
  }

  step(actors: Actor[], time: number) {
    const player = actors[0]
    this.wash(time)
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
      this.launch(leaf)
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
      this.launch(leaf)
    }
    this.candidates.length = 0
    let storm = -1
    for (const a of actors) {
      if (!a.hp || a.y > 0 || a.vx * a.vx + a.vz * a.vz < 6.25) continue
      // Never use moving debris as a locator for a hidden runner.
      if (a !== player && (distanceSq(player, a) > VISION * VISION || !hasLineOfSight(this.maze, player, a)))
        continue
      this.candidates.push(a)
      this.wake[a.id] = 0
      if (stepIndex(a) >= 0) {
        const force = clamp(Math.hypot(a.vx, a.vz) * STEP * stepTicks / stepLength, 0, 1.24)
        this.wake[a.id] = force
        if (storm < 0) storm = weatherAt(time).wet
        this.brush(a, a, a.radius + .94 * force, force, time)
      }
    }
    for (const f of this.bent) {
      f.previous = f.bend
      f.speed = .856 * (f.speed - (276 - f.size * 185) * f.bend * STEP)
      f.bend += f.speed * STEP
      if (Math.abs(f.bend) < .002 && Math.abs(f.speed) < .017) {
        f.bend = f.previous = f.speed = 0
        this.bent.delete(f)
      }
    }
    const px = player.x, pz = player.z
    if (this.candidates.length)
      for (let i = 0; i < this.leaves.length; i++) {
        const leaf = this.leaves[i]
        const lx = px - leaf.x, lz = pz - leaf.z
        if (lx * lx + lz * lz > reach2 || time - leaf.landed < 0.55 || this.moving.has(leaf)) continue
        for (const a of this.candidates) {
          const dx = leaf.x - a.x,
            dz = leaf.z - a.z
          const wake = this.wake[a.id]
          const radius = a.radius + 0.29 + .51 * wake
          const d2 = dx * dx + dz * dz
          if (d2 >= radius * radius || dx * a.vx + dz * a.vz < -0.44) continue
          if (!hasLineOfSight(this.maze, leaf, a)) continue
          const wet = wake ? this.depth(leaf, storm) : 0
          const impulse = clamp(Math.hypot(a.vx, a.vz) * 0.14, 0.3, 1.32 + .34 * wake) *
            (1 - (0.63 * d2) / (radius * radius))
          const inv = 1 / Math.max(0.1, Math.sqrt(d2))
          const side = dz * a.vx >= dx * a.vz ? 1 : -1
          const outward = (1.26 + .89 * wake) * inv
          leaf.velocity.x = (outward * dx + 0.125 * a.vx) * impulse
          leaf.velocity.z = (outward * dz + 0.125 * a.vz) * impulse
          leaf.velocity.y = (1.15 + leaf.size * 3.7 + .59 * wake) * impulse * (1 - .55 * wet)
          leaf.spin = side * impulse * (6 + leaf.kind)
          this.launch(leaf)
          break
        }
      }
    const wind = windAt(time)
    for (const leaf of this.moving) {
      const vel = leaf.velocity
      // A displaced upper layer must settle back on stone, even after
      // scattering far from the original bank.
      if (leaf.base > 0.013) leaf.base = 0.005 + 0.028 * leaf.size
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
        this.nearBasin(leaf)
      }
    }
  }
}

export class GroundCover extends LeafBed {
  private readonly blades: Batch<ShaderMaterial>
  private readonly litter: Batch<ShaderMaterial>
  private readonly point = new Vector3()
  private readonly rotation = new Quaternion()

  constructor(scene: Scene, light: Lighting, maze: Maze, seed: number, water?: Water) {
    super(maze, seed, water)
    const material = light.surface('foliage')
    this.blades = new Batch(foliageMesh(scene, true), material, 320)
    this.litter = new Batch(foliageMesh(scene, false), material, 1024)
    this.blades.slot = 5
    light.cast(this.blades.mesh)
    light.cast(this.litter.mesh)
  }

  render(view: Vec2, alpha: number) {
    // Keep the hot radius checks local. Unlike the general distance
    // helper, each loop reads a single shape across thousands of items.
    const px = view.x, pz = view.z
    for (let i = 0; i < this.ferns.length; i++) {
      const f = this.ferns[i]
      const x = f.x - px, z = f.z - pz
      const d2 = x * x + z * z
      if (d2 >= reach2) continue
      const size = f.size * clamp((reach2 - d2) / 160, 0.001, 1)
      const bend = f.previous + (f.bend - f.previous) * alpha
      Quaternion.RotationYawPitchRollToRef(
        f.yaw + f.twist * bend, Math.min(.64, f.tilt + bend), .08 * Math.cos(f.yaw * 3) - .36 * f.twist * bend,
        this.rotation,
      )
      this.blades.add(f, 0.64 * size, size, size, f.tint, this.rotation)
    }
    for (let i = 0; i < this.leaves.length; i++) {
      const leaf = this.leaves[i]
      const x = leaf.x - px, z = leaf.z - pz
      const d2 = x * x + z * z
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
        Math.sin(leaf.tumble * 0.67) * 0.62 * amplitude + Math.max(0, leaf.base - 0.013) * 13,
        this.rotation,
      )
      this.litter.slot = 2 + leaf.kind
      this.litter.add(this.point, size, size, size, leaf.tint, this.rotation)
    }
    this.blades.flush()
    this.litter.flush()
  }
}

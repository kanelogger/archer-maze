import { SIZE, WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight, wallFraction } from '../core/collision'
import { clamp } from '../core/math'
import { fieldSize as size, samplesPerTile, sampleStep, stoneBed } from '../core/StoneSurface'
import type { Maze, Vec3 } from '../core/types'

// The low-frequency light transport is fixed for a given maze. Bake colour-
// independent weights, so a passing cloud can vary the moon without dimming
// the oil lamps. An empty cell admits light, solid stone never carries it
// from one corridor to the next. The dynamic direct pass remains independent.
const rays = Array.from({ length: 8 }, (_, i) => {
  const a = ((i + .5) * Math.PI) / 4
  return { x: 15 * Math.sin(a), z: 15 * Math.cos(a) }
})
const encode = (x: number) => Math.round(255 * clamp(x, 0, 1))

export function lightField(maze: Maze, lamps: readonly Vec3[], moon: Vec3) {
  const field = new Uint8Array(size * size * 4)
  const bed = stoneBed()
  const warm = new Float32Array(bed.length)
  const cool = new Float32Array(bed.length)
  const samples = new Uint16Array(bed.length)
  const p = { x: 0, z: 0 }
  let count = 0
  const reach = WALL_HEIGHT / moon.y
  for (let i = 0; i < bed.length; i++) {
    field[i * 4 + 3] = bed[i]
    const x = i % size, z = Math.floor(i / size)
    if (!x || !z || x === size - 1 || z === size - 1) continue
    if (maze.walls[Math.floor(z / samplesPerTile) * SIZE + Math.floor(x / samplesPerTile)]) continue
    samples[count++] = i
    p.x = (x + .5) * sampleStep
    p.z = (z + .5) * sampleStep
    // Integrate the cosine-weighted sky aperture analytically in elevation.
    // A grazing horizon hides less irradiance than a parapet overhead.
    let opening = 0
    for (const ray of rays) {
      const t = Math.min(1, wallFraction(maze, p, ray.x, ray.z))
      const d2 = t * t * 225
      opening += d2 / (d2 + (WALL_HEIGHT - .9) ** 2)
    }
    field[i * 4] = encode(opening / rays.length)
    const path = wallFraction(maze, p, moon.x * reach, moon.z * reach)
    cool[i] = Math.min(path * path, 1)
  }
  // Inject irradiance from the actual fixtures only where the source is
  // visible. The softened return from nearby walls extends past the active
  // point-light budget, including at the next bend in the lane.
  for (const lamp of lamps) {
    const col = Math.floor(lamp.x / sampleStep), row = Math.floor(lamp.z / sampleStep)
    for (let z = Math.max(0, row - 11); z <= Math.min(size - 1, row + 11); z++) {
      p.z = (z + .5) * sampleStep
      for (let x = Math.max(0, col - 11); x <= Math.min(size - 1, col + 11); x++) {
        const i = z * size + x
        if (!field[i * 4]) continue
        p.x = (x + .5) * sampleStep
        const r2 = (p.x - lamp.x) ** 2 + (p.z - lamp.z) ** 2
        if (r2 < 36 && hasLineOfSight(maze, p, lamp)) {
          warm[i] += 6.4 * (1 - r2 / 36) ** 2 / (5.6 + r2)
        }
      }
    }
  }
  // Short-range diffuse exchange on the ground plane. At solid borders
  // some flux is returned by the stone, the rest is absorbed.
  let scratch: Float32Array = new Float32Array(bed.length)
  function diffuse(values: Float32Array, channel: number) {
    for (let pass = 0; pass < 8; pass++) {
      for (let k = 0; k < count; k++) {
        const i = samples[k]
        const sum = values[i - 1] + values[i + 1] + values[i - size] + values[i + size]
        scratch[i] = .28 * values[i] + .18 * sum
      }
      const previous = values
      values = scratch
      scratch = previous
    }
    for (let k = 0; k < count; k++) {
      const i = samples[k]
      field[i * 4 + channel] = encode(values[i])
    }
  }
  diffuse(cool, 1)
  diffuse(warm, 2)
  return field
}

import { SIZE, WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight, wallFraction } from '../core/collision'
import { clamp } from '../core/math'
import { fieldSize as size, samplesPerTile, sampleStep, stoneBed } from '../core/StoneSurface'
import type { Maze, Vec3 } from '../core/types'

// The sky openings and ground remain fixed for a given maze. Bake colour-
// independent weights, so a passing cloud can vary the moon without dimming
// the oil lamps. An empty cell admits light, solid stone never carries it
// from one corridor to the next. The dynamic direct pass remains independent.
const rays = Array.from({ length: 8 }, (_, i) => {
  const a = ((i + .5) * Math.PI) / 4
  const dx = Math.sin(a), dz = Math.cos(a)
  return { x: 15 * dx, z: 15 * dz, dx, dz }
})
const encode = (x: number) => Math.round(255 * clamp(x, 0, 1))
const lobe = rays.reduce((sum, ray) => sum + Math.max(0, ray.dx), 0)

// Integrate cos(elevation)^2 above the skyline. This is the light reaching
// a *vertical* surface, normalised to a full, unobstructed upper hemisphere.
// Tabulate by squared horizontal aperture. The angular integral is only
// needed at scene construction, and never at fragment frequency.
const sideIntegral = Float32Array.from({length: 1025}, (_, i) => {
  const f = i / 1024
  return 2 * (Math.asin(Math.sqrt(f)) - Math.sqrt(f * (1 - f))) / Math.PI
})

export function lightField(maze: Maze, lamps: readonly Vec3[], moon: Vec3, sides?: Uint8Array) {
  const field = new Uint8Array(size * size * 4)
  const bed = stoneBed()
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
    let opening = 0, east = 0, west = 0, north = 0, south = 0
    for (const ray of rays) {
      const t = Math.min(1, wallFraction(maze, p, ray.x, ray.z))
      const d2 = t * t * 225
      const f = d2 / (d2 + (WALL_HEIGHT - .9) ** 2)
      opening += f
      if (sides) {
        const w = sideIntegral[Math.round(f * 1024)]
        if (ray.dx > 0) east += ray.dx * w
        else west -= ray.dx * w
        if (ray.dz > 0) north += ray.dz * w
        else south -= ray.dz * w
      }
    }
    if (sides) {
      sides[i * 4] = encode(east / lobe)
      sides[i * 4 + 1] = encode(north / lobe)
      sides[i * 4 + 2] = encode(west / lobe)
      sides[i * 4 + 3] = encode(south / lobe)
    }
    field[i * 4] = encode(opening / rays.length)
    const path = wallFraction(maze, p, moon.x * reach, moon.z * reach)
    cool[i] = Math.min(path * path, 1)
  }
  const open=samples.subarray(0,count)
  diffuse(field,cool,open,1)
  relight(field,maze,lamps,open)
  return field
}

function diffuse(field:Uint8Array,values:Float32Array,samples:Uint16Array,channel:number) {
  const count=samples.length
  // Short-range diffuse exchange on the ground plane. At solid borders
  // some flux is returned by the stone, the rest is absorbed.
  let scratch: Float32Array = new Float32Array(values.length)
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

// A shattered lamp changes only the warm bounce. The expensive skyline,
// all eight angular apertures, the moon and the stone bed stay untouched.
export function relight(field:Uint8Array,maze:Maze,lamps:readonly Vec3[],open?:Uint16Array) {
  if(!open){
    const samples=new Uint16Array(size*size)
    let count=0
    for(let i=0;i<samples.length;i++)if(field[4*i])samples[count++]=i
    open=samples.subarray(0,count)
  }
  const warm=new Float32Array(size*size)
  const p={x:0,z:0}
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
  diffuse(field,warm,open,2)
}

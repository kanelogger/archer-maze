import { afterEach, expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { ARROW_RADIUS, CELL, SIZE, WALL_HEIGHT } from '../config/balance'
import { createMaze, center } from '../core/maze'
import { rng } from '../core/math'
import { buildRuins } from '../scene/Ruins'
import { lampMount } from '../scene/Air'
import type { Lighting } from '../scene/Lighting'

let engine: NullEngine
afterEach(() => engine.dispose())

function courtyard(seed: number) {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const maze = createMaze(rng(seed))
  const walls = maze.walls.slice()
  const mat = new StandardMaterial('unlit', scene)
  const light = {
    surface: () => mat,
    cast() {},
    lamps: [],
    spawn: { ...center(maze.open[0]), yaw: 0 },
  } as unknown as Lighting
  const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
  buildRuins(scene, maze, glow, seed, light)
  expect(maze.walls).toEqual(walls)
  return { scene, walls, lamps: light.lamps }
}

it('aligns each sconce shadow with its mount, wick and four attachment studs', () => {
  const { scene, lamps } = courtyard(3172742380)
  const transforms = (name: string) => (scene.getMeshByName(name) as Mesh).thinInstanceGetWorldMatrices()
  const bases = transforms('lantern oak').filter((m) => m.m[5] > 0.8)
  const glass = transforms('lamps')
  const studs = transforms('lantern brass').filter((m) => Math.abs(m.m[5]) < 0.001)
  const fixtures = scene.getMeshByName('walls')!.getVertexBuffer('fixtures')!.getData() as Float32Array
  const mounted: V[] = []
  transforms('walls').forEach((frame, i) => {
    for (let side = 0; side < 4; side++) {
      const code = fixtures[i * 4 + side]
      if (!code) continue
      const angle = Math.PI * side / 2
      const offset = Math.floor(code / 4096) * 0.001 - CELL / 2
      const depth = CELL / 2 + lampMount.emitterDepth
      const origin = frame.getTranslation()
      mounted.push(new V(
        origin.x + Math.sin(angle) * depth + Math.cos(angle) * offset,
        (code % 4096) * 0.001,
        origin.z + Math.cos(angle) * depth - Math.sin(angle) * offset,
      ))
    }
  })
  expect(mounted).toHaveLength(lamps.length)
  expect(lamps.length).toBeGreaterThan(40)
  expect(bases.length).toBe(lamps.length)
  expect(glass.length).toBe(lamps.length)
  bases.forEach((base, i) => {
    const wick = glass[i].getTranslation(),
      p = base.getTranslation(),
      lamp = lamps[i]
    const normal = new V(base.m[8], 0, base.m[10]).normalize()
    const tangent = new V(normal.z, 0, -normal.x)
    const wall = p.subtract(normal.scale(0.017))
    expect(Math.hypot(base.m[0], base.m[2])).toBeCloseTo(lampMount.width, 5)
    expect(base.m[5]).toBeCloseTo(lampMount.height, 5)
    expect(p.y - lamp.y).toBeCloseTo(lampMount.rise, 4)
    const probe = new V(lamp.x, lamp.y, lamp.z).subtract(wall)
    expect(mounted.some(p => Math.hypot(p.x - lamp.x, p.y - lamp.y, p.z - lamp.z) < 0.00071)).toBe(true)
    expect(V.Dot(probe, normal)).toBeCloseTo(lampMount.emitterDepth, 4)
    expect(V.Dot(probe, tangent)).toBeCloseTo(0, 4)
    expect(V.Dot(wick.subtract(wall), normal)).toBeCloseTo(0.119, 4)
    const pins = studs.filter((m) => {
      const point = m.getTranslation().subtract(p)
      return (
        Math.abs(V.Dot(point, tangent)) < lampMount.width / 2 &&
        Math.abs(point.y) < lampMount.height / 2 &&
        Math.abs(V.Dot(point, normal) - 0.03) < 0.001
      )
    })
    expect(pins).toHaveLength(4)
  })
})

it('keeps one full-height collider-sized box per wall and a single batch of intact, outward-facing stones', () => {
  const { scene, walls } = courtyard(221)
  const solids = (scene.getMeshByName('walls') as Mesh).thinInstanceGetWorldMatrices()
  const blocks = Array.from(walls, (_, i) => i).filter((i) => walls[i])
  expect(solids).toHaveLength(blocks.length)
  for (const [k, m] of solids.entries()) {
    const c = center(blocks[k])
    expect(V.Distance(m.getTranslation(), new V(c.x, WALL_HEIGHT / 2, c.z))).toBeLessThan(0.00001)
    expect(m.m[0]).toBe(CELL)
    expect(m.m[5]).toBeCloseTo(WALL_HEIGHT)
    expect(m.m[10]).toBe(CELL)
  }
  expect(scene.meshes.length).toBe(17)
  const mesh = scene.getMeshByName('masonry')!
  expect(mesh.subMeshes).toHaveLength(1)
  const p = mesh.getVerticesData('position')!,
    idx = mesh.getIndices()!
  for (let i = 0; i < idx.length; i += 3) {
    const a = V.FromArray(p, 3 * idx[i]),
      b = V.FromArray(p, 3 * idx[i + 1]),
      c = V.FromArray(p, 3 * idx[i + 2])
    // Winding matters for both camera culling and the shared shadow pass.
    expect(V.Dot(a, V.Cross(c.subtract(a), b.subtract(a)))).toBeGreaterThan(0)
  }
})

it.each([1, 1937, 2027183178])(
  'keeps carved returns and caps inside projectile clearance on map %i',
  (seed) => {
    const { scene, walls } = courtyard(seed)
    const stone = scene.getMeshByName('masonry') as Mesh
    const positions = stone.getVerticesData('position')!
    const verts: V[] = []
    for (let i = 0; i < positions.length; i += 3) verts.push(V.FromArray(positions, i))
    const point = V.Zero()
    let maxProud = 0
    let high = 0
    let lows = 0
    for (const m of stone.thinInstanceGetWorldMatrices()) {
      const p = m.getTranslation()
      const x = Math.floor(p.x / CELL),
        z = Math.floor(p.z / CELL)
      const owners = []
      for (let i = x - 1; i <= x + 1; i++)
        for (let j = z - 1; j <= z + 1; j++) {
          if (i >= 0 && i < SIZE && j >= 0 && j < SIZE && walls[j * SIZE + i])
            owners.push(center(j * SIZE + i))
        }
      let top = 0
      for (const v of verts) {
        V.TransformCoordinatesToRef(v, m, point)
        top = Math.max(top, point.y)
        let outside = Infinity
        for (const c of owners) {
          const dx = Math.max(0, Math.abs(point.x - c.x) - CELL / 2)
          const dz = Math.max(0, Math.abs(point.z - c.z) - CELL / 2)
          outside = Math.min(outside, dx * dx + dz * dz)
          if (!outside) break
        }
        maxProud = Math.max(maxProud, outside)
      }
      if (top > WALL_HEIGHT + 0.17 && top < WALL_HEIGHT + 0.45) high++
      if (top < WALL_HEIGHT && top > WALL_HEIGHT - 0.1) lows++
    }
    expect(Math.sqrt(maxProud)).toBeLessThan(ARROW_RADIUS)
    expect(high).toBeGreaterThan(30)
    expect(lows).toBeGreaterThan(30)
  },
)

it('splits the moss on return stones into short clumps in one batch', () => {
  const { scene } = courtyard(2027183178)
  const moss = scene.getMeshByName('moss') as Mesh
  expect(moss.subMeshes).toHaveLength(1)
  const colors = moss.getVertexBuffer('instanceColor')!.getData()! as Float32Array
  let pieces = 0,
    widest = 0,
    tallest = 0,
    brightest = 0
  moss.thinInstanceGetWorldMatrices().forEach(({ m }, i) => {
    // Ignore the ground cover and the larger patches on top of the wall.
    if (m[13] <= 0.2 || m[13] >= WALL_HEIGHT - 0.13) return
    pieces++
    widest = Math.max(widest, Math.hypot(m[0], m[1], m[2]))
    tallest = Math.max(tallest, Math.hypot(m[4], m[5], m[6]))
    brightest = Math.max(brightest, colors[4 * i], colors[4 * i + 1], colors[4 * i + 2])
  })
  expect(pieces).toBeGreaterThan(600)
  expect(widest).toBeLessThan(0.17)
  expect(tallest).toBeLessThan(0.042)
  expect(brightest).toBeLessThan(0.31)
})

it('breaks up the outer skyline with varied merlons seated behind the wall face', () => {
  const { scene } = courtyard(3172742380)
  // Same maze as the visual regression capture. Count the complete
  // instanced terrain, not just the triangles in its source meshes.
  const triangles = scene.meshes.reduce(
    (n, mesh) => n + ((mesh as Mesh).thinInstanceCount * mesh.getTotalIndices()) / 3, 0,
  )
  expect(scene.meshes).toHaveLength(17)
  expect(triangles).toBeLessThan(536000)
  const stones = scene.getMeshByName('masonry') as Mesh
  const transforms = stones.thinInstanceGetWorldMatrices()
  const caps = transforms.filter(({ m }) => {
    const inset = CELL - Math.min(m[12], m[14], CELL * SIZE - m[12], CELL * SIZE - m[14])
    return inset > 0.5 && inset < 0.6 && m[13] > WALL_HEIGHT + 0.28
  })
  expect(caps.length).toBeGreaterThan(20)
  const heights = new Set(caps.map(({ m }) => Math.round((m[13] - WALL_HEIGHT) * 10)))
  expect(heights.size).toBeGreaterThan(3)
  const p = stones.getVerticesData('position')!
  for (const frame of caps) {
    for (let i = 0; i < p.length; i += 3) {
      const v = V.TransformCoordinates(V.FromArray(p, i), frame)
      const outside = Math.min(v.x, v.z, CELL * SIZE - v.x, CELL * SIZE - v.z)
      if (outside >= CELL || v.y <= WALL_HEIGHT - 0.1) throw Error('Merlon over the lane')
    }
  }
})

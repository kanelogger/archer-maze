import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { ARROW_RADIUS, CELL, MAX_APEX, WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { GameSimulation } from '../core/GameSimulation'
import { forward } from '../core/math'
import { center } from '../core/maze'
import { buildLandmarks } from '../scene/Landmarks'
import type { Lighting } from '../scene/Lighting'
import { buildRuins, landmarkSites } from '../scene/Ruins'
import { cameraPose } from '../scene/ShoulderCamera'

it('gives each plaza its own wall, visible from the open centre across 256 consecutive seeds', () => {
  for (let seed = 0; seed < 256; seed++) {
    const { actors, maze } = new GameSimulation(seed)
    const sites = landmarkSites(maze, actors[0])
    expect(sites.map((s) => s.plaza)).toEqual([0, 1, 2])
    expect(new Set(sites.map((s) => s.wall)).size).toBe(3)
    for (const { wall, plaza, yaw } of sites) {
      expect(maze.walls[wall]).toBe(1)
      const base = center(wall),
        square = center(maze.plazas[plaza])
      const dx = base.x - square.x,
        dz = base.z - square.z
      const axis = forward(yaw)
      expect(dx * axis.x + dz * axis.z).toBeCloseTo(-2 * CELL)
      expect(Math.abs(dx * axis.z - dz * axis.x)).toBeLessThanOrEqual(CELL + 1e-6)
      const look = { ...actors[0], ...square, yaw: Math.atan2(dx, dz), pitch: 0.09 }
      const eye = cameraPose(maze, look, Infinity, 0)
      // The line to the principal feature must leave the maze's collision
      // height in open air, before reaching the supporting wall.
      const t = (WALL_HEIGHT - eye.y) / (WALL_HEIGHT + 1.64 - eye.y)
      const exit = { x: eye.x + t * (base.x - eye.x), z: eye.z + t * (base.z - eye.z) }
      expect(hasLineOfSight(maze, eye, exit)).toBe(true)
    }
  }
})

it.each([1, 3172742380, 2027183178])(
  'seats every rooftop vertex above the lane without new draws on seed %i',
  (seed) => {
    const engine = new NullEngine()
    try {
      const scene = new Scene(engine)
      const { maze, actors } = new GameSimulation(seed)
      const walls = maze.walls.slice()
      const material = new StandardMaterial('test', scene)
      const shadow = new Set<Mesh>(),
        bloom = new Set<Mesh>()
      const light = {
        spawn: actors[0],
        surface: () => material,
        lamps: [],
        cast: (m: Mesh) => shadow.add(m),
      } as unknown as Lighting
      const glow = { addIncludedOnlyMesh: (m: Mesh) => bloom.add(m) } as unknown as GlowLayer
      buildRuins(scene, maze, glow, seed, light)
      expect(maze.walls).toEqual(walls)
      expect(scene.meshes).toHaveLength(17)
      expect(shadow.size).toBe(16)
      expect(bloom.size).toBe(6)
      const sites = landmarkSites(maze, actors[0])
      // Count each site's submissions separately. They form the final range
      // in each persistent batch. Check the actual uploaded matrices below.
      const owners = new Map<string, number[]>()
      for (const site of sites) {
        const record = (name: string) => {
          const ids = owners.get(name) ?? []
          owners.set(name, ids)
          const add = () => {
            ids.push(site.wall)
          }
          return { add, link: add }
        }
        buildLandmarks([site], {
          stones: record('masonry'),
          cage: record('lantern iron'),
          oak: record('lantern oak'),
          rivets: record('lantern brass'),
          roofs: record('lantern hood'),
          rings: record('hangers'),
          ivy: record('ivy'),
        })
      }
      const flags = scene.getMeshByName('flags') as Mesh
      const colors = flags.getVertexBuffer('instanceColor')!.getData() as Float32Array
      const paint = [0x83212f, 0x125d56, 0x4e295b]
      const top = new Map<number, number>()
      for (const site of sites) {
        const base = center(site.wall),
          dir = forward(site.yaw)
        const k = flags
          .thinInstanceGetWorldMatrices()
          .findIndex(
            ({ m }) =>
              Math.hypot(
                m[12] - base.x - dir.x * (CELL / 2 + 0.078),
                m[14] - base.z - dir.z * (CELL / 2 + 0.078),
              ) < 0.001,
          )
        expect(k).toBeGreaterThanOrEqual(0)
        const rgb = Array.from(colors.subarray(k * 4, k * 4 + 3), (v) => Math.round(v * 255))
        expect((rgb[0] << 16) | (rgb[1] << 8) | rgb[2]).toBe(paint[site.plaza])
      }
      let placements = 0,
        triangles = 0,
        submitted = 0,
        low = Infinity,
        widest = 0
      const point = new Vector3()
      for (const [name, stack] of owners) {
        const mesh = scene.getMeshByName(name) as Mesh
        const transforms = mesh.thinInstanceGetWorldMatrices()
        expect(mesh.subMeshes).toHaveLength(1)
        expect(transforms.length).toBeGreaterThan(stack.length)
        const count = (stack.length * mesh.getTotalIndices()) / 3
        placements += stack.length
        triangles += count
        submitted += count * (1 + Number(shadow.has(mesh)) + Number(bloom.has(mesh)))
        const values = mesh.getVerticesData('position')!
        for (const [index, wall] of stack.entries()) {
          const base = center(wall)
          const matrix = transforms[transforms.length - stack.length + index]
          for (let i = 0; i < values.length; i += 3) {
            Vector3.TransformCoordinatesToRef(Vector3.FromArray(values, i), matrix, point)
            widest = Math.max(widest, Math.abs(point.x - base.x), Math.abs(point.z - base.z))
            low = Math.min(low, point.y)
            top.set(wall, Math.max(top.get(wall) ?? 0, point.y))
          }
        }
      }
      expect(low).toBeGreaterThan(MAX_APEX + ARROW_RADIUS)
      expect(low).toBeGreaterThan(3.3 + 0.36)
      // Include the existing ivy shader's wind excursion in the footprint.
      expect(widest + 0.016).toBeLessThan(CELL / 2 - 0.3)
      for (const site of sites) {
        expect(top.get(site.wall)).toBeGreaterThan(WALL_HEIGHT + 3.75)
        expect(top.get(site.wall)).toBeLessThan(WALL_HEIGHT + 4.5)
      }
      expect(placements).toBeLessThanOrEqual(300)
      expect(triangles).toBeLessThanOrEqual(14000)
      expect(submitted).toBeLessThanOrEqual(32000)
    } finally {
      engine.dispose()
    }
  },
)

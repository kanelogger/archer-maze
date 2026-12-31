import { expect, it } from 'vitest'
import { Ray } from '@babylonjs/core/Culling/ray'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { ARROW_RADIUS, CELL, MAX_APEX, SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { cameraPose } from '../core/cameraPose'
import { distances } from '../core/maze'
import { buildCloister } from '../scene/Cloister'
import type { Lighting } from '../scene/Lighting'
import { buildRuins, dressedStone } from '../scene/Ruins'
import { moonDirection } from '../scene/Sky'

it('closes each dressed block with outward faces and keeps the cost below a rubble block', () => {
  const engine = new NullEngine()
  try {
    const mesh = dressedStone(new Scene(engine))
    const p = mesh.getVerticesData('position')!,
      indices = mesh.getIndices()!
    expect(indices.length / 3).toBeLessThanOrEqual(28)
    const joints = new Map<string, number>()
    for (let i = 0; i < indices.length; i += 3) {
      const vertices = [0, 1, 2].map((j) => V.FromArray(p, indices[i + j] * 3))
      const [a, b, c] = vertices
      expect(V.Dot(a, V.Cross(c.subtract(a), b.subtract(a)))).toBeGreaterThan(0)
      for (let j = 0; j < 3; j++) {
        const edge = [vertices[j], vertices[(j + 1) % 3]]
          .map((v) => v.asArray().join(','))
          .sort()
          .join('/')
        joints.set(edge, 1 + (joints.get(edge) ?? 0))
      }
    }
    expect(Array.from(joints.values()).every((n) => n === 2)).toBe(true)
  } finally {
    engine.dispose()
  }
})

it('folds individual ivy leaves in one atlas batch and keeps the outermost blade within the camera margin', () => {
  const seed = 42
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const { maze, entrance } = new GameSimulation(seed)
    const basic = new StandardMaterial('unlit', scene)
    const light = { surface: () => basic, cast() {}, lamps: [], spawn: entrance } as unknown as Lighting
    const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
    buildRuins(scene, maze, glow, seed, light)
    const mesh = scene.getMeshByName('ivy') as Mesh
    const atlas = mesh.getVertexBuffer('instanceColor')!.getData()! as Float32Array
    const positions = mesh.getVerticesData('position')!,
      uv = mesh.getVerticesData('uv')!
    const indices = mesh.getIndices()!
    const points = Array.from({ length: positions.length / 3 }, (_, i) => V.FromArray(positions, 3 * i))
    const tips = points.filter((_, i) => uv[2 * i] === 0.5 && uv[2 * i + 1] === 1)
    expect(tips.length).toBeGreaterThanOrEqual(18)
    expect(Math.max(...tips.map((v) => v.z)) - Math.min(...tips.map((v) => v.z))).toBeGreaterThan(0.02)
    expect(mesh.subMeshes.length).toBe(1)
    expect(indices.length / 3).toBeLessThanOrEqual(166)
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => points[indices[i + j]])
      if (V.Cross(b.subtract(a), c.subtract(a)).length() < 0.00001) throw Error('Collapsed ivy facet')
    }
    const v = V.Zero()
    let checked = 0
    const margin2 = (ARROW_RADIUS - 0.003) ** 2
    for (const [i, m] of mesh.thinInstanceGetWorldMatrices().entries()) {
      if (atlas[4 * i + 3] !== 4) throw Error('Wrong botanical atlas quadrant')
      for (const point of points) {
        V.TransformCoordinatesToRef(point, m, v)
        if (v.y > MAX_APEX + ARROW_RADIUS) continue
        checked++
        const x = Math.floor(v.x / CELL),
          z = Math.floor(v.z / CELL)
        let closest = Infinity
        for (let j = x - 1; j <= x + 1; j++)
          for (let k = z - 1; k <= z + 1; k++) {
            if (!maze.walls[k * SIZE + j]) continue
            const dx = Math.max(0, Math.abs(v.x - (j + 0.5) * CELL) - CELL / 2)
            const dz = Math.max(0, Math.abs(v.z - (k + 0.5) * CELL) - CELL / 2)
            closest = Math.min(closest, dx * dx + dz * dz)
          }
        if (closest > margin2) throw Error('Ivy projects into the arrow path at ' + v)
      }
    }
    expect(checked).toBeGreaterThan(10000)
  } finally {
    engine.dispose()
  }
})

it.each([1, 5, 42, 100])('keeps the opening sky and projectile corridor clear on seed %i', (seed) => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(seed)
    const { maze, entrance } = game
    const walls = maze.walls.slice()
    const basic = new StandardMaterial('unlit', scene)
    const light = { surface: () => basic, cast() {}, lamps: [], spawn: entrance } as unknown as Lighting
    const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
    buildRuins(scene, maze, glow, seed, light)
    const begin = scene.meshes.length
    const { gates, drains, alcoves } = buildCloister(scene, maze, glow, seed, light)
    expect(maze.walls).toEqual(walls)
    expect(gates.length).toBeGreaterThan(0)
    expect(alcoves.length).toBeGreaterThan(0)
    expect([...drains.values()].every((u) => Math.abs(u) <= 0.815)).toBe(true)
    // The colour above each door follows the shortest walkable route.
    // A closer banner behind a solid wall can belong to another court.
    const walks = maze.plazas.map((tile) => distances(maze, [tile]))
    const bosses = scene.getMeshByName('clavos') as Mesh
    const colours = bosses.getVertexBuffer('instanceColor')!.getData()! as Float32Array
    const plates = bosses.thinInstanceGetWorldMatrices()
    for (const gate of gates) {
      const depth = gate.point(0, 0, 0.123)
      const i = plates.findIndex(
        ({ m }) =>
          Math.abs(Math.hypot(m[0], m[2]) - 0.299) < 0.0001 && Math.hypot(m[12] - depth.x, m[14] - depth.z) < 0.0001,
      )
      expect(i).toBeGreaterThanOrEqual(0)
      const steps = walks.map((field) => field[gate.cell])
      const nearest = steps.indexOf(Math.min(...steps))
      const rgb = [0, 1, 2].reduce((v, j) => 256 * v + Math.round(255 * colours[4 * i + j]), 0)
      expect(rgb).toBe([0x622f27, 0x354e47, 0x40324a][nearest])
    }
    for (const f of alcoves) {
      expect(drains.has(f)).toBe(false)
      expect(gates.some((g) => g.wall === f.wall && g.cell === f.cell)).toBe(false)
    }
    // Capture the full, uncropped instance buffers. Ray-test the central
    // moon and its four limbs where a timber tie or tower could intrude.
    const lens = cameraPose(maze, game.actors[0], Infinity, 0)
    const eye = new V(lens.x, lens.y, lens.z)
    const moon = moonDirection(entrance.yaw)
    const across = V.Cross(V.Up(), moon).normalize()
    const upward = V.Cross(moon, across)
    const rays = [V.Zero(), across, across.negate(), upward, upward.negate()].map(
      (offset) => new Ray(eye, moon.add(offset.scale(0.04)).normalize()),
    )
    const v = V.Zero(),
      offset = V.Zero()
    let count = 0,
      budget = 0
    for (const item of scene.meshes.slice(begin)) {
      const mesh = item as Mesh
      const points = mesh.getVerticesData('position')!,
        uv = mesh.getVerticesData('uv')!
      const indices = mesh.getIndices()!
      const shape = Array.from({ length: points.length / 3 }, (_, i) => V.FromArray(points, 3 * i))
      const box = mesh.getBoundingInfo().boundingBox
      const size = box.extendSize
      const wind = mesh.name === 'hanging vines'
      budget += (mesh.thinInstanceCount * indices.length) / 3
      for (const transform of mesh.thinInstanceGetWorldMatrices()) {
        const m = transform.m
        const height = Math.abs(m[1]) * size.x + Math.abs(m[5]) * size.y + Math.abs(m[9]) * size.z
        V.TransformCoordinatesToRef(box.center, transform, offset)
        if (offset.y - height < MAX_APEX + ARROW_RADIUS) {
          for (let j = 0; j < shape.length; j++) {
            V.TransformCoordinatesToRef(shape[j], transform, v)
            if (v.y > MAX_APEX + ARROW_RADIUS) continue
            count++
            const x = Math.floor(v.x / CELL),
              z = Math.floor(v.z / CELL)
            if (walls[z * SIZE + x]) continue
            const extra = wind ? 3.48 * 0.011 * (1 - uv[2 * j + 1]) ** 2 : 0
            const r = ARROW_RADIUS - extra
            let distance = Infinity
            for (let i = x - 1; i <= x + 1; i++)
              for (let k = z - 1; k <= z + 1; k++) {
                if (!walls[k * SIZE + i]) continue
                const dx = Math.max(0, Math.abs(v.x - (i + 0.5) * CELL) - CELL / 2)
                const dz = Math.max(0, Math.abs(v.z - (k + 0.5) * CELL) - CELL / 2)
                distance = Math.min(distance, dx * dx + dz * dz)
              }
            if (distance > r * r) throw Error(mesh.name + ' in the lane at ' + v)
          }
        }
        offset.subtractInPlace(eye)
        const along = V.Dot(offset, moon)
        const radius = Math.hypot(
          size.x * Math.hypot(m[0], m[1], m[2]),
          size.y * Math.hypot(m[4], m[5], m[6]),
          size.z * Math.hypot(m[8], m[9], m[10]),
        )
        if (along < -radius || offset.lengthSquared() - along * along > (radius + 0.05 * along) ** 2) continue
        const world = shape.map((p) => V.TransformCoordinates(p, transform))
        for (const ray of rays)
          for (let i = 0; i < indices.length; i += 3) {
            const hit = ray.intersectsTriangle(world[indices[i]], world[indices[i + 1]], world[indices[i + 2]])
            if (hit && hit.distance > 0.06) throw Error(mesh.name + ' cuts the moon at ' + hit.distance)
          }
      }
    }
    expect(count).toBeGreaterThan(100000)
    expect(budget).toBeLessThan(790000)
  } finally {
    engine.dispose()
  }
})

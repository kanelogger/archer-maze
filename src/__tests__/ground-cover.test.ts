import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { CELL, STEP, SIZE, WALL_HEIGHT } from '../config/balance'
import { moveCircle } from '../core/collision'
import { distanceSq } from '../core/math'
import { center, cell } from '../core/maze'
import { GameSimulation } from '../core/GameSimulation'
import { LeafBed, GroundCover } from '../scene/GroundCover'
import type { Lighting } from '../scene/Lighting'

const seed = 3172742380

function fixture() {
  const game = new GameSimulation(seed)
  const patch = new LeafBed(game.maze, seed)
  const player = game.actors[0]
  return { game, patch, player }
}

it('distributes the leaves and fern fronds deterministically on open tiles', () => {
  const { game, patch } = fixture()
  const snapshot = new LeafBed(game.maze, seed)
  expect(patch.leaves).toEqual(snapshot.leaves)
  expect(patch.ferns).toEqual(snapshot.ferns)
  expect(patch.leaves.length).toBeGreaterThan(500)
  expect(patch.ferns.length).toBeGreaterThan(200)
  expect(new Set(patch.leaves.map((l) => l.kind))).toEqual(new Set([0, 1, 2]))
  for (const p of [...patch.leaves, ...patch.ferns]) {
    if (game.maze.walls[cell(p)] || p.y <= 0) throw Error('Spawned inside a wall or below the paving')
  }
})

it('kicks a loose leaf off the paving, then settles it without crossing the wall or altering actor state', () => {
  const { game, patch, player } = fixture()
  const tile = game.maze.open.find((i) => game.maze.walls[i + 1])!
  Object.assign(player, center(tile), { vx: 7.2, vz: 0 })
  player.x += CELL * 0.5 - player.radius
  const leaf = patch.leaves[0]
  leaf.x = player.x + 0.17
  leaf.z = player.z
  const before = structuredClone(player)
  patch.step([player], STEP)
  expect(player).toEqual(before)
  expect(leaf.velocity.y).toBeGreaterThan(0)
  player.vx = 0
  let high = leaf.y
  for (let i = 2; i <= 90; i++) {
    patch.step([player], i * STEP)
    high = Math.max(high, leaf.y)
    expect(leaf.y).toBeGreaterThanOrEqual(leaf.base)
    expect(leaf.x + leaf.size * 0.72).toBeLessThanOrEqual(center(tile).x + CELL / 2 + 1e-5)
  }
  expect(high).toBeGreaterThan(0.04)
  expect(leaf.y).toBe(leaf.base)
  expect(leaf.velocity).toEqual({ x: 0, y: 0, z: 0 })
  expect(leaf.spin).toBe(0)
})

it('keeps hidden runners from revealing themselves through kicked litter', () => {
  const { game, patch, player } = fixture()
  const other = game.actors[1],
    leaf = patch.leaves[0]
  const i = game.maze.open.find(
    (n) => game.maze.walls[n + 1] && !game.maze.walls[n + 2] && n % SIZE < SIZE - 3,
  )!
  Object.assign(player, center(i))
  Object.assign(other, center(i + 2), { vx: 7.2 })
  Object.assign(leaf, { x: other.x + 0.2, z: other.z })
  patch.step([player, other], STEP)
  expect(leaf.velocity.y).toBe(0)
  game.maze.walls[i + 1] = 0
  patch.step([player, other], 2 * STEP)
  expect(leaf.velocity.y).toBeGreaterThan(0)
})

it('reuses a bounded pool through multiple wind cycles and keeps each flight inside the maze', () => {
  const { game, patch, player } = fixture()
  const count = patch.leaves.length
  let falls = 0,
    landings = 0
  for (let i = 1; i <= 42 / STEP; i++) {
    patch.step([player], i * STEP)
    if (i % 6 !== 0) continue
    for (const l of patch.leaves) {
      if (l.y === l.base) continue
      const valid = moveCircle(game.maze, l, { x: 0, z: 0 }, l.size * 0.72)
      if (
        !Number.isFinite(l.x + l.y + l.z + l.yaw) ||
        distanceSq(valid, l) > 1e-7 ||
        game.maze.walls[cell(l)] ||
        l.y > WALL_HEIGHT
      )
        throw Error('Leaf escaped')
      if (l.y > 3.4) falls++
      if (l.y < 0.3) landings++
    }
  }
  expect(patch.leaves.length).toBe(count)
  expect(falls).toBeGreaterThan(0)
  expect(landings).toBeGreaterThan(0)
  expect(game.tick).toBe(0)
})

it('renders all four UV quadrants in two lit batches with stable geometry and matching shadow casters', () => {
  const { game, player } = fixture()
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const material = new ShaderMaterial('foliage', scene, { vertexSource: '', fragmentSource: '' })
    const shadows: Mesh[] = []
    const light = { surface: () => material, cast: (mesh: Mesh) => shadows.push(mesh) } as unknown as Lighting
    const cover = new GroundCover(scene, light, game.maze, seed)
    const seen = new Set<number>()
    for (const tile of game.maze.plazas) {
      Object.assign(player, center(tile))
      cover.render(player, 0.5)
      for (const mesh of shadows) {
        expect(mesh.subMeshes.length).toBe(1)
        expect(mesh.thinInstanceCount).toBeGreaterThan(0)
        const colors = mesh.getVertexBuffer('instanceColor')!.getData()! as Float32Array
        for (let i = 0; i < mesh.thinInstanceCount; i++) seen.add(colors[i * 4 + 3])
      }
    }
    expect(scene.meshes).toHaveLength(2)
    expect(shadows).toHaveLength(2)
    expect(seen).toEqual(new Set([2, 3, 4, 5]))
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

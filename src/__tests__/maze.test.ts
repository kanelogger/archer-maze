import { expect, it } from 'vitest'
import { CELL, SIZE, SPAWN_DISTANCE } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { rng } from '../core/math'
import { cell, center, createMaze, distances, spawnPoint } from '../core/maze'

it('keeps the border sealed and all walkable tiles connected across seeds', () => {
  for (let seed = 0; seed < 32; seed++) {
    const maze = createMaze(rng(seed))
    const steps = distances(maze, [SIZE + 1])
    expect(maze.open.every((i) => isFinite(steps[i]) && cell(center(i)) === i)).toBe(true)
    expect(
      maze.open.every((i) => i % SIZE && i % SIZE !== SIZE - 1 && i > SIZE && i < SIZE * (SIZE - 1)),
    ).toBe(true)
    const nodes = maze.open.filter((i) => (i % SIZE) % 2 === 1 && Math.floor(i / SIZE) % 2 === 1)
    const pillars = maze.open.filter((i) => (i % SIZE) % 2 === 0 && Math.floor(i / SIZE) % 2 === 0)
    expect(nodes).toHaveLength(81)
    expect(pillars).toHaveLength(3)
    // 80 tree edges + 16 extra links + at most 12 additional links opened by plazas.
    expect(maze.open.length - nodes.length - pillars.length).toBeGreaterThanOrEqual(96)
    expect(maze.open.length - nodes.length - pillars.length).toBeLessThanOrEqual(108)
    expect(maze.plazas).toHaveLength(3)
    const regions = new Set<number>()
    for (const i of maze.plazas) {
      const p = center(i)
      regions.add(Number(p.x > (SIZE * CELL) / 2) + 2 * Number(p.z > (SIZE * CELL) / 2))
      for (const j of maze.plazas) {
        if (j === i) continue
        const q = center(j)
        expect(Math.max(Math.abs(q.x - p.x), Math.abs(q.z - p.z))).toBeGreaterThanOrEqual(4 * CELL)
      }
      for (const dz of [-SIZE, 0, SIZE]) {
        expect([...maze.walls.slice(i + dz - 1, i + dz + 2)]).toEqual([0, 0, 0])
      }
    }
    expect(regions.size).toBe(3)
    expect(maze).toEqual(createMaze(rng(seed)))
  }
})

it('chooses from the five farthest safe cells by path, excluding recent respawns', () => {
  const maze = createMaze(rng(7))
  const starts = [SIZE + 1, 3 * SIZE + 11],
    alive = starts.map(center)
  const lengths = distances(maze, starts)
  const eligible = maze.open
    .filter((i) => lengths[i] >= SPAWN_DISTANCE && alive.every((a) => !hasLineOfSight(maze, a, center(i))))
    .sort((a, b) => lengths[b] - lengths[a])
  const recent = new Set(eligible.slice(0, 3))
  expect(cell(spawnPoint(maze, alive, recent, () => 0))).toBe(eligible[3])
  expect(cell(spawnPoint(maze, alive, recent, () => 0.99))).toBe(eligible[7])
})

it('relaxes minimum distance before relaxing visibility', () => {
  const start = SIZE + 1
  const shortHidden = 2 * SIZE + 2,
    farVisible = SIZE + 10
  const open = Array.from({ length: 10 }, (_, i) => start + i).concat(shortHidden)
  const walls = new Uint8Array(SIZE * SIZE).fill(1)
  for (const i of open) walls[i] = 0
  const maze = { walls, open, plazas: [] }
  const alive = [center(start)]
  expect(cell(spawnPoint(maze, alive, new Set(), rng(7)))).toBe(shortHidden)
  expect(cell(spawnPoint(maze, alive, new Set([shortHidden]), rng(7)))).toBe(farVisible)
})

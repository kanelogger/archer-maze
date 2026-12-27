import { expect, it } from 'vitest'
import { CELL, LEVELS, SIZE, SPAWN_DISTANCE } from '../config/balance'
import { hasLineOfSight, moveCircle } from '../core/collision'
import { rng } from '../core/math'
import { cell, center, createMaze, distances, neighbors, spawnPoint } from '../core/maze'
import { statsFor } from '../core/progression'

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
    // Keep these layouts close to the original density of 80 tree edges,
    // 16 extra links and up to 12 more plaza links.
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

it('lets even the largest archer walk the full outer circuit without a dead end anywhere', () => {
  const radius = statsFor(LEVELS.at(-1)!).radius
  const first = SIZE + 1, span = (SIZE - 3) * CELL
  const lap = [{ x: span, z: 0 }, { x: 0, z: span }, { x: -span, z: 0 }, { x: 0, z: -span }]
  for (let seed = 0; seed < 256; seed++) {
    const maze = createMaze(rng(seed))
    expect(maze.open.filter(i => neighbors(maze, i).length < 2), `seed ${seed}`).toEqual([])
    let point = center(first)
    for (const step of lap) {
      const end = moveCircle(maze, point, step, radius)
      expect(end.x).toBeCloseTo(point.x + step.x)
      expect(end.z).toBeCloseTo(point.z + step.z)
      point = end
    }
  }
})

it('leaves a route around any blocked tile, including the entrances to loops and plazas', () => {
  for (let seed = 0; seed < 32; seed++) {
    const maze = createMaze(rng(seed))
    for (const blocked of maze.open) {
      maze.walls[blocked] = 1
      const start = maze.open[0] === blocked ? maze.open[1] : maze.open[0]
      const steps = distances(maze, [start])
      maze.walls[blocked] = 0
      if (maze.open.some(i => i !== blocked && !isFinite(steps[i]))) {
        throw Error(`seed ${seed} has a single entrance through tile ${blocked}`)
      }
    }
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

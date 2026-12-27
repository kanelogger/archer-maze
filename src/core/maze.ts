import { CELL, SIZE, SPAWN_DISTANCE } from '../config/balance'
import { hasLineOfSight } from './collision'
import type { Maze, Rng, Vec2 } from './types'

const DIRECTIONS = [1, -1, SIZE, -SIZE]

export function center(index: number): Vec2 {
  return { x: (index % SIZE + 0.5) * CELL, z: (Math.floor(index / SIZE) + 0.5) * CELL }
}

export function cell(p: Vec2) {
  return Math.floor(p.z / CELL) * SIZE + Math.floor(p.x / CELL)
}

export function onRing(i: number) {
  const x = i % SIZE, z = Math.floor(i / SIZE)
  return Math.min(x, z, SIZE - 1 - x, SIZE - 1 - z) === 1
}

export function neighbors(maze: Maze, index: number) {
  const result: number[] = []
  for (const delta of DIRECTIONS) {
    const next = index + delta
    if (maze.walls[next] === 0) result.push(next)
  }
  return result
}

function shuffle(values: number[], random: Rng) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const tmp = values[j]
    values[j] = values[i]
    values[i] = tmp
  }
}

export function createMaze(random: Rng): Maze {
  const walls = new Uint8Array(SIZE * SIZE).fill(1)
  const depths = new Uint16Array(walls.length)
  const connectors: number[] = []

  // Track the shallowest ancestor each DFS branch can reach, both through
  // open passages and by breaking one more wall anywhere in the branch.
  function carve(i: number, depth: number) {
    walls[i] = 0
    depths[i] = depth
    let reached = depth, best = depth, shortcut = -1
    const steps = DIRECTIONS.filter(delta => {
      const middle = i + delta
      return middle % SIZE !== 0 && middle % SIZE !== SIZE - 1 &&
        middle >= SIZE && middle < SIZE * (SIZE - 1)
    })
    while (true) {
      const options = steps.filter(delta => walls[i + 2 * delta])
      if (!options.length) break
      const delta = options[Math.floor(random() * options.length)]
      walls[i + delta] = 0
      const child = carve(i + 2 * delta, depth + 1)
      reached = Math.min(reached, child.reached)
      if (child.best < best) {
        best = child.best
        shortcut = child.shortcut
      }
    }
    for (const delta of steps) {
      const ancestor = depths[i + 2 * delta]
      if (ancestor >= depth - 1) continue
      const link = i + delta
      connectors.push(link)
      if (onRing(link)) {
        walls[link] = 0
        reached = Math.min(reached, ancestor)
      }
      if (ancestor < best) {
        best = ancestor
        shortcut = link
      }
    }
    // If the parent is the only exit, bypass it. The full rectangular grid
    // stays connected without that node, so a shortcut to an earlier ancestor
    // always exists. The first step already belongs to the perimeter circuit.
    if (depth > 1 && reached >= depth - 1) {
      walls[shortcut] = 0
      reached = best
    }
    return { reached, best, shortcut }
  }
  carve(SIZE + 1, 0)

  // Spend the original 25% link budget on the ring and bypasses first.
  shuffle(connectors, random)
  const closed = connectors.filter(i => walls[i])
  const extra = Math.max(0, closed.length - Math.round(connectors.length * 0.75))
  for (const i of closed.slice(0, extra)) walls[i] = 0

  // Each plaza replaces one even/even pillar. Leave at least one full tile between plazas.
  const pillars: number[] = []
  for (let z = 2; z < SIZE - 1; z += 2) {
    for (let x = 2; x < SIZE - 1; x += 2) pillars.push(z * SIZE + x)
  }
  const plazas: number[] = []
  const quadrants = new Set<number>()
  shuffle(pillars, random)
  for (const i of pillars) {
    const x = i % SIZE, z = Math.floor(i / SIZE)
    const quadrant = Number(x > SIZE / 2) + 2 * Number(z > SIZE / 2)
    if (quadrants.has(quadrant)) continue
    if (plazas.some(p => Math.abs(p % SIZE - x) < 4 && Math.abs(Math.floor(p / SIZE) - z) < 4)) continue
    plazas.push(i)
    quadrants.add(quadrant)
    for (let dz = -1; dz <= 1; dz++) walls.fill(0, i + SIZE * dz - 1, i + SIZE * dz + 2)
    if (plazas.length === 3) break
  }
  const open: number[] = []
  for (let i = 0; i < walls.length; i++) if (!walls[i]) open.push(i)
  return { walls, open, plazas }
}

// Multi-source BFS gives the nearest living opponent by path length, in meters.
export function distances(maze: Maze, starts: number[]) {
  const result = new Float64Array(maze.walls.length).fill(Infinity)
  const queue = [...new Set(starts)]
  for (const i of queue) result[i] = 0
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head]
    for (const delta of DIRECTIONS) {
      const j = i + delta
      if (maze.walls[j] !== 0 || result[j] !== Infinity) continue
      result[j] = result[i] + CELL
      queue.push(j)
    }
  }
  return result
}

export function spawnPoint(maze: Maze, alive: Vec2[], recent: Set<number>, random: Rng): Vec2 {
  const nearest = distances(maze, alive.map(cell))
  const candidates = maze.open.filter(i => !recent.has(i))
  if (!candidates.length) candidates.push(...maze.open)
  if (!alive.length) return center(candidates[Math.floor(random() * candidates.length)])

  candidates.sort((a, b) => nearest[b] - nearest[a])
  const hidden: number[] = []
  for (const i of candidates) {
    if (nearest[i] < SPAWN_DISTANCE && hidden.length && nearest[hidden[0]] >= SPAWN_DISTANCE) break
    const point = center(i)
    if (alive.some(p => hasLineOfSight(maze, p, point))) continue
    hidden.push(i)
    if (hidden.length === 5) break
  }
  if (!hidden.length) return center(candidates[0])
  return center(hidden[Math.floor(random() * hidden.length)])
}

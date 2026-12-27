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
  const start = SIZE + 1
  const stack = [start]
  walls[start] = 0
  while (stack.length) {
    const current = stack[stack.length - 1]
    // A step may not cross the outer frame, even horizontally at a row break.
    const options = DIRECTIONS.filter(delta => {
      const middle = current + delta
      return middle % SIZE !== 0 && middle % SIZE !== SIZE - 1 &&
        middle >= SIZE && middle < SIZE * (SIZE - 1) && walls[current + 2 * delta] === 1
    })
    if (!options.length) {
      stack.pop()
      continue
    }
    const delta = options[Math.floor(random() * options.length)]
    walls[current + delta] = walls[current + 2 * delta] = 0
    stack.push(current + 2 * delta)
  }

  const connectors: number[] = [], pillars: number[] = []
  for (let z = 1; z < SIZE - 1; z++) {
    for (let x = 1; x < SIZE - 1; x++) {
      const i = z * SIZE + x
      if (!walls[i]) continue
      if ((x + z) % 2 === 1) connectors.push(i)
      else pillars.push(i)
    }
  }
  shuffle(connectors, random)
  for (const i of connectors.slice(0, Math.round(connectors.length * 0.25))) walls[i] = 0

  // Each plaza replaces one even/even pillar. Leave at least one full tile between plazas.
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

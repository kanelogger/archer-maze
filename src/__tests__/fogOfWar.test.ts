import { expect, it } from 'vitest'
import { CELL, SIZE, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { FogOfWar } from '../core/fogOfWar'
import { distance } from '../core/math'
import { center } from '../core/maze'
import type { Maze } from '../core/types'

function corridor(): Maze {
  const open = Array.from({ length: 17 }, (_, i) => SIZE + i + 1)
  const walls = new Uint8Array(SIZE * SIZE).fill(1)
  for (const i of open) walls[i] = 0
  return { open, walls, plazas: [] }
}

it('blocks diagonal sight at wall vertices, even when the ray hits exactly at the corner', () => {
  const maze = corridor()
  maze.walls[SIZE + 2] = 1
  maze.walls[2 * SIZE + 2] = 0
  const origin = center(SIZE + 1),
    hidden = center(2 * SIZE + 2)
  const fog = new FogOfWar(maze)
  fog.update(origin)
  expect(fog.visible(hidden)).toBe(false)
  expect(hasLineOfSight(maze, origin, hidden)).toBe(false)
  expect(hasLineOfSight(maze, hidden, origin)).toBe(false)
  maze.walls[SIZE + 2] = 0
  expect(hasLineOfSight(maze, origin, hidden)).toBe(false)
  expect(hasLineOfSight(maze, origin, { ...hidden, x: hidden.x + 0.01 })).toBe(true)
  expect(hasLineOfSight(maze, origin, { ...hidden, x: hidden.x - 0.01 })).toBe(false)
})

it('remembers both the floor and the walls hit by the visibility polygon', () => {
  const maze = corridor()
  const fog = new FogOfWar(maze)
  const near = center(SIZE + 1),
    far = center(SIZE + 17)
  expect(fog.explored.some(Boolean)).toBe(false)
  fog.update(near)
  expect(fog.visible({ ...near, x: near.x + VISION })).toBe(true)
  expect(fog.visible({ ...near, x: near.x + VISION + 0.001 })).toBe(false)
  const initial = [...fog.polygon]
  expect(initial.every((p) => p.z >= CELL - 1e-8 && p.z <= 2 * CELL + 1e-8)).toBe(true)
  expect(initial.every((p) => distance(p, near) <= VISION + 1e-8)).toBe(true)
  expect(initial.some((p) => Math.abs(distance(p, near) - VISION) < 1e-8)).toBe(true)
  for (const i of [SIZE + 1, SIZE + 4, 3, 2 * SIZE + 3]) expect(fog.explored[i]).toBe(1)
  expect(fog.explored[SIZE + 17]).toBe(0)
  expect(fog.explored[3 * SIZE + 1]).toBe(0)
  fog.update(far)
  expect(fog.visible(near)).toBe(false)
  expect(fog.polygon.every((p) => distance(p, near) > VISION)).toBe(true)
  expect(fog.explored[SIZE + 17]).toBe(1)
  expect(fog.explored[SIZE + 1]).toBe(1)
  expect(fog.explored[3]).toBe(1)
  fog.update(near)
  expect(fog.visible(near)).toBe(true)
  expect(fog.polygon).toEqual(initial)
})

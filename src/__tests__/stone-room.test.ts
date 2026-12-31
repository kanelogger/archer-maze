import { expect, it } from 'vitest'
import { enclosure, firstReturns, soundscape } from '../audio/StoneRoom'
import { CELL, SIZE } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { createActor } from '../core/combat'
import { center } from '../core/maze'
import type { Maze } from '../core/types'

function corridor(offset = 0) {
  const mid = Math.floor(SIZE / 2)
  const tile = mid * (SIZE + 1)
  const ear = createActor(0, 'listener', center(tile), 0)
  ear.x += offset
  const maze: Maze = { walls: new Uint8Array(SIZE * SIZE), open: [], plazas: [] }
  for (let z = 0; z < SIZE; z++) {
    maze.walls[z * SIZE + mid - 1] = maze.walls[z * SIZE + mid + 1] = 1
  }
  const source = (x = 0, z = 0) => ({ x: ear.x + x, y: ear.height * 0.84, z: ear.z + z })
  return { ear, maze, tile, source }
}

it('centres the early returns between parallel walls and opens up in the plaza', () => {
  const { maze, ear, source, tile } = corridor()
  const [one, two] = firstReturns(maze, ear, source(), true)
  expect(one.delay).toBeCloseTo(CELL / 343, 7)
  expect(one.delay).toBe(two.delay)
  expect(one.pan).toBeCloseTo(-two.pan, 7)
  expect(one.gain).toBe(two.gain)
  const enclosed = enclosure(maze, ear)
  maze.walls.fill(0)
  for (const d of [2, -2, 2 * SIZE, -2 * SIZE]) maze.walls[tile + d] = 1
  const plaza = enclosure(maze, ear)
  expect(plaza).toBeLessThan(enclosed)
  expect(plaza).toBeGreaterThan(0)
  maze.walls.fill(0)
  expect(firstReturns(maze, ear, source(), true)).toHaveLength(0)
  expect(enclosure(maze, ear)).toBe(0)
})

it('opens up the wind and reduces diffuse stone returns on entering a courtyard', () => {
  const { maze, ear, tile } = corridor()
  const lane = soundscape(maze, ear)
  maze.walls.fill(0)
  for (const d of [2, -2, 2 * SIZE, -2 * SIZE]) maze.walls[tile + d] = 1
  const plaza = soundscape(maze, ear)
  expect(plaza.wind / lane.wind).toBeGreaterThan(1.4)
  expect(plaza.cutoff / lane.cutoff).toBeGreaterThan(4)
  expect(lane.wet * lane.floor).toBeGreaterThan(3 * plaza.wet * plaza.floor)
  expect(lane.wet * lane.floor).toBeLessThan(0.3)
})

it('preserves wall distances on a turn and mirrors the stronger echo when sidestepping', () => {
  const { maze, ear, source } = corridor(-1.25)
  const [close, far] = firstReturns(maze, ear, source(), true)
  expect(close.delay).toBeCloseTo(2 / 343, 7)
  expect(far.delay).toBeCloseTo(7 / 343, 7)
  expect(close.pan).toBeLessThan(0)
  expect(far.pan).toBeGreaterThan(0)
  expect(close.gain).toBeGreaterThan(far.gain)
  expect(close.cutoff).toBeGreaterThan(far.cutoff)
  ear.yaw = Math.PI
  const [turned] = firstReturns(maze, ear, source(), true)
  expect(turned.delay).toBe(close.delay)
  expect(turned.pan).toBeCloseTo(-close.pan)
  ear.yaw = 0
  ear.x += 2.5
  const [other] = firstReturns(maze, ear, source(), true)
  expect(other).toMatchObject({ delay: close.delay, gain: close.gain })
  expect(other.pan).toBeCloseTo(-close.pan)
})

it('uses excess travel after the direct arrival and rejects a missing reflection face', () => {
  const { ear, maze, source, tile } = corridor(-1.25)
  const visible = source(0, 3)
  const [wall] = firstReturns(maze, ear, visible, false)
  expect(wall.delay).toBeCloseTo((Math.hypot(2, 3) - 3) / 343, 7)
  expect(wall.pan).toBeLessThan(0)
  // The side plane at the listener does not continue past this tile.
  // This shot's specular contact would be three metres farther up the lane.
  maze.walls.fill(0)
  maze.walls[tile - 1] = 1
  expect(firstReturns(maze, ear, source(0, 6), false)).toHaveLength(0)
  maze.walls[tile + SIZE - 1] = 1
  expect(firstReturns(maze, ear, source(0, 6), false)).toHaveLength(1)
})

it('never emits directional returns for a masked or distant archer', () => {
  const { ear, maze, source, tile } = corridor()
  const target = source(0, 6)
  expect(firstReturns(maze, ear, target, false)).toHaveLength(2)
  expect(firstReturns(maze, ear, source(0, 7), false)).toHaveLength(0)
  maze.walls[tile + SIZE] = 1
  expect(hasLineOfSight(maze, ear, target)).toBe(false)
  expect(firstReturns(maze, ear, target, false)).toHaveLength(0)
})

it('bounds the number and total level of early reflections in a tight corner', () => {
  const { ear, maze, source, tile } = corridor(-CELL / 2 + 0.45)
  maze.walls[tile + SIZE] = maze.walls[tile - SIZE] = 1
  ear.z += CELL / 2 - 0.45
  for (const local of [true, false]) {
    const echoes = firstReturns(maze, ear, source(), local)
    expect(echoes).toHaveLength(2)
    expect(echoes.reduce((s, e) => s + e.gain, 0)).toBeLessThanOrEqual((local ? 0.22 : 0.09) + 1e-9)
    expect(echoes.every((e) => e.delay > 0 && e.delay < 0.08 && Math.abs(e.pan) <= 1)).toBe(true)
  }
})

it('measures the extra distance to a jumping ear and rejects a reflection above stone', () => {
  const { maze, ear, source } = corridor()
  const impact = source()
  ear.y = 2
  const [bounce] = firstReturns(maze, ear, impact, true)
  expect(bounce.delay).toBeCloseTo((Math.hypot(2, CELL) - 2) / 343, 7)
  ear.height *= 1.5
  expect(firstReturns(maze, ear, { ...impact, y: 3.67 }, true)).toHaveLength(0)
})

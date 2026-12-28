import { expect, it } from 'vitest'
import { ARROW_RADIUS, CELL, GRAVITY, HEIGHT, MAX_CHARGE, MUZZLE_HEIGHT, SIZE } from '../config/balance'
import { createActor } from '../core/combat'
import { aim, arrowSpeed, ballisticPitch, maxPitch, moveCircle, muzzle, sweep } from '../core/collision'
import { GameSimulation } from '../core/GameSimulation'
import { distance, forward } from '../core/math'
import { statsFor } from '../core/progression'
import type { Maze } from '../core/types'

function arena(): Maze {
  return { walls: new Uint8Array(SIZE * SIZE), plazas: [], open: [] }
}
const position = { x: 7, z: 8 }
const shooter = () => createActor(0, 'A', position, 0)

it('uses left-handed yaw, with +Z at 0 and +X at a quarter turn', () => {
  expect(forward(0)).toEqual({ x: 0, z: 1 })
  expect(forward(Math.PI / 2).x).toBeCloseTo(1)
})

it('slides against a solid wall and resolves growth even when standing still', () => {
  const maze = arena()
  for (let i = 1; i <= 5; i++) maze.walls[2 + i * SIZE] = 1
  const pos = moveCircle(maze, position, { x: 4, z: 12 }, 0.42)
  expect(pos.x).toBeCloseTo(2 * CELL - 0.42)
  expect(pos.z).toBeCloseTo(20)
  const enlarged = moveCircle(maze, pos, { x: 0, z: 0 }, 0.63)
  expect(enlarged.x).toBeCloseTo(2 * CELL - 0.63)
  const leaving = moveCircle(maze, enlarged, { x: 1, z: 10 }, 0.63)
  expect(leaving.x).toBeGreaterThan(enlarged.x)
  expect(leaving.z).toBeGreaterThanOrEqual(30 - 1e-8)
})

it('sweeps a 48 m/s arrow over 50 ms, stopping first on wall or capsule and ignoring the shooter', () => {
  const maze = arena(),
    owner = shooter(),
    target = createActor(1, 'B', { x: 7, z: 10 }, 0)
  const from = { ...position, y: 1 },
    to = { ...from, z: from.z + 48 * 0.05 }
  expect(sweep(maze, from, to, [owner], owner.id)).toBeNull()
  const hit = sweep(maze, from, to, [owner, target], owner.id)
  expect(hit?.actor).toBe(target)
  expect(hit?.point.z).toBeCloseTo(10 - target.radius - ARROW_RADIUS)
  maze.walls[2 * SIZE + 1] = 1
  const wall = sweep(maze, from, to, [owner, target], owner.id)
  expect(wall?.actor).toBeUndefined()
  expect(wall?.point.z).toBeCloseTo(9 - ARROW_RADIUS)
  expect(sweep(maze, from, to, [], -1, 0.2)?.point.z).toBeCloseTo(8.8)
})

it('intersects the rounded ends of a 3D capsule and correctly misses high arrows', () => {
  const maze = arena(),
    target = shooter()
  const from = { x: 7, z: 8, y: 3 },
    to = { ...from, y: 0 }
  expect(sweep(maze, from, to, [target], 1)?.point.y).toBeCloseTo(HEIGHT + ARROW_RADIUS)
  const overhead = { x: 7, z: 6, y: HEIGHT + ARROW_RADIUS + 0.01 }
  expect(sweep(maze, overhead, { ...overhead, z: 10 }, [target], 1)).toBeNull()
  expect(sweep(maze, from, { ...to, y: -0.1 }, [], 1)?.point.y).toBeCloseTo(0)
})

it('caps the apex for every charge and scale, with a short effective tap range', () => {
  expect(arrowSpeed(0)).toBe(8)
  expect(arrowSpeed(MAX_CHARGE / 2)).toBe(28)
  expect(arrowSpeed(1.2)).toBe(48)
  for (const height of [MUZZLE_HEIGHT, MUZZLE_HEIGHT * 1.5]) {
    for (let speed = 8; speed <= 48; speed++) {
      const angle = maxPitch(speed, height)
      expect(angle).toBeLessThanOrEqual(Math.PI / 15)
      expect(height + (speed * Math.sin(angle)) ** 2 / (2 * GRAVITY)).toBeLessThanOrEqual(3.5 + 1e-8)
    }
  }
  const pitch = maxPitch(8, MUZZLE_HEIGHT)
  const vy = 8 * Math.sin(pitch)
  const range = (8 * Math.cos(pitch) * (vy + Math.sqrt(vy * vy + 2 * GRAVITY * MUZZLE_HEIGHT))) / GRAVITY
  expect(range).toBeGreaterThan(5.5)
  expect(range).toBeLessThan(8)
})

it('zeros a shoulder-offset shot on a target, limiting short or impossible shots', () => {
  const maze = arena(),
    owner = shooter(),
    target = createActor(1, 'B', { x: 7.8, z: 26 }, 0)
  owner.pitch = 0
  const camera = { x: target.x, y: 1.2, z: 6 }
  const shot = aim(maze, owner, [owner, target], MAX_CHARGE, camera)
  expect(shot.outOfRange).toBe(false)
  expect(shot.blocked).toBe(false)
  expect(shot.target.z).toBeCloseTo(target.z - target.radius)
  const origin = muzzle(owner)
  const t = (shot.target.z - origin.z) / shot.velocity.z
  expect(origin.y + shot.velocity.y * t - 0.5 * GRAVITY * t * t).toBeCloseTo(shot.target.y)
  expect(origin.x + shot.velocity.x * t).toBeCloseTo(target.x)
  expect(aim(maze, owner, [owner, target], 0, camera).outOfRange).toBe(true)
  expect(ballisticPitch(origin, shot.target, 8)).toBe(maxPitch(8, origin.y))
  const miss = aim(maze, owner, [owner], MAX_CHARGE, camera)
  expect(distance(camera, miss.target)).toBeCloseTo(120)
})

it('detects when the shoulder can see past a corner but the bow is blocked', () => {
  const maze = arena(),
    owner = shooter()
  owner.x = 8.5
  owner.pitch = 0
  maze.walls[2 * SIZE + 1] = 1
  const shot = aim(maze, owner, [], MAX_CHARGE, { x: 9.2, y: 1.5, z: 7 })
  expect(shot.blocked).toBe(true)
  const front = aim(maze, owner, [], MAX_CHARGE, { x: 8.7, y: 1.5, z: 7 })
  expect(front.target.z).toBeCloseTo(10)
  expect(front.blocked).toBe(true)
})

it('never turns a level-six shot backwards when the shoulder sees a wall behind the bow', () => {
  const maze = arena(),
    owner = shooter()
  Object.assign(owner, statsFor(110), { x: 8.35, z: 9.4, pitch: 0 })
  maze.walls[2 * SIZE + 2] = 1
  const camera = { x: 9.64, y: 2.445, z: 4.825 }
  const shot = aim(maze, owner, [owner], MAX_CHARGE, camera)
  expect(shot.target.z).toBeGreaterThan(muzzle(owner).z)
  expect(shot.velocity.z).toBeGreaterThan(0)
  expect(shot.blocked).toBe(true)
})

it('keeps the shot on the front archer when a pursuer overlaps the shoulder camera', () => {
  const game = new GameSimulation(1)
  game.crystals.length = game.orbs.length = 0
  for (const other of game.actors.slice(1, 6)) Object.assign(other, { hp: 0, respawn: 1 })
  const owner = game.actors[0],
    rear = game.actors[6],
    front = game.actors[7]
  Object.assign(owner, { x: 11.25, z: 29.25, yaw: 0, pitch: -0.04, charging: true, charge: MAX_CHARGE })
  Object.assign(front, { x: 12.11, z: 33.25 })
  Object.assign(rear, { x: 12.11, z: 26.2 })
  const camera = { x: 12.11, y: 1.752, z: 26.202 }
  const clear = aim(game.maze, owner, [owner, front], MAX_CHARGE, camera)
  const crowded = aim(game.maze, owner, game.actors, MAX_CHARGE, camera)
  expect(crowded).toEqual(clear)
  expect(crowded.outOfRange).toBe(false)

  game.step({
    yaw: owner.yaw,
    pitch: owner.pitch,
    move: { x: 0, z: 0 },
    draw: false,
    release: true,
    camera: () => camera,
  })
  for (let i = 0; i < 5; i++) game.step()
  expect(front.hp).toBe(front.maxHp - 2)
  expect(rear.hp).toBe(rear.maxHp)
})

it('uses the launch direction and preserves point-blank capsule overlaps and physical CCD', () => {
  const maze = arena(),
    owner = shooter()
  owner.yaw = Math.PI / 2
  owner.pitch = 0
  const camera = { x: 4, y: 1.32, z: 7.14 }
  const rear = createActor(1, 'rear', { x: 5, z: 7.14 }, 0)
  const close = createActor(2, 'close', { x: 7.1, z: 7.14 }, 0)
  const actors = [owner, rear, close]
  expect(aim(maze, owner, [owner, rear], MAX_CHARGE, camera).target.x).toBeCloseTo(124)
  const shot = aim(maze, owner, actors, MAX_CHARGE, camera)
  expect(sweep(maze, muzzle(owner), shot.target, actors, owner.id)?.actor).toBe(close)
  expect(sweep(maze, camera, { ...camera, x: 6 }, actors, owner.id)?.actor).toBe(rear)
})

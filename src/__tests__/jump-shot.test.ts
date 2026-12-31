import { expect, it } from 'vitest'
import { CELL, GRAVITY, LEVELS, MAX_CHARGE, MUZZLE_HEIGHT, SIZE, STEP, WALL_HEIGHT } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { airborne, jumpSpeed } from '../core/Footing'
import { cameraPose } from '../core/cameraPose'
import { launchCeiling, muzzle } from '../core/collision'
import { statsFor } from '../core/progression'

const still = { x: 0, z: 0 }

it.each(LEVELS)('keeps the displayed aim and the actual first arc together throughout a jump at %i XP', xp => {
  const game = new GameSimulation(574)
  game.actors.length = 1
  const player = Object.assign(game.actors[0], statsFor(xp))
  const jump = { ...player, vy: jumpSpeed }
  const camera = () => cameraPose(game.maze, player, Infinity, STEP)
  for (let tick = 0; tick < 51; tick++) {
    airborne(jump)
    for (const charge of [0, MAX_CHARGE * .5, MAX_CHARGE]) for (const pitch of [-.52, -.15, .37]) {
      game.arrows.length = game.crystals.length = game.orbs.length = 0
      Object.assign(player, { charging: true, cooldown: 0, pitch, charge, y: jump.y, vy: jump.vy })
      const preview = game.sight(player, charge, camera())
      const start = muzzle(player)
      const ordinary = jump.y + MUZZLE_HEIGHT * player.scale
      expect(start.y).toBe(Math.min(ordinary, launchCeiling))
      expect(start.y).toBeLessThan(WALL_HEIGHT)
      game.step({ yaw: player.yaw, pitch, move: still, draw: true, release: true, camera })
      const shot = game.events.find(e => e.type === 'shot')
      expect(shot?.y).toBe(start.y)
      expect(game.arrows).toHaveLength(1)
      const arrow = game.arrows[0]
      expect(arrow.y).toBeLessThan(WALL_HEIGHT)
      expect(arrow.y).toBeCloseTo(start.y + preview.velocity.y * STEP - .5 * GRAVITY * STEP ** 2, 8)
      expect(arrow.x).toBeCloseTo(start.x + preview.velocity.x * STEP, 8)
      expect(arrow.z).toBeCloseTo(start.z + preview.velocity.z * STEP, 8)
    }
  }
  expect(game.ledger.overWall).toBe(0)
})

it.each([55, 80, 110])('reports the close wall and resolves impact even when the eye clears its top at %i XP', xp => {
  const game = new GameSimulation(574)
  game.actors.length = 1
  game.crystals.length = game.orbs.length = 0
  const wall = 5 * CELL
  game.maze.walls.fill(0)
  for (let i = 0; i < SIZE; i++) game.maze.walls[SIZE * 5 + i] = 1
  const p = Object.assign(game.actors[0], statsFor(xp))
  Object.assign(p, { x: 6.5 * CELL, z: wall - p.radius - .015, yaw: 0, pitch: .06,
    y: 2.115, vy: -.1, charging: true, charge: MAX_CHARGE })
  const camera = () => cameraPose(game.maze, p, Infinity, STEP)
  expect(camera().y).toBeGreaterThan(WALL_HEIGHT)
  const preview = game.sight(p, MAX_CHARGE, camera())
  expect(preview.target.y).toBeGreaterThan(WALL_HEIGHT)
  expect(preview.blocked).toBe(true)
  expect(preview.velocity.y).toBeLessThanOrEqual(0)
  game.step({ yaw: p.yaw, pitch: p.pitch, move: still, draw: true, release: true, camera })
  expect(game.arrows).toHaveLength(0)
  const strike = game.events.find(e => e.type === 'impact')!
  expect(strike.z).toBeLessThan(wall)
  expect(strike.y).toBeLessThan(WALL_HEIGHT)
  expect(game.ledger.overWall).toBe(0)
})

it('converges on the same open-ground point the elevated camera sees', () => {
  const game = new GameSimulation(574)
  game.actors.length = 1
  game.crystals.length = game.orbs.length = 0
  game.maze.walls.fill(0)
  const p = Object.assign(game.actors[0], statsFor(110), { x: 32, z: 32, yaw: 0, pitch: -.31,
    y: 2.115, vy: -.1, charging: true, charge: MAX_CHARGE })
  const camera = () => cameraPose(game.maze, p, Infinity, STEP)
  const preview = game.sight(p, MAX_CHARGE, camera())
  expect(preview.target.y).toBeCloseTo(0, 8)
  expect(preview.blocked || preview.outOfRange).toBe(false)
  game.step({ yaw: p.yaw, pitch: p.pitch, move: still, draw: true, release: true, camera })
  for (let i = 0; i < 45 && game.arrows.length; i++) game.step()
  const strike = game.events.find(e => e.type === 'impact')!
  expect(strike.y).toBeCloseTo(0, 8)
  // The sweep uses the chord of one 60 Hz interval.
  expect(Math.hypot(strike.x - preview.target.x, strike.z - preview.target.z)).toBeLessThan(.003)
})

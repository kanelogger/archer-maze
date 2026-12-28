import { expect, it } from 'vitest'
import { BotController } from '../ai/BotController'
import { MAX_CHARGE, STEP, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { advanceTimers, updateBow } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { distance, rng } from '../core/math'
import { center } from '../core/maze'

function duel() {
  const game = new GameSimulation(33)
  const controller = new BotController(rng(7))
  game.actors.length = 2
  game.orbs.length = game.crystals.length = 0
  const [player, hunter] = game.actors
  const origin = center(game.maze.plazas[0])
  Object.assign(hunter, origin, { yaw: 0, pitch: 0 })
  Object.assign(player, origin, { z: origin.z + 3 })
  function tick() {
    game.tick++
    advanceTimers(hunter)
    const command = controller.update(game).get(hunter.id)!
    hunter.yaw = command.yaw
    hunter.pitch = command.pitch
    updateBow(hunter, command)
    return command
  }
  return { game, tick, origin, player, hunter, controller }
}

it('tracks a strafing opponent without snapping to the lead angle on release', () => {
  const { tick, player, hunter, origin } = duel()
  const releases: number[] = []
  for (let i = 0; i < 180; i++) {
    player.vx = Math.cos(i * STEP * 4) * 7.2
    player.x = origin.x + 1.8 * Math.sin(i * STEP * 4)
    const { yaw, pitch } = hunter
    const command = tick()
    expect(Math.abs(command.yaw - yaw)).toBeLessThanOrEqual(8 * STEP + 1e-8)
    expect(Math.abs(command.pitch - pitch)).toBeLessThanOrEqual(8 * STEP + 1e-8)
    if (command.release) releases.push(i * STEP)
  }
  expect(releases.length).toBeGreaterThanOrEqual(2)
  for (let i = 1; i < releases.length; i++) {
    expect(releases[i] - releases[i - 1]).toBeGreaterThanOrEqual(0.59)
  }
})

it('requires a fresh reaction after even brief cover interrupts the draw', () => {
  const { game, tick, player, hunter, controller } = duel()
  const hidden = game.maze.open
    .map(center)
    .find((point) => distance(hunter, point) < VISION && !hasLineOfSight(game.maze, hunter, point))!
  const exposed = { x: player.x, z: player.z }
  for (let i = 0; i < 60 && !hunter.charging; i++) tick()
  expect(hunter.charging).toBe(true)
  expect(controller.isAlert(hunter.id)).toBe(true)
  Object.assign(player, hidden)
  expect(tick().cancel).toBe(true)
  expect(controller.isAlert(hunter.id)).toBe(false)
  Object.assign(player, exposed)
  for (let i = 0; i < 11; i++) expect(tick().draw).toBe(false)
  for (let i = 0; i < 60 && !hunter.charging; i++) tick()
  expect(hunter.charging).toBe(true)
})

it('chooses reachable armor over a heal behind an enemy, then switches back to offense', () => {
  const { game, tick, hunter, origin } = duel()
  hunter.hp = 1
  game.orbs.push(
    { id: 1, kind: 'heal', x: origin.x, z: origin.z + 4.5 },
    { id: 2, kind: 'armor', x: origin.x, z: origin.z - 4.5 },
  )
  game.tick = 3
  expect(tick().move.z).toBeLessThan(0)
  hunter.armor = 3
  hunter.armorTime = 10
  game.orbs.length = 0
  game.tick += 23
  expect(tick().move.z).toBeGreaterThan(0)
})

it('sidesteps away from a blade instead of rushing into its reach, without firing any sooner', () => {
  const blade = duel()
  const bow = duel()
  blade.player.role = 'assassin'
  for (const match of [blade, bow]) {
    match.player.z = match.origin.z + 4.5
    match.game.tick = 3
  }
  const first = blade.tick()
  expect(first.move.z).toBeLessThan(0)
  expect(Math.abs(first.move.x)).toBeGreaterThan(0.5)
  expect(bow.tick().move.z).toBeGreaterThan(0)
  let shots = 0
  for (let i = 0; i < 120; i++) {
    const { draw, release } = blade.tick()
    expect(bow.tick()).toMatchObject({ draw, release })
    if (release) shots++
  }
  expect(shots).toBeGreaterThanOrEqual(2)
})

it('releases below full charge at mid-to-long range so AI does not trigger full-charge bursts', () => {
  const { game, tick, player, hunter, origin } = duel()
  game.maze.walls.fill(0)
  Object.assign(hunter, origin, { yaw: 0, pitch: 0 })
  Object.assign(player, origin, { z: origin.z + 12 })
  let releaseCharge: number | undefined
  for (let i = 0; i < 120 && releaseCharge === undefined; i++) {
    const prevCharge = hunter.charge
    const command = tick()
    if (command.release) releaseCharge = prevCharge
  }
  expect(releaseCharge).toBeDefined()
  expect(releaseCharge!).toBeLessThan(MAX_CHARGE)
})

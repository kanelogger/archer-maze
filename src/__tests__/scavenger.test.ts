import { expect, it } from 'vitest'
import { BotController } from '../ai/BotController'
import { visible } from '../ai/pathfinding'
import { SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { rng } from '../core/math'
import { center } from '../core/maze'

function plaza() {
  const game = new GameSimulation(35)
  const bot = game.actors[6],
    enemy = game.actors[0]
  const controller = new BotController(rng(72))
  for (const actor of game.actors) if (actor !== bot) actor.hp = 0
  game.crystals.length = game.orbs.length = 0
  const site = game.maze.plazas[0]
  const origin = center(site)
  const relative = (x: number, z: number) => ({ x: origin.x + x, z: origin.z + z })
  Object.assign(bot, origin)
  game.tick = 1 + bot.id * 3
  const plan = () => controller.update(game).get(bot.id)!
  function drop(x: number, z: number, value = 1) {
    const p = relative(x, z)
    game.crystals.push({ ...p, id: game.crystals.length + 1, value, natural: false, age: 1 })
    return p
  }
  return { bot, enemy, site, game, relative, plan, drop }
}

it('prefers a visible cluster over a closer isolated shard', () => {
  const { plan, drop } = plaza()
  drop(-4.5, 0)
  for (const z of [-0.6, -0.2, 0.2, 0.6]) drop(5.5, z)
  expect(plan().move.x).toBeGreaterThan(0.9)
})

it('does not count loot hidden by a corner toward a visible cluster', () => {
  const { game, bot, site, plan, drop } = plaza()
  game.maze.walls[site + SIZE] = 1
  drop(-3, 0)
  const exposed = drop(3, 1.5)
  const hidden = drop(2.5, 3, 25)
  expect(visible(game.maze, bot, exposed)).toBe(true)
  expect(visible(game.maze, bot, hidden)).toBe(false)
  expect(plan().move.x).toBeLessThan(-0.9)
})

it('collects along a safe exit instead of racing through the pursuing opponent', () => {
  const { enemy, relative, drop, plan } = plaza()
  Object.assign(enemy, relative(0, 5.5), { hp: 5 })
  drop(0, 6, 25)
  drop(4.5, 0)
  const command = plan()
  expect(command.move.x).toBeGreaterThan(0.9)
  expect(command.draw || command.release).toBe(false)
})

it('explores an untouched lane before revisiting a recently depleted one', () => {
  const { site, game, bot, plan } = plaza()
  game.maze.walls.fill(1)
  for (const i of [site - 1, site, site + 1, site + 2]) game.maze.walls[i] = 0
  Object.assign(bot, center(site + 1))
  expect(plan().move.x).toBeLessThan(-0.9)
  Object.assign(bot, center(site))
  game.tick += 24
  expect(plan().move.x).toBeLessThan(-0.9)
  game.tick += 24 * 60
  expect(plan().move.x).toBeGreaterThan(0.9)
})

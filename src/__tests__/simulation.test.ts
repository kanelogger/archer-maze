import { describe, expect, it } from 'vitest'
import {
  ARROW_CAP,
  ARROW_TTL,
  BASE_HP,
  CELL,
  CRYSTALS,
  GROWTH_HP,
  isHealing,
  isScheduled,
  LEVELS,
  MATCH_TIME,
  ORB_CAP,
  ORBS,
  SCHEDULED_KINDS,
  SCHEDULED_ORBS,
  SIZE,
  STEP,
  WALL_HEIGHT,
} from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq } from '../core/math'
import { cell } from '../core/maze'
import type { Actor, Maze, Vec2 } from '../core/types'

const seeds = Array.from({ length: 10 }, (_, i) => i + 1)

function inPassage(maze: Maze, p: Vec2) {
  return (
    p.x >= CELL &&
    p.z >= CELL &&
    p.x < CELL * (SIZE - 1) &&
    p.z < CELL * (SIZE - 1) &&
    maze.walls[cell(p)] === 0
  )
}

// Independently check the entire disk, not only the tile under its centre.
function intersectsWall(maze: Maze, bot: Actor) {
  const { x, z, radius } = bot
  for (let row = Math.floor((z - radius) / CELL); row <= Math.floor((z + radius) / CELL); row++) {
    for (let col = Math.floor((x - radius) / CELL); col <= Math.floor((x + radius) / CELL); col++) {
      if (!maze.walls[row * SIZE + col]) continue
      const dx = x - clamp(x, col * CELL, (col + 1) * CELL)
      const dz = z - clamp(z, row * CELL, (row + 1) * CELL)
      if (dx * dx + dz * dz < radius * radius - 1e-6) return true
    }
  }
  return false
}

function simulate(seed: number) {
  const game = new GameSimulation(seed, true)
  const checkpoints = game.actors.map(({ x, z }) => ({ x, z, time: 0 }))
  const pickupSites = new Set<number>()
  const remaining = { armor: 4, speed: 4, heal: 8, leopard: 2 }
  const scheduled = { ...remaining }
  let maxIdle = 0,
    activations = 0,
    shots = 0,
    hits = 0
  const ticks = MATCH_TIME / STEP
  expect(game.actors).toHaveLength(8)
  expect(game.ledger.initial).toBe(8 * LEVELS[0])
  expect(game.ledger.natural).toBe(CRYSTALS.initial)
  for (let i = 1; i <= ticks; i++) {
    if (game.done) throw Error('early finish on tick ' + i)
    game.step()
    const fail = (reason: string) => {
      throw Error('seed ' + seed + ', tick ' + i + ': ' + reason)
    }
    let xp = 0,
      deaths = 0,
      natural = 0
    for (const bot of game.actors) {
      if (!inPassage(game.maze, bot) || intersectsWall(game.maze, bot))
        fail('wall overlap ' + JSON.stringify(bot))
      if (!Number.isFinite(bot.vx + bot.vz + bot.yaw + bot.pitch + bot.hp + bot.charge)) fail('invalid actor')
      if (bot.maxHp !== BASE_HP + bot.growth * GROWTH_HP || bot.hp > bot.maxHp || (!bot.hp && bot.growth))
        fail('invalid growth or health after damage, healing or death')
      const checkpoint = checkpoints[bot.id]
      if (bot.hp <= 0 || distanceSq(bot, checkpoint) >= 1) {
        checkpoint.time = game.time
        checkpoint.x = bot.x
        checkpoint.z = bot.z
      }
      maxIdle = Math.max(maxIdle, game.time - checkpoint.time)
      xp += bot.xp
      deaths += bot.deaths
    }
    for (const arrow of game.arrows) {
      const { x, y, z } = arrow.velocity
      if (
        !inPassage(game.maze, arrow) ||
        !(arrow.y > 0 && arrow.y < WALL_HEIGHT) ||
        !Number.isFinite(x + y + z) ||
        !(arrow.age <= ARROW_TTL)
      )
        fail('invalid arrow')
    }
    for (const crystal of game.crystals) {
      if (!inPassage(game.maze, crystal) || !Number.isFinite(crystal.age)) fail('invalid crystal')
      if (crystal.natural) natural++
      xp += crystal.value
    }
    for (const kind of SCHEDULED_KINDS) scheduled[kind] = 0
    let weighted = 0
    for (const orb of game.orbs) {
      if (!inPassage(game.maze, orb)) fail('invalid orb')
      if (isScheduled(orb.kind)) scheduled[orb.kind]++
      else weighted++
    }
    for (const event of game.events) {
      if (event.type === 'shot') shots++
      if (event.type === 'hurt') hits++
      if (event.type === 'power') {
        if (!event.power) throw Error('missing power kind')
        if (isScheduled(event.power)) remaining[event.power]--
        if (isHealing(event.power)) continue
        if (event.power === 'growth' && event.value) fail('growth converted to XP')
        pickupSites.add(cell(event))
        if (!event.value) activations++
      }
    }
    // Count from pickups independently of the current ground stock, including pickups on refill ticks.
    for (const kind of SCHEDULED_KINDS) {
      const { interval, cap } = SCHEDULED_ORBS[kind]
      if (game.time % interval === 0) remaining[kind] = cap
      if (scheduled[kind] !== remaining[kind]) fail(kind + ' supply mismatch')
    }
    const ledger = game.ledger
    const expected =
      ledger.initial + ledger.natural + ledger.converted + ledger.minted - ledger.lost - ledger.expired
    if (xp !== expected || ledger.minted > deaths) fail('XP accounting mismatch')
    if (
      game.arrows.length > ARROW_CAP ||
      game.orbs.length > ORB_CAP ||
      weighted > ORBS.cap ||
      natural > CRYSTALS.cap ||
      game.crystals.length > CRYSTALS.cap + 25 * deaths
    )
      fail('entity cap exceeded')
  }

  expect(game.ledger.overWall).toBe(0)
  expect(maxIdle).toBeLessThan(6)
  expect(shots).toBeGreaterThan(hits)
  expect(hits).toBeGreaterThan(0)
  // Average at least one effective combat buff per archer per minute, excluding healing and XP conversions.
  expect(activations).toBeGreaterThanOrEqual(game.actors.length * MATCH_TIME / 60)
  expect(pickupSites.size).toBeGreaterThanOrEqual(2 * ORBS.cap)
  expect(game.actors.reduce((n, a) => n + a.kills, 0)).toBeGreaterThan(0)
  expect(game.time).toBe(300)
  expect(game.done).toBe(true)
  game.step()
  expect(game.time).toBe(300)
  return game.rankings().map(({ xp, level }) => ({ xp, level }))
}

function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return (sorted[mid - 1] + sorted[mid]) / 2
}

describe('eight archers at 60 Hz for five minutes', () => {
  const runs = new Map<number, ReturnType<typeof simulate>>()
  function result(seed: number) {
    if (!runs.has(seed)) runs.set(seed, simulate(seed))
    return runs.get(seed)!
  }

  it.each(seeds)('seed %i is stable and conserves XP on every step', (seed) => {
    expect(result(seed)).toHaveLength(8)
  })

  it('meets progression targets over ten independent matches', () => {
    const scores = seeds.map(result)
    const winners = scores.map((rows) => rows[0].xp)
    const levels = scores.flatMap((rows) => rows.map((bot) => bot.level))
    expect(median(winners)).toBeGreaterThanOrEqual(55)
    expect(winners.filter((xp) => xp >= 80).length).toBeGreaterThanOrEqual(3)
    expect(median(levels)).toBeGreaterThanOrEqual(2)
    expect(median(levels)).toBeLessThanOrEqual(3)
  })
})

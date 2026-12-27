import { describe, expect, it } from 'vitest'
import { CELL, VISION } from '../config/balance'
import { BotController } from '../ai/BotController'
import { findPath, planningTurn, visible } from '../ai/pathfinding'
import { GameSimulation } from '../core/GameSimulation'
import { hasLineOfSight } from '../core/collision'
import { advanceTimers, updateBow } from '../core/combat'
import { distance, rng } from '../core/math'
import { center, createMaze, distances, neighbors } from '../core/maze'

describe('bot navigation', () => {
  it.each([1, 11, 31])('finds shortest walks through passages in maze %i', (seed) => {
    const maze = createMaze(rng(seed))
    for (const start of maze.plazas) {
      const shortest = distances(maze, [start])
      for (const goal of maze.open) {
        const path = findPath(maze, start, goal)
        expect(path.length * CELL).toBe(shortest[goal])
        let previous = start
        for (const next of path) {
          if (!neighbors(maze, previous).includes(next)) throw Error('illegal step through a wall')
          previous = next
        }
        expect(previous).toBe(goal)
      }
      expect(findPath(maze, start, 0)).toEqual([])
    }
  })

  it('shares LOS with the simulation and excludes targets beyond the perception radius', () => {
    const maze = createMaze(rng(37))
    const points = maze.open.map(center)
    let obscured = 0,
      distant = 0,
      seen = 0
    for (const eye of points) {
      for (const target of points) {
        const clear = hasLineOfSight(maze, eye, target)
        const near = distance(eye, target) <= VISION
        if (visible(maze, eye, target) !== (near && clear)) throw Error('visibility mismatch')
        if (near && !clear) obscured++
        if (near && clear) seen++
        if (!near && clear) distant++
      }
    }
    expect(Math.min(obscured, seen, distant)).toBeGreaterThan(0)
  })

  it('allocates one turn per bot every 24 ticks, at most one A* search per tick', () => {
    const turns = Array<number>(8).fill(0)
    for (let tick = 1; tick <= 120; tick++) {
      const due = turns.map((_, id) => planningTurn(tick, id))
      expect(due.filter(Boolean).length).toBeLessThanOrEqual(1)
      due.forEach((plan, id) => {
        if (plan) turns[id]++
      })
    }
    expect(turns).toEqual(Array(8).fill(5))
  })

  it('charges at range and lowers the bow if the target ducks behind cover', () => {
    const game = new GameSimulation(33)
    const controller = new BotController(rng(7))
    game.actors.length = 2
    game.crystals.length = game.orbs.length = 0
    const [player, hunter] = game.actors
    const plaza = game.maze.plazas[0]
    Object.assign(hunter, center(plaza - 1))
    const exposed = center(plaza + 1)
    const hidden = game.maze.open
      .map(center)
      .find((point) => distance(hunter, point) < VISION && !hasLineOfSight(game.maze, hunter, point))!
    function tick() {
      game.tick++
      advanceTimers(hunter)
      const commands = controller.update(game)
      if (commands.has(player.id)) throw Error('AI overrides player input')
      const command = commands.get(hunter.id)!
      hunter.yaw = command.yaw
      return updateBow(hunter, command)
    }
    Object.assign(player, hidden)
    for (let i = 0; i < 90; i++) {
      expect(tick()).toBeNull()
      expect(hunter.charging).toBe(false)
    }
    Object.assign(player, exposed)
    for (let i = 0; i < 90 && !hunter.charging; i++) tick()
    expect(hunter.charging).toBe(true)
    Object.assign(player, hidden)
    expect(tick()).toBeNull()
    expect(hunter.charging).toBe(false)
    Object.assign(player, exposed)
    let charge: number | null = null
    for (let i = 0; i < 150 && charge === null; i++) charge = tick()
    expect(charge).toBeGreaterThanOrEqual(0.4)
  })
})

import { describe, expect, it } from 'vitest'
import { CRYSTALS, DROP_DELAY, MAGNET, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { distance, forward } from '../core/math'
import { cell } from '../core/maze'
import { statsFor } from '../core/progression'
import type { Command } from '../core/types'

const idle: Command = { yaw: 0, pitch: 0, draw: false, release: false, move: { x: 0, z: 0 } }

describe('match flow', () => {
  it('produces identical worlds, loot, positions and events for an identical input sequence', () => {
    const a = new GameSimulation(60)
    const b = new GameSimulation(60)
    expect(a.crystals).toHaveLength(CRYSTALS.initial)
    expect(a.orbs.map(cell)).toEqual(a.maze.plazas)
    for (let i = 0; i < 800; i++) {
      const command = { ...idle, draw: i % 60 === 0, release: i % 60 === 45 }
      a.step(command)
      b.step(command)
      expect(b.events).toEqual(a.events)
    }
    expect(b.actors).toEqual(a.actors)
    expect(b.arrows).toEqual(a.arrows)
    expect(b.crystals).toEqual(a.crystals)
    expect(b.orbs).toEqual(a.orbs)
    expect(b.ledger).toEqual(a.ledger)
  })

  it('breaks ties by kills, fewer deaths, then earliest score', () => {
    const game = new GameSimulation(42)
    const [a, b, c, d, e] = game.actors
    a.kills = 2
    b.kills = 2
    b.deaths = 1
    c.kills = 2
    c.deaths = 1
    b.scoreTime = 20
    c.scoreTime = 10
    d.kills = 1
    e.xp = 11
    expect(game.rankings().slice(0, 5)).toEqual([e, a, c, b, d])
    expect(game.actors[0]).toBe(a)
  })

  it('cancels a draw on pause and records the damage of a claw shot at release', () => {
    const game = new GameSimulation(101)
    const a = game.actors[0]
    const draw = { ...idle, draw: true, yaw: a.yaw }
    game.step(draw)
    expect(a.charging).toBe(true)
    game.cancelDraw()
    game.step({ ...draw, draw: false, release: true })
    expect(game.arrows).toHaveLength(0)
    a.claw = true
    game.step({ ...draw, release: true })
    expect(game.arrows[0]).toMatchObject({ owner: 0, damage: 2 })
    expect(game.events).toContainEqual(expect.objectContaining({ type: 'shot', actor: 0 }))
  })

  it('uses a fixed pickup radius, flies toward a level-six player at 14 m/s, and expires old drops', () => {
    const game = new GameSimulation(61)
    const player = game.actors[0]
    Object.assign(player, statsFor(110))
    const dir = forward(player.yaw)
    const at = (range: number) => ({
      x: player.x + dir.x * range,
      z: player.z + dir.z * range,
      id: 7000 + range,
      age: 0,
      natural: true,
      value: 1,
    })
    const near = at(MAGNET - 0.01)
    const far = at(MAGNET + 0.01)
    game.crystals.splice(0, game.crystals.length, near, far, {
      ...at(4),
      natural: false,
      value: 25,
      age: CRYSTALS.ttl - STEP,
    })
    game.step()
    expect(distance(player, near)).toBeCloseTo(MAGNET - 0.01 - 14 * STEP)
    expect(distance(player, far)).toBeCloseTo(MAGNET + 0.01)
    expect(game.ledger.expired).toBe(25)
    for (let i = 0; i < 8; i++) game.step()
    expect(player.xp).toBe(111)
    expect(game.crystals).toEqual([far])
  })

  it('converts a duplicate orb into XP and levels without healing', () => {
    const game = new GameSimulation(15)
    const a = game.actors[0]
    a.claw = true
    a.hp = 2
    a.xp = 19
    game.orbs.push({ id: 345, x: a.x, z: a.z, kind: 'claw' })
    game.step()
    expect(a).toMatchObject({ hp: 2, xp: 21, level: 2, scale: 1.1 })
    expect(game.ledger.converted).toBe(2)
    expect(game.events.filter((e) => e.actor === 0).map((e) => e.type)).toEqual(['power', 'xp', 'level'])
  })

  it.each([
    [10, 1, 1, 0],
    [58, 25, 0, 23],
    [124, 58, 0, 56],
  ])(
    'handles lethal hits at %i XP, scattering, accounting and protected respawn',
    (xp, drops, minted, lost) => {
      const game = new GameSimulation(7)
      const [victim, killer] = game.actors
      Object.assign(victim, statsFor(xp), { hp: 1 })
      const { x, z } = victim
      game.arrows.push({
        id: 999,
        age: 0,
        owner: killer.id,
        damage: 1,
        x,
        y: 1,
        z,
        velocity: { x: 1, y: 0, z: 0 },
      })
      game.step()
      expect(killer.kills).toBe(1)
      expect(victim).toMatchObject({ xp: 10, deaths: 1, hp: 0, respawn: 2 })
      expect(game.ledger).toMatchObject({ minted, lost })
      expect(game.events.some((e) => e.type === 'kill' && e.actor === 0 && e.source === 1)).toBe(true)
      for (let i = 1; i < DROP_DELAY / STEP; i++) game.step()
      const shards = game.crystals.filter((c) => !c.natural)
      expect(shards.reduce((sum, c) => sum + c.value, 0)).toBe(drops)
      expect(shards.every((c) => distance(c, victim) <= 1.5)).toBe(true)
      for (let i = DROP_DELAY / STEP; i < 120; i++) game.step()
      expect(victim.hp).toBe(0)
      game.step()
      expect(victim).toMatchObject({ hp: 5, xp: 10, invulnerable: 3 })
      expect(distance(victim, { x, z })).toBeGreaterThan(0)
    },
  )
})

import { describe, expect, it } from 'vitest'
import {
  CELL, CRYSTALS, DROP_DELAY, isScheduled, MAGNET, MAX_CHARGE, ORB_CAP, ORBS, type ScheduledPower, STEP,
} from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { applyPower } from '../core/combat'
import { distance, forward } from '../core/math'
import { cell, center, distances, onRing } from '../core/maze'
import { statsFor } from '../core/progression'
import type { Command, Orb } from '../core/types'

const idle: Command = { yaw: 0, pitch: 0, draw: false, release: false, move: { x: 0, z: 0 } }
const isWeighted = (orb: Orb) => !isScheduled(orb.kind)

describe('match flow', () => {
  it('produces identical worlds, loot, positions and events for an identical input sequence', () => {
    const a = new GameSimulation(60)
    const b = new GameSimulation(60)
    expect(a.crystals).toHaveLength(CRYSTALS.initial)
    expect(a.orbs.filter(isWeighted)).toHaveLength(ORBS.initial)
    for (let i = 0; i < 61 / STEP; i++) {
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

  it('starts with separated orbs on every plaza and around the perimeter, clear of spawns and gems', () => {
    const locations = {
      armor: new Set<number>(), speed: new Set<number>(), heal: new Set<number>(), leopard: new Set<number>(),
    }
    for (let seed = 0; seed < 64; seed++) {
      const game = new GameSimulation(seed)
      const sites = game.orbs.map(cell)
      const weighted = game.orbs.filter(isWeighted).map(cell)
      const occupied = new Set([...game.actors.map(cell), ...game.crystals.map(cell)])
      expect(weighted).toHaveLength(9)
      expect(game.orbs.filter((o) => o.kind === 'armor')).toHaveLength(4)
      expect(game.orbs.filter((o) => o.kind === 'speed')).toHaveLength(4)
      expect(game.orbs.filter((o) => o.kind === 'heal')).toHaveLength(8)
      expect(game.orbs.filter((o) => o.kind === 'leopard')).toHaveLength(2)
      expect(weighted).toEqual(expect.arrayContaining(game.maze.plazas))
      expect(sites.some((i) => occupied.has(i))).toBe(false)
      expect(weighted.filter(onRing).length).toBeGreaterThanOrEqual(2)
      for (const orb of game.orbs) if (isScheduled(orb.kind)) locations[orb.kind].add(cell(orb))
      for (const [index, i] of sites.entries()) {
        expect(distances(game.maze, sites.slice(0, index))[i]).toBeGreaterThanOrEqual(3 * CELL)
      }
    }
    for (const spots of Object.values(locations)) {
      expect(spots.size).toBeGreaterThan(32)
      expect([...spots].some(onRing)).toBe(true)
      expect([...spots].some((i) => !onRing(i))).toBe(true)
    }
  })

  it('keeps weighted batches and their cap independent of a full scheduled supply', () => {
    const game = new GameSimulation(7)
    game.actors.length = 1 // Leave all orbs untouched until the cap is reached.
    const scheduled = game.orbs.filter((o) => isScheduled(o.kind))
    function waitForBatch(minDelay = ORBS.min) {
      const before = game.orbs.filter(isWeighted).length
      const start = game.tick
      const deadline = start + Math.ceil(ORBS.max / STEP)
      while (game.orbs.length === before + scheduled.length && game.tick < deadline) game.step()
      expect(game.tick - start).toBeGreaterThanOrEqual(minDelay / STEP)
      const weighted = game.orbs.filter(isWeighted)
      expect(weighted).toHaveLength(Math.min(before + ORBS.batch, ORBS.cap))
      expect(game.orbs.filter((o) => isScheduled(o.kind))).toEqual(scheduled)
      const occupied = new Set([...game.actors.map(cell), ...game.crystals.map(cell)])
      expect(weighted.slice(before).every((o) => !occupied.has(cell(o)))).toBe(true)
    }
    while (game.orbs.filter(isWeighted).length < ORBS.cap) waitForBatch()
    expect(game.orbs).toHaveLength(ORB_CAP)
    const full = game.orbs.slice()
    for (let i = 0; i < ORBS.max / STEP; i++) game.step()
    expect(game.orbs).toEqual(full)
    game.orbs.splice(0, game.orbs.length, ...scheduled)
    // A full pool may be partway through a refill interval when the last orb is taken.
    waitForBatch(0)
    for (let i = 0; i < 4; i++) {
      game.orbs.splice(0, game.orbs.length, ...scheduled)
      waitForBatch()
      expect(game.orbs.filter(isWeighted).some((o) => !game.maze.plazas.includes(cell(o)))).toBe(true)
    }
  })

  it('tops up only missing scheduled orbs at 30 and 60 seconds, keeping unclaimed ones in place', () => {
    const game = new GameSimulation(58)
    game.actors.length = 1
    const supplies = () => game.orbs.filter((o) => isScheduled(o.kind))
    function pick(kind: ScheduledPower) {
      const { x, z } = game.orbs.find(o => o.kind === kind)!
      Object.assign(game.actors[0], { x, z })
      game.step()
      expect(game.events.some((e) => e.type === 'power' && e.power === kind)).toBe(true)
    }
    function checkRefill(at: number, packs: number, leopards: number) {
      const kept = supplies().map((o) => ({ ...o }))
      while (game.tick < at / STEP - 1) game.step()
      expect(supplies()).toEqual(kept)
      const weighted = game.orbs.filter(isWeighted)
      expect(weighted).toHaveLength(ORBS.cap)
      game.step()
      expect(game.time).toBe(at)
      expect(supplies()).toEqual(expect.arrayContaining(kept))
      expect(supplies().filter((o) => o.kind === 'armor')).toHaveLength(4)
      expect(supplies().filter((o) => o.kind === 'speed')).toHaveLength(4)
      expect(supplies().filter((o) => o.kind === 'heal')).toHaveLength(packs)
      expect(supplies().filter((o) => o.kind === 'leopard')).toHaveLength(leopards)
      expect(game.orbs.filter(isWeighted)).toEqual(weighted)
      const occupied = new Set([...game.actors.map(cell), ...game.crystals.map(cell)])
      expect(new Set(game.orbs.map(cell)).size).toBe(game.orbs.length)
      expect(supplies().every((o) => !occupied.has(cell(o)))).toBe(true)
    }
    for (let i = 0; i < 5; i++) pick('heal')
    pick('leopard')
    pick('armor')
    pick('speed')
    pick('speed')
    checkRefill(30, 8, 1)
    pick('heal')
    pick('armor')
    pick('speed')
    checkRefill(60, 8, 2)
    checkRefill(120, 8, 2) // All pools full, no rerolls.
  })

  it('uses the last free tile when loot leaves no room for the usual three-tile spacing', () => {
    const game = new GameSimulation(9)
    game.actors.length = 1
    while (game.tick < 30 / STEP - 1) game.step()
    game.orbs.splice(game.orbs.findIndex((o) => o.kind === 'heal'), 1)
    const nearest = distances(game.maze, game.orbs.map(cell))
    const player = cell(game.actors[0])
    const free = game.maze.open.find((i) => i !== player && nearest[i] === CELL)!
    game.crystals.length = 0
    for (const i of game.maze.open) {
      if (i === player || i === free || nearest[i] === 0) continue
      game.crystals.push({ id: 1000 + i, ...center(i), value: 1, natural: false, age: 1 })
    }
    game.step()
    expect(game.orbs).toHaveLength(ORB_CAP)
    expect(game.orbs.some((o) => o.kind === 'heal' && cell(o) === free)).toBe(true)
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
    player.hp = 2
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
    expect(player.hp).toBe(2)
    expect(game.crystals).toEqual([far])
  })

  it('fully heals on a level gained from duplicate orb XP', () => {
    const game = new GameSimulation(15)
    const a = game.actors[0]
    a.claw = true
    a.hp = 2
    a.xp = 19
    game.orbs.push({ id: 345, x: a.x, z: a.z, kind: 'claw' })
    game.step()
    expect(a).toMatchObject({ hp: 5, maxHp: 5, xp: 21, level: 2, scale: 1.1 })
    expect(game.ledger.converted).toBe(2)
    expect(game.events.filter((e) => e.actor === 0).map((e) => e.type)).toEqual(['power', 'xp', 'level'])
  })

  it('keeps repeated growth out of the XP ledger and fills all stacked hearts on level-up', () => {
    const game = new GameSimulation(57)
    const a = game.actors[0]
    applyPower(a, 'armor')
    Object.assign(a, { hp: 1, armor: 1, armorTime: 3, xp: 18 })
    game.crystals.length = 0
    for (let stack = 1; stack <= 3; stack++) {
      game.orbs.push({ id: 700 + stack, x: a.x, z: a.z, kind: 'growth' })
      game.step()
      expect(a).toMatchObject({ growth: stack, hp: 1 + stack, maxHp: 5 + stack, xp: 18 })
      expect(game.events.filter(e => e.actor === 0).map(e => e.type)).toEqual(['power'])
    }
    expect(game.ledger.converted).toBe(0)
    for (const id of [704, 705]) {
      game.crystals.push({ id, x: a.x, z: a.z, natural: true, age: 0, value: 1 })
      game.step()
      if (id === 704) expect(a).toMatchObject({ xp: 19, level: 1, hp: 4 })
    }
    expect(a).toMatchObject({ xp: 20, level: 2, growth: 3, hp: 8, maxHp: 8, armor: 1 })
    expect(a.armorTime).toBeCloseTo(3 - 5 * STEP)
  })

  it('restores a bot to full health when one dropped crystal grants several levels', () => {
    const game = new GameSimulation(58)
    const bot = game.actors[1]
    bot.hp = 1
    game.crystals.length = 0
    game.crystals.push({ id: 703, x: bot.x, z: bot.z, natural: false, age: 1, value: 25 })
    game.step()
    expect(bot).toMatchObject({ xp: 35, level: 3, hp: 5, maxHp: 5 })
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

  it('applies full-charge bonus damage and emits charged hurt events with and without claw', () => {
    const game = new GameSimulation(102)
    game.actors.length = 2
    game.orbs.length = game.crystals.length = 0
    const [shooter, target] = game.actors
    const origin = center(game.maze.plazas[0])
    Object.assign(shooter, origin, { yaw: 0, pitch: 0 })
    const dir = forward(shooter.yaw)

    // Near-full draw (one step short): 1 dmg, charged: false
    Object.assign(shooter, { charging: true, charge: MAX_CHARGE - STEP, cooldown: 0, claw: false })
    game.step({ ...idle, yaw: 0, pitch: 0, release: true })
    expect(game.arrows[0]).toMatchObject({ owner: 0, damage: 1, charged: false, claw: false })
    game.arrows.length = 0

    // Full draw without claw: 2 dmg, charged: true, hurt event carries charged: true
    Object.assign(shooter, { charging: true, charge: MAX_CHARGE, cooldown: 0, claw: false })
    Object.assign(target, { x: shooter.x + dir.x * 2, z: shooter.z + dir.z * 2, hp: 5, invulnerable: 0 })
    let hurt
    for (let i = 0; i < 4 && !hurt; i++) {
      game.step(i === 0 ? { ...idle, yaw: 0, pitch: 0, release: true } : idle)
      hurt = game.events.find((e) => e.type === 'hurt' && e.actor === 1)
    }
    expect(hurt).toMatchObject({ type: 'hurt', actor: 1, value: 2, charged: true })
    expect(target.hp).toBe(3)

    // Full draw with claw: 3 dmg, charged: true, claw: true
    Object.assign(shooter, { charging: true, charge: MAX_CHARGE, cooldown: 0, claw: true })
    hurt = undefined
    for (let i = 0; i < 4 && !hurt; i++) {
      game.step(i === 0 ? { ...idle, yaw: 0, pitch: 0, release: true } : idle)
      hurt = game.events.find((e) => e.type === 'hurt' && e.actor === 1)
    }
    expect(hurt).toMatchObject({ type: 'hurt', actor: 1, value: 3, charged: true })
    expect(target.hp).toBe(0)
  })
})

import { expect, it } from 'vitest'
import { BASE_HP, CELL, LEVELS, MATCH_TIME, MAX_CHARGE, PROTECTION, RESPAWN, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { hasLineOfSight } from '../core/collision'
import { distance, forward } from '../core/math'
import { cell, center, distances } from '../core/maze'
import type { Actor, Command, Role } from '../core/types'

function duel(first: Role, second: Role, seed = 23) {
  return new GameSimulation(seed, false, 'archer', [
    { name: '阿青', role: first }, { name: '小石', role: second },
  ])
}

function input({ yaw, pitch }: Actor): Command {
  return { yaw, pitch, move: { x: 0, z: 0 }, draw: false, release: false }
}

it('uses two named seats with independent controls and never sends a bot to fill an idle seat', () => {
  const g = duel('assassin', 'archer')
  expect(g.actors).toMatchObject([
    { id: 0, name: '阿青', role: 'assassin' }, { id: 1, name: '小石', role: 'archer' },
  ])
  expect(g.history.series).toHaveLength(2)
  expect(g.history.role).toBe('assassin')
  expect(g.ledger.initial).toBe(2 * LEVELS[0])
  const [a, b] = g.actors
  const initial = [{ ...a }, { ...b }]
  for (let i = 0; i < 60; i++) g.stepDuel([undefined, undefined])
  expect(g.actors).toEqual(initial)
  g.stepDuel([{ ...input(a), move: { x: 1, z: 0 } }, { ...input(b), draw: true }])
  expect(a.x).toBeGreaterThan(initial[0].x)
  expect(b.x).toBe(initial[1].x)
  expect(b.charging).toBe(true)
  g.stepDuel([undefined, undefined])
  expect(a.vx).toBe(0)
  expect(b.charging).toBe(false)
  expect(g.arrows).toHaveLength(0)
})

it('reconstructs both shoulder views on the host and lands simultaneous charged opening shots', () => {
  for (let seed = 0; seed < 16; seed++) {
    const g = duel('archer', 'archer', seed)
    const [a, b] = g.actors
    expect(distance(a, b)).toBe(2 * CELL)
    expect(hasLineOfSight(g.maze, a, b)).toBe(true)
    const draw = g.actors.map(actor => ({ ...input(actor), draw: true }))
    for (let step = 0; step < Math.round(MAX_CHARGE / STEP); step++) g.stepDuel(draw)
    g.stepDuel(draw.map(c => ({
      ...c, release: true, camera: () => { throw Error('Client camera must be ignored') },
    })))
    expect(g.arrows.map(arrow => arrow.owner)).toEqual([0, 1])
    for (let step = 0; step < 15; step++) g.stepDuel([])
    expect(g.actors.map(actor => actor.hp)).toEqual([BASE_HP - 2, BASE_HP - 2])
  }
})

it.each([1, 3, 5])('lands both committed strokes when a symmetric duel turns lethal at %i HP', hp => {
  const game = duel('assassin', 'assassin')
  game.crystals.length = game.orbs.length = 0
  const p = center(game.maze.plazas[0])
  for (const a of game.actors) Object.assign(a, p, { hp, z: p.z + (a.id ? 1 : -1) })
  const attacks = game.actors.map(a => ({ ...input(a), held: true }))
  const ticks = 1 + 15 * Math.floor(hp / 2)
  for (let i = 0; i < ticks; i++) game.stepDuel(attacks)
  expect(game.events.map(e => e.type)).toEqual(['slash', 'slash', 'hurt', 'kill', 'hurt', 'kill'])
  for (const a of game.actors) {
    expect(a).toMatchObject({ hp: 0, kills: 1, deaths: 1, respawn: RESPAWN })
    expect(game.events.find(e => e.type === 'kill' && e.actor === a.id)?.source).toBe(1 - a.id)
  }
  expect(game.history).toMatchObject({ slashes: Math.ceil(hp / 2), hits: Math.ceil(hp / 2), chain: 0 })
  expect(game.crystals.reduce((sum, c) => sum + c.value, 0)).toEqual(game.ledger.minted)
})

it('preserves the claw of the second attacker through simultaneous death and pickup', () => {
  const game = duel('assassin', 'assassin')
  const [a, b] = game.actors
  const p = center(game.maze.plazas[0])
  Object.assign(a, p, { hp: 3, z: p.z - 1 })
  Object.assign(b, p, { hp: 2, z: p.z + 1 })
  game.crystals.length = game.orbs.length = 0
  game.orbs.push({ id: 3000, kind: 'claw', x: b.x, z: b.z })
  game.stepDuel(game.actors.map(a => ({ ...input(a), held: true })))
  expect(game.events.filter(e => e.type === 'hurt').map(e => e.value)).toEqual([2, 3])
  expect(a.hp + b.hp).toBe(0)
  expect(b.claw).toBe(false)
})

it.each(['archer', 'assassin'] as const)('plants the boots when two %s players drive into each other', role => {
  const game = duel(role, role)
  game.crystals.length = game.orbs.length = 0
  const p = center(game.maze.plazas[0])
  const [a, b] = game.actors
  for (const actor of game.actors) Object.assign(actor, p, { z: p.z + (actor.id ? actor.radius : -actor.radius) })
  for (let tick = 0; tick < 30; tick++) {
    game.stepDuel(game.actors.map(actor => ({ ...input(actor), move: { x: 0, z: actor.id ? -1 : 1 } })))
    for (const actor of game.actors) expect(Math.hypot(actor.vx, actor.vz)).toBeLessThan(1e-8)
    expect(distance(a, b)).toBeCloseTo(a.radius + b.radius, 7)
  }
})

it('transfers denied separation to the moving player when the other is pinned against a wall', () => {
  const game = duel('archer', 'assassin')
  game.crystals.length = game.orbs.length = 0
  const [a, b] = game.actors
  Object.assign(a, { x: 1.5 * CELL, z: CELL + a.radius })
  Object.assign(b, { x: a.x, z: a.z + a.radius + b.radius })
  for (let tick = 0; tick < 30; tick++) {
    game.stepDuel([undefined, { ...input(b), move: { x: 0, z: -1 } }])
    expect(a.z).toBeCloseTo(CELL + a.radius, 7)
    expect(b.vz).toBeCloseTo(0, 7)
    expect(distance(a, b)).toBeCloseTo(a.radius + b.radius, 7)
  }
})

it.each([0, 1])('lets seat %i earn a melee kill and respawns the opponent nearby under protection', id => {
  const g = id ? duel('archer', 'assassin') : duel('assassin', 'archer')
  const attacker = g.actors[id], victim = g.actors[1 - id]
  const rush = { ...input(attacker), move: forward(attacker.yaw) }
  const slash = { ...input(attacker), held: true }
  for (let tick = 0; tick < 120 && victim.hp; tick++) {
    const action = distance(attacker, victim) > 2.5 ? rush : slash
    g.stepDuel(id ? [undefined, action] : [action, undefined])
  }
  expect(g.events).toContainEqual(expect.objectContaining({ type: 'kill', source: id, actor: victim.id }))
  expect(attacker.kills).toBe(1)
  expect(victim).toMatchObject({ deaths: 1, hp: 0, respawn: RESPAWN })
  for (let tick = 0; tick < Math.round(RESPAWN / STEP); tick++) g.stepDuel([])
  expect(g.events).toContainEqual(expect.objectContaining({ type: 'respawn', actor: victim.id }))
  expect(victim).toMatchObject({ hp: BASE_HP, invulnerable: PROTECTION, role: 'archer' })
  expect(distance(attacker, victim)).toBeGreaterThanOrEqual(2 * CELL)
  expect(distances(g.maze, [cell(attacker)])[cell(victim)]).toBeLessThanOrEqual(5 * CELL)
  expect(hasLineOfSight(g.maze, attacker, victim)).toBe(false)
})

it('stops both seats at the same five-minute boundary', () => {
  const g = duel('assassin', 'archer')
  for (let step = 0; step < Math.round(MATCH_TIME / STEP); step++) g.stepDuel([])
  expect(g.done).toBe(true)
  g.stepDuel(g.actors.map(a => ({ ...input(a), held: true, draw: true })))
  expect(g.time).toBe(MATCH_TIME)
  expect(g.events).toHaveLength(0)
  expect(g.actors[1].charging).toBe(false)
})

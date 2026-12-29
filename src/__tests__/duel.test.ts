import { expect, it } from 'vitest'
import { BASE_HP, CELL, LEVELS, MATCH_TIME, MAX_CHARGE, PROTECTION, RESPAWN, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { hasLineOfSight } from '../core/collision'
import { distance, forward } from '../core/math'
import { cell, distances } from '../core/maze'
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

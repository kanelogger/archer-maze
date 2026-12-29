import { expect, it } from 'vitest'
import { GameSimulation } from '../core/GameSimulation'
import { LEVELS, MATCH_TIME, STEP } from '../config/balance'
import { MatchHistory } from '../core/MatchHistory'
import { createActor } from '../core/combat'
import { recap } from '../ui/Recap'

it('accounts for a pickup followed by lethal damage within the same tick', () => {
  const h = new MatchHistory(2)
  const a = createActor(0, 'player', { x: 0, z: 0 }, 0)
  h.update(
    60,
    [a],
    [
      { actor: 0, x: 0, z: 0, type: 'xp', value: 25 },
      { actor: 0, x: 0, z: 0, type: 'kill', source: 1 },
    ],
  )
  expect(h.peak).toEqual(35)
  expect(h.lost).toEqual(25)
  expect(h.deaths).toEqual([1])
  expect(h.series[0][1]).toBe(10)
})

it('records exactly 301 snapshots and reconciles damage, deaths, shots and score', () => {
  const g = new GameSimulation(36, true)
  const h = g.history
  let shots = 0,
    hits = 0
  while (!g.done) {
    g.step()
    shots += g.events.filter((e) => e.type === 'shot' && !e.actor).length
    hits += g.events.filter((e) => e.type === 'hurt' && e.source === 0).length
    if (g.tick % Math.round(1 / STEP) === 0) {
      for (const a of g.actors) expect(h.series[a.id][Math.round(g.time)]).toBe(a.xp)
    }
  }
  expect(h.shots).toBe(shots)
  expect(h.hits).toBe(hits)
  expect(h.deaths.length).toBe(g.actors[0].deaths)
  expect(h.series[0].length).toBe(MATCH_TIME + 1)
  expect(LEVELS[0] + h.earned - h.lost).toBe(g.actors[0].xp)
  expect(h.peak).toBeGreaterThanOrEqual(Math.max(...h.series[0]))
  expect(recap(h, g.rankings())).not.toMatch(/NaN|Infinity|undefined/)
})

it('deduplicates multi-target assassin cleaves per slash and tracks hitTargets separately', () => {
  const h = new MatchHistory(4)
  h.setRole('assassin')
  const a = createActor(0, 'player', { x: 0, z: 0 }, 0, 'assassin')
  // Stray hurt before any slash never inflates hits above slashes.
  h.update(1, [a], [{ actor: 1, source: 0, x: 1, z: 0, type: 'hurt', value: 2 }])
  expect(h).toMatchObject({ slashes: 0, hits: 0, hitTargets: 1 })
  // Single slash hitting 2 targets counts as 1 hit slash and 2 hitTargets.
  h.update(
    2,
    [a],
    [
      { actor: 0, x: 0, z: 0, type: 'slash', yaw: 0, side: 1 },
      { actor: 1, source: 0, x: 1, z: 0, type: 'hurt', value: 2 },
      { actor: 2, source: 0, x: -1, z: 0, type: 'hurt', value: 2 },
    ],
  )
  expect(h).toMatchObject({ slashes: 1, hits: 1, hitTargets: 3 })
  // Whiff slash increments slashes only.
  h.update(3, [a], [{ actor: 0, x: 0, z: 0, type: 'slash', yaw: 0, side: -1 }])
  expect(h).toMatchObject({ slashes: 2, hits: 1, hitTargets: 3 })
  // Two slashes in the same tick reset deduplication independently.
  h.update(
    4,
    [a],
    [
      { actor: 0, x: 0, z: 0, type: 'slash', yaw: 0, side: 1 },
      { actor: 1, source: 0, x: 1, z: 0, type: 'hurt', value: 2 },
      { actor: 0, x: 0, z: 0, type: 'slash', yaw: 0, side: -1 },
      { actor: 2, source: 0, x: -1, z: 0, type: 'hurt', value: 2 },
      { actor: 3, source: 0, x: 0, z: 1, type: 'hurt', value: 2 },
    ],
  )
  expect(h).toMatchObject({ slashes: 4, hits: 3, hitTargets: 6 })
  expect(h.hits).toBeLessThanOrEqual(h.slashes)
})

it('keeps the five-second chain, HUD and recap in sync without carrying kills across death', () => {
  const h = new MatchHistory(3)
  const player = createActor(0, '你', { x: 0, z: 0 }, 0)
  const rival = createActor(1, '夜枭', { x: 0, z: 0 }, 0)
  const actors = [player, rival]
  const kill = { actor: 1, source: 0, x: 1, z: 0, type: 'kill' as const }
  player.hp = 1
  h.update(60, actors, [kill])
  expect(h.clutch).toBe(true)
  player.armor = 1
  h.update(360, actors, [kill, { ...kill, actor: 2 }])
  expect(h).toMatchObject({ chain: 3, bestChain: 3, bestChainAt: 6, clutch: false })
  h.update(661, actors, [kill])
  expect(h.chain).toBe(1)
  player.hp = 0
  h.update(670, actors, [{ ...kill, actor: 0, source: 1 }, kill])
  expect(h.chain).toBe(0)
  player.hp = 5
  h.update(800, actors, [kill])
  expect(h.chain).toBe(1)
  expect(recap(h, actors)).toContain('最高 3 连杀 · 达成于 0:06')
})

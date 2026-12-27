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

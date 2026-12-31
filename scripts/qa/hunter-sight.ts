// bun scripts/qa/hunter-sight.ts
// Controlled, headless first-shot tests. These are synthetic encounters,
// not match results. Only the regular hunter controller issues bot commands.
import { GameSimulation } from '../../src/core/GameSimulation'
import { center } from '../../src/core/maze'
import type { Role } from '../../src/core/types'

function encounter(seed: number, role: Role, gap: number, jump: number, bellAge?: number) {
  const game = new GameSimulation(seed, false, role)
  const origin = center(game.maze.plazas[0])
  game.actors.length = 2
  game.crystals.length = game.orbs.length = 0
  const [player, hunter] = game.actors
  Object.assign(player, origin, { z: origin.z + gap / 2, yaw: Math.PI })
  Object.assign(hunter, origin, { z: origin.z - gap / 2, yaw: 0 })
  if (bellAge !== undefined) {
    // The wave may already be visible when the hunter acquires the rival.
    game.tick = 120
    game.chimes.hear({ type: 'chime', actor: 0, plaza: 0, ...origin }, game.tick - bellAge)
  }
  let shot = 0, hit = false, shattered = false, full = false, cancels = 0
  for (let tick = 1; tick < 120; tick++) {
    const held = hunter.charging
    game.step({ yaw: Math.PI, pitch: 0, move: { x: 0, z: 0 }, draw: false, release: false, jump: tick === jump })
    if (held && !hunter.charging && !hunter.cooldown) cancels++
    for (const e of game.events) {
      if (e.type === 'shot' && e.actor === 1 && !shot) {
        shot = tick
        full = (e.shotSpeed ?? 0) >= 47.99
      }
      if (e.type === 'hurt' && !e.actor && e.source === 1) hit = true
      if (e.type === 'shatter' && e.actor === 1) shattered = true
    }
    if (hit || (shot && game.arrows.length === 0)) break
  }
  return { shot, hit, shattered, full, cancels }
}

type Result = ReturnType<typeof encounter>

function summary(rows: Result[]) {
  const shots = rows.filter(r => r.shot > 0)
  return {
    attempts: rows.length,
    shots: shots.length,
    hits: rows.filter(r => r.hit).length,
    shatters: rows.filter(r => r.shattered).length,
    full: rows.filter(r => r.full).length,
    cancelledDraws: rows.reduce((n, r) => n + r.cancels, 0),
    meanReleaseTick: shots.length ? +(shots.reduce((n, r) => n + r.shot, 0) / shots.length).toFixed(1) : null,
  }
}

function jumping(role: Role) {
  const moments = [0, 1, 12, 24, 36]
  const rows = moments.map(tick => {
    const series: Result[] = []
    for (let seed = 1; seed <= 64; seed++)
      for (const gap of [5.5, 8.5, 11]) series.push(encounter(seed, role, gap, tick))
    return series
  })
  return {
    standing: summary(rows[0]),
    jumping: summary(rows.slice(1).flat()),
    byJumpTick: moments.slice(1).map((tick, i) => ({ tick, ...summary(rows[i + 1]) })),
  }
}

const waves: Result[] = []
for (let seed = 1; seed <= 48; seed++)
  for (const gap of [7, 9, 12])
    for (const age of [0, 10, 20, 30, 40, 50, 60, 80, 120])
      waves.push(encounter(seed, 'archer', gap, 0, age))

console.log(JSON.stringify({
  archer: jumping('archer'),
  assassin: jumping('assassin'),
  waves: summary(waves),
}, null, 2))

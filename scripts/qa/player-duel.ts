// bun scripts/qa/player-duel.ts [--first-seed=1] [--seeds=20] [--advanced] [--detail]
// Two complete matches per seed. Only player inputs differ. This checks an
// imperfect controller's opportunities to attack, not human win rates.
import { GameSimulation } from '../../src/core/GameSimulation'
import { MATCH_TIME, STEP } from '../../src/config/balance'
import type { Role } from '../../src/core/types'
import { PlayerPolicy, policy } from './player-policy'

const count = Number(process.argv.find(a => a.startsWith('--seeds='))?.slice(8) ?? 20)
if (!Number.isInteger(count) || count < 1) throw Error('Expected a positive seed count')
const first = Number(process.argv.find(a => a.startsWith('--first-seed='))?.slice(13) ?? 1)
if (!Number.isInteger(first) || first < 1 || first + count - 1 > 0xffffffff) throw Error('Invalid seed range')
const seeds = Array.from({ length: count }, (_, i) => first + i)
const advanced = process.argv.includes('--advanced')

function run(seed: number, role: Role) {
  const game = new GameSimulation(seed, false, role)
  const pilot = new PlayerPolicy(seed,advanced)
  let evades=0,full=0,peals=0
  const player = game.actors[0]
  let distance = 0
  while (!game.done) {
    const input = pilot.read(game)
    if (input) {
      const { command, f, r, dx } = input
      const length = Math.hypot(command.move.x, command.move.z)
      if (!Number.isFinite(length + command.yaw + command.pitch) || length > 1.000001 ||
          Math.abs(f) > 1 || Math.abs(r) > 1 || Math.abs(dx * 0.0027) > STEP * policy.yawRate + 0.00135)
        throw Error('Invalid controller output at ' + game.tick)
    }
    game.step(input?.command)
    for(const e of game.events) {
      if(!e.actor && e.type==='evade')evades++
      if(!e.actor && e.type==='shot' && (e.shotSpeed??0)>47.99)full++
      if(e.type==='chime')peals++
    }
    distance += Math.hypot(player.vx, player.vz) * STEP
  }
  const h = game.history
  const actions = h.shots + h.slashes
  if (game.tick !== MATCH_TIME / STEP || h.hits > actions || game.actors.length !== 8)
    throw Error('Invalid match result for ' + role + ' on seed ' + seed)
  return {
    seed, role, xp: player.xp, earned: h.earned, powers: h.powers, evades, full, peals, parries:h.deflections,
    rank: game.rankings().indexOf(player) + 1, kills: player.kills, deaths: player.deaths,
    actions, hits: h.hits, targets: role === 'archer' ? h.hits : h.hitTargets,
    travel: Math.round(distance), lostContact: pilot.breaks, modes: pilot.counts,
  }
}

const round = (n: number) => Math.round(100 * n) / 100
function series(role: Role) {
  const runs = seeds.map(seed => run(seed, role))
  type Row = typeof runs[number]
  const sum = (fn: (r: Row) => number) => runs.reduce((n, r) => n + fn(r), 0)
  const mean = (fn: (r: Row) => number) => round(sum(fn) / count)
  const attempts = sum(r => r.actions)
  const hits = sum(r => r.hits)
  const modes = Object.keys(runs[0].modes) as (keyof Row['modes'])[]
  return {
    role, wins: sum(r => Number(r.rank === 1)), attempts, hits,
    hitPercent: round(100 * hits / Math.max(1, attempts)), targets: sum(r => r.targets),
    perMatch: {
      evades:mean(r=>r.evades),full:mean(r=>r.full),peals:mean(r=>r.peals),parries:mean(r=>r.parries),
      rank: mean(r => r.rank), kills: mean(r => r.kills), deaths: mean(r => r.deaths),
      xp: mean(r => r.xp), earned: mean(r => r.earned), powers: mean(r => r.powers),
      travel: mean(r => r.travel), lostContact: mean(r => r.lostContact),
      seconds: Object.fromEntries(modes.map(key => [key, mean(r => r.modes[key] * STEP)])),
    },
    runs: process.argv.includes('--detail') ? runs : undefined,
  }
}
console.log(JSON.stringify({
  seeds: [first, first + count - 1], seconds: MATCH_TIME, policy, advanced, archer: series('archer'), assassin: series('assassin'),
}, null, 2))

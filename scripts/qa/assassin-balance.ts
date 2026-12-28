// bun scripts/qa/assassin-balance.ts [--seeds=20] [--json] from project root
// Independent Stage 4 Assassin vs Archer balance benchmark (docs/assassin-plan.md).
// No mutations to src/ or GameSimulation physics. Compares identical map seeds
// with 7 Archer AI bots + slot 0 controlled by:
//   (A) Archer baseline: official BotController roamer policy (allBots = true)
//   (B) Assassin melee bot: simple visible-only melee policy (allBots = false, playerRole = 'assassin')

import type { Actor, Command, GameEvent, Maze, Vec2 } from '../../src/core/types'

const source = process.cwd() + '/src/'
const { GameSimulation } = await import(source + 'core/GameSimulation.ts')
const { ASSASSIN_RANGE, MATCH_TIME, RADIUS, SIZE, STEP, isHealing } = await import(source + 'config/balance.ts')
const { meleeTargets } = await import(source + 'core/combat.ts')
const { clamp, distance, rng } = await import(source + 'core/math.ts')
const { cell, center } = await import(source + 'core/maze.ts')
const { findPath, visible } = await import(source + 'ai/pathfinding.ts')

const seedsArg = process.argv.find((a) => a.startsWith('--seeds='))
const seedCount = seedsArg ? Math.max(1, parseInt(seedsArg.slice('--seeds='.length), 10) || 20) : 20
const asJson = process.argv.includes('--json')
const seeds = Array.from({ length: seedCount }, (_, i) => i + 1)

const round = (n: number, d = 2) => {
  const f = 10 ** d
  return Math.round(n * f) / f
}
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)
const mean = (ns: number[]) => (ns.length ? sum(ns) / ns.length : 0)
const median = (ns: number[]) => {
  if (!ns.length) return 0
  const s = ns.slice().sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const quantile = (ns: number[], p: number) => {
  if (!ns.length) return 0
  const s = ns.slice().sort((a, b) => a - b)
  const m = p * (s.length - 1)
  const j = Math.floor(m)
  return s[j] + (m - j) * (s[Math.min(j + 1, s.length - 1)] - s[j])
}
const stat = (ns: number[], d = 2) => ({
  n: ns.length,
  mean: round(mean(ns), d),
  median: round(median(ns), d),
  p10: round(quantile(ns, 0.1), d),
  p90: round(quantile(ns, 0.9), d),
  min: ns.length ? round(Math.min(...ns), d) : 0,
  max: ns.length ? round(Math.max(...ns), d) : 0,
})

function inPlaza(maze: Maze, pos: Vec2): boolean {
  const c = cell(pos)
  const x = c % SIZE
  const z = Math.floor(c / SIZE)
  return maze.plazas.some((p) => Math.abs((p % SIZE) - x) <= 1 && Math.abs(Math.floor(p / SIZE) - z) <= 1)
}

function turnToward(yaw: number, target: number, maxDelta: number): number {
  const delta = Math.atan2(Math.sin(target - yaw), Math.cos(target - yaw))
  return yaw + clamp(delta, -maxDelta, maxDelta)
}

function dirTo(from: Vec2, to: Vec2): Vec2 {
  const d = distance(from, to)
  if (d < 0.12) return { x: 0, z: 0 }
  return { x: (to.x - from.x) / d, z: (to.z - from.z) / d }
}

interface AssassinBotState {
  path: number[]
  destination: Vec2
  patrol: Vec2
  targetId: number | null
  lastGoalCell: number
  lastPos: Vec2
  sampleTick: number
  recovering: boolean
  planTick: number
  prevHeld: boolean
}

function createAssassinBotState(me: Actor): AssassinBotState {
  return {
    path: [],
    destination: { x: me.x, z: me.z },
    patrol: { x: me.x, z: me.z },
    targetId: null,
    lastGoalCell: -1,
    lastPos: { x: me.x, z: me.z },
    sampleTick: 0,
    recovering: false,
    planTick: -100,
    prevHeld: false,
  }
}

function stepAssassinBot(
  game: InstanceType<typeof GameSimulation>,
  me: Actor,
  bot: AssassinBotState,
  random: () => number,
): Command {
  if (me.hp <= 0) {
    bot.targetId = null
    bot.path = []
    bot.prevHeld = false
    return { move: { x: 0, z: 0 }, yaw: me.yaw, pitch: -0.06, draw: false, release: false, pressed: false, held: false }
  }

  // Stuck detection
  if (game.tick - bot.sampleTick >= 30) {
    if (distance(me, bot.lastPos) < 0.35) {
      bot.recovering = true
      bot.path = []
      bot.patrol = center(game.maze.open[Math.floor(random() * game.maze.open.length)])
    } else {
      bot.recovering = false
    }
    bot.sampleTick = game.tick
    bot.lastPos = { x: me.x, z: me.z }
  }

  // Nearest visible living enemy (prefer non-invulnerable & closer)
  let target: Actor | undefined
  let bestEnemyScore = Infinity
  for (const a of game.actors) {
    if (a.id === me.id || a.hp <= 0 || !visible(game.maze, me, a)) continue
    const d = distance(me, a)
    const invPenalty = a.invulnerable > 0.35 ? 18 : 0
    const score = d + a.hp * 0.45 + invPenalty - (a.id === bot.targetId ? 1.5 : 0)
    if (score < bestEnemyScore) {
      bestEnemyScore = score
      target = a
    }
  }

  // Nearest visible orb/crystal
  let bestLoot: Vec2 | undefined
  let bestLootScore = Infinity
  let urgentHeal: Vec2 | undefined
  let urgentHealDist = Infinity

  for (const orb of game.orbs) {
    if (!visible(game.maze, me, orb)) continue
    const d = distance(me, orb)
    const healing = isHealing(orb.kind)
    if (healing && me.hp <= 2 && d < urgentHealDist) {
      urgentHeal = orb
      urgentHealDist = d
    }
    let priority = 5
    if (healing && me.hp < me.maxHp) priority = 14
    else if (orb.kind === 'claw' && !me.claw) priority = 18
    else if (orb.kind === 'speed' && !me.speedTime) priority = 13
    else if (orb.kind === 'armor' && !me.armor) priority = 12
    else if (orb.kind === 'growth') priority = 11
    const score = d - priority
    if (score < bestLootScore) {
      bestLootScore = score
      bestLoot = orb
    }
  }

  for (const gem of game.crystals) {
    if (!visible(game.maze, me, gem)) continue
    const d = distance(me, gem)
    const score = d - (gem.natural ? 0 : 7) - Math.min(8, gem.value - 1)
    if (score < bestLootScore) {
      bestLootScore = score
      bestLoot = gem
    }
  }

  // Decide high-level goal:
  // - Urgent heal if critically low HP and closer than an immediate kill
  // - Visible non-invulnerable enemy (chase aggressively)
  // - Nearby valuable orb/crystal loot
  // - Patrol open maze (occasionally visiting plazas)
  let goal: Vec2
  const enemyCloseAndFinishable = target && target.hp <= 2 && distance(me, target) < 5 && target.invulnerable <= 0
  if (urgentHeal && !enemyCloseAndFinishable && urgentHealDist < 10) {
    bot.targetId = null
    goal = urgentHeal
  } else if (target && target.invulnerable <= 0.35 && (!bestLoot || distance(me, target) < 12 || bestLootScore > 1)) {
    bot.targetId = target.id
    goal = { x: target.x, z: target.z }
  } else if (bestLoot) {
    bot.targetId = null
    goal = bestLoot
  } else {
    bot.targetId = null
    if (distance(me, bot.patrol) < 2) {
      if (random() < 0.35 && game.maze.plazas.length) {
        bot.patrol = center(game.maze.plazas[Math.floor(random() * game.maze.plazas.length)])
      } else {
        bot.patrol = center(game.maze.open[Math.floor(random() * game.maze.open.length)])
      }
    }
    goal = bot.patrol
  }

  bot.destination = { x: goal.x, z: goal.z }
  const startCell = cell(me)
  const goalCell = cell(goal)
  if (goalCell !== bot.lastGoalCell || game.tick - bot.planTick >= 12 || !bot.path.length) {
    bot.path = findPath(game.maze, startCell, goalCell)
    bot.lastGoalCell = goalCell
    bot.planTick = game.tick
  }

  let move: Vec2
  if (bot.recovering) {
    move = dirTo(me, center(startCell))
  } else if (target && bot.targetId === target.id && distance(me, target) < 6 && visible(game.maze, me, target)) {
    // Direct close-in pursuit when enemy is visible
    const d = distance(me, target)
    if (d <= 0.95) {
      move = { x: 0, z: 0 }
    } else {
      move = dirTo(me, target)
    }
  } else {
    while (bot.path.length && distance(me, center(bot.path[0])) < 0.65) bot.path.shift()
    move = dirTo(me, bot.path.length ? center(bot.path[0]) : bot.destination)
  }

  // Aim toward target if visible, else movement direction (human-like fast flick 12 rad/s)
  let desiredYaw = me.yaw
  if (target && bot.targetId === target.id && distance(me, target) > 0.05) {
    // If multiple enemies are close in front, aim toward their average direction to maximize cleave
    const nearby = game.actors.filter(
      (a) => a.id !== me.id && a.hp > 0 && a.invulnerable <= 0 && distance(me, a) <= ASSASSIN_RANGE + 1.2 && visible(game.maze, me, a),
    )
    if (nearby.length >= 2) {
      let sx = 0
      let sz = 0
      for (const a of nearby) {
        sx += a.x - me.x
        sz += a.z - me.z
      }
      desiredYaw = Math.atan2(sx, sz)
    } else {
      desiredYaw = Math.atan2(target.x - me.x, target.z - me.z)
    }
  } else if (move.x || move.z) {
    desiredYaw = Math.atan2(move.x, move.z)
  }
  const yaw = turnToward(me.yaw, desiredYaw, 12 * STEP)

  // Slash ONLY when meleeTargets is non-empty (exact single source of truth from combat.ts)
  const probed = { ...me, yaw }
  const canHit = meleeTargets(game.maze, probed, game.actors).length > 0
  const pressed = canHit && !bot.prevHeld
  const held = canHit
  bot.prevHeld = held

  return { move, yaw, pitch: -0.06, draw: false, release: false, pressed, held }
}

interface ChaseEpisode {
  targetId: number
  startTick: number
  lastSeenTick: number
  closedIn: boolean
  closeStartTick: number
  slashesInRange: number
  hadClaw: boolean
  targetHadArmor: boolean
}

function runArcherSeed(seed: number) {
  const game = new GameSimulation(seed, true, 'archer')
  let xpEarned = 0
  let lv6Start = -1
  let lv6Ticks = 0
  let xpAtLv6 = 0
  const lv6Lives: { durationSec: number; died: boolean }[] = []
  let firstLv6Sec: number | null = null

  for (let t = 1; t <= MATCH_TIME / STEP; t++) {
    const me = game.actors[0]
    const prevLevel = me.level
    const wasLv6 = prevLevel === 6 && me.hp > 0
    game.step()
    const levelAfter = me.level
    if (prevLevel < 6 && levelAfter === 6) {
      lv6Start = t
      if (firstLv6Sec === null) firstLv6Sec = t * STEP
    }
    if (wasLv6 && me.hp > 0 && levelAfter === 6) {
      lv6Ticks++
    }
    for (const e of game.events as GameEvent[]) {
      if (e.type === 'xp' && e.actor === 0) {
        xpEarned += e.value ?? 0
        if (wasLv6) xpAtLv6 += e.value ?? 0
      }
      if (e.type === 'kill' && e.actor === 0 && lv6Start >= 0) {
        lv6Lives.push({ durationSec: (t - lv6Start) * STEP, died: true })
        lv6Start = -1
      }
    }
  }
  if (lv6Start >= 0) {
    lv6Lives.push({ durationSec: (MATCH_TIME / STEP - lv6Start) * STEP, died: false })
  }
  const rank = game.rankings().findIndex((a: Actor) => a.id === 0) + 1
  const me = game.actors[0]
  return {
    seed,
    xp: me.xp,
    level: me.level,
    kills: me.kills,
    deaths: me.deaths,
    rank,
    won: rank === 1,
    xpEarned,
    xpPerMin: xpEarned / (MATCH_TIME / 60),
    lv6Ticks,
    xpAtLv6,
    firstLv6Sec,
    lv6Lives,
    shots: game.history.shots,
    hits: game.history.hits,
  }
}

function runAssassinSeed(seed: number) {
  const game = new GameSimulation(seed, false, 'assassin')
  const botRng = rng(seed ^ 0xbeef)
  const bot = createAssassinBotState(game.actors[0])

  let xpEarned = 0
  let lv6Start = -1
  let lv6Ticks = 0
  let xpAtLv6 = 0
  const lv6Lives: { durationSec: number; died: boolean }[] = []
  let firstLv6Sec: number | null = null

  // Chase & close-range kill tracking
  let chase: ChaseEpisode | null = null
  const chaseOutcomes: { outcome: 'kill' | 'stolen' | 'died' | 'escaped' | 'end'; closedIn: boolean; ttkSec: number | null; slashesToKill: number; hadClaw: boolean; targetHadArmor: boolean }[] = []

  // Cleave tracking
  let slashes = 0
  let effectiveHits = 0
  let hitTargets = 0
  let multiHits = 0
  let maxTargetsPerSlash = 0
  let plazaSlashes = 0
  let plazaEffectiveHits = 0
  let plazaHitTargets = 0
  let plazaMultiHits = 0
  let plazaMaxTargetsPerSlash = 0
  let outsideSlashes = 0
  let outsideEffectiveHits = 0
  let outsideHitTargets = 0

  for (let t = 1; t <= MATCH_TIME / STEP; t++) {
    const me = game.actors[0]
    const prevLevel = me.level
    const wasLv6 = prevLevel === 6 && me.hp > 0
    const cmd = stepAssassinBot(game, me, bot, botRng)
    game.step(cmd)

    const meAfter = game.actors[0]
    if (prevLevel < 6 && meAfter.level === 6) {
      lv6Start = t
      if (firstLv6Sec === null) firstLv6Sec = t * STEP
    }
    if (wasLv6 && meAfter.hp > 0 && meAfter.level === 6) {
      lv6Ticks++
    }

    // Track current chase episode start/visibility/close-in
    if (meAfter.hp > 0 && bot.targetId !== null) {
      const target = game.actors[bot.targetId]
      if (!chase || chase.targetId !== bot.targetId) {
        if (chase) {
          chaseOutcomes.push({ outcome: 'escaped', closedIn: chase.closedIn, ttkSec: null, slashesToKill: chase.slashesInRange, hadClaw: chase.hadClaw, targetHadArmor: chase.targetHadArmor })
        }
        chase = {
          targetId: bot.targetId,
          startTick: t,
          lastSeenTick: t,
          closedIn: false,
          closeStartTick: -1,
          slashesInRange: 0,
          hadClaw: meAfter.claw,
          targetHadArmor: target.armor > 0,
        }
      }
      if (target.hp > 0 && visible(game.maze, meAfter, target)) {
        chase.lastSeenTick = t
        if (target.armor > 0 && !chase.closedIn) chase.targetHadArmor = true
        const d = distance(meAfter, target)
        if (!chase.closedIn && d - (target.radius - RADIUS) <= ASSASSIN_RANGE + 1e-9) {
          chase.closedIn = true
          chase.closeStartTick = t
          chase.hadClaw = meAfter.claw
          chase.targetHadArmor = target.armor > 0
        }
      }
    }

    // Process events from this tick
    let slashedThisTick = false
    let slashInPlaza = false
    let hurtTargetsThisSlash = 0

    for (const e of game.events as GameEvent[]) {
      if (e.type === 'xp' && e.actor === 0) {
        xpEarned += e.value ?? 0
        if (wasLv6) xpAtLv6 += e.value ?? 0
      }
      if (e.type === 'slash' && e.actor === 0) {
        slashedThisTick = true
        slashInPlaza = inPlaza(game.maze, e)
        slashes++
        if (slashInPlaza) plazaSlashes++
        else outsideSlashes++
        if (chase && chase.closedIn) chase.slashesInRange++
      }
      if (e.type === 'hurt' && e.source === 0 && slashedThisTick) {
        hurtTargetsThisSlash++
        if (chase && e.actor === chase.targetId && !chase.closedIn) {
          chase.closedIn = true
          chase.closeStartTick = t
          chase.slashesInRange = 1
          chase.hadClaw = meAfter.claw
        }
      }
      if (e.type === 'kill') {
        if (e.actor === 0) {
          if (lv6Start >= 0) {
            lv6Lives.push({ durationSec: (t - lv6Start) * STEP, died: true })
            lv6Start = -1
          }
          if (chase) {
            chaseOutcomes.push({ outcome: 'died', closedIn: chase.closedIn, ttkSec: null, slashesToKill: chase.slashesInRange, hadClaw: chase.hadClaw, targetHadArmor: chase.targetHadArmor })
            chase = null
          }
        } else if (chase && e.actor === chase.targetId) {
          if (e.source === 0) {
            const ttk = chase.closedIn ? (t - chase.closeStartTick) * STEP : 0
            chaseOutcomes.push({ outcome: 'kill', closedIn: chase.closedIn, ttkSec: ttk, slashesToKill: Math.max(1, chase.slashesInRange), hadClaw: chase.hadClaw, targetHadArmor: chase.targetHadArmor })
          } else {
            chaseOutcomes.push({ outcome: 'stolen', closedIn: chase.closedIn, ttkSec: null, slashesToKill: chase.slashesInRange, hadClaw: chase.hadClaw, targetHadArmor: chase.targetHadArmor })
          }
          chase = null
        }
      }
    }

    if (slashedThisTick && hurtTargetsThisSlash > 0) {
      effectiveHits++
      hitTargets += hurtTargetsThisSlash
      if (hurtTargetsThisSlash >= 2) multiHits++
      if (hurtTargetsThisSlash > maxTargetsPerSlash) maxTargetsPerSlash = hurtTargetsThisSlash
      if (slashInPlaza) {
        plazaEffectiveHits++
        plazaHitTargets += hurtTargetsThisSlash
        if (hurtTargetsThisSlash >= 2) plazaMultiHits++
        if (hurtTargetsThisSlash > plazaMaxTargetsPerSlash) plazaMaxTargetsPerSlash = hurtTargetsThisSlash
      } else {
        outsideEffectiveHits++
        outsideHitTargets += hurtTargetsThisSlash
      }
    }

    // Expire lost chase after 3s out of sight
    if (chase && (meAfter.hp <= 0 || t - chase.lastSeenTick > 180)) {
      chaseOutcomes.push({ outcome: meAfter.hp <= 0 ? 'died' : 'escaped', closedIn: chase.closedIn, ttkSec: null, slashesToKill: chase.slashesInRange, hadClaw: chase.hadClaw, targetHadArmor: chase.targetHadArmor })
      chase = null
    }
  }

  if (lv6Start >= 0) {
    lv6Lives.push({ durationSec: (MATCH_TIME / STEP - lv6Start) * STEP, died: false })
  }
  if (chase) {
    chaseOutcomes.push({ outcome: 'end', closedIn: chase.closedIn, ttkSec: null, slashesToKill: chase.slashesInRange, hadClaw: chase.hadClaw, targetHadArmor: chase.targetHadArmor })
  }

  const rank = game.rankings().findIndex((a: Actor) => a.id === 0) + 1
  const me = game.actors[0]
  return {
    seed,
    xp: me.xp,
    level: me.level,
    kills: me.kills,
    deaths: me.deaths,
    rank,
    won: rank === 1,
    xpEarned,
    xpPerMin: xpEarned / (MATCH_TIME / 60),
    lv6Ticks,
    xpAtLv6,
    firstLv6Sec,
    lv6Lives,
    chaseOutcomes,
    slashes,
    effectiveHits,
    hitTargets,
    multiHits,
    maxTargetsPerSlash,
    plazaSlashes,
    plazaEffectiveHits,
    plazaHitTargets,
    plazaMultiHits,
    plazaMaxTargetsPerSlash,
    outsideSlashes,
    outsideEffectiveHits,
    outsideHitTargets,
    history: {
      role: game.history.role,
      slashes: game.history.slashes,
      hits: game.history.hits,
      hitTargets: game.history.hitTargets,
    },
  }
}

const archerRuns = seeds.map(runArcherSeed)
const assassinRuns = seeds.map(runAssassinSeed)

// Metric 1: Same-seed comparison
const comparison = {
  seeds: seedCount,
  archer: {
    xp: stat(archerRuns.map((r) => r.xp), 1),
    level: stat(archerRuns.map((r) => r.level), 2),
    kills: stat(archerRuns.map((r) => r.kills), 2),
    deaths: stat(archerRuns.map((r) => r.deaths), 2),
    rank: stat(archerRuns.map((r) => r.rank), 2),
    wins: archerRuns.filter((r) => r.won).length,
    winRatePct: round((archerRuns.filter((r) => r.won).length / seedCount) * 100, 1),
    xpPerMin: stat(archerRuns.map((r) => r.xpPerMin), 1),
    hitRatePct: round((sum(archerRuns.map((r) => r.hits)) / Math.max(1, sum(archerRuns.map((r) => r.shots)))) * 100, 1),
  },
  assassin: {
    xp: stat(assassinRuns.map((r) => r.xp), 1),
    level: stat(assassinRuns.map((r) => r.level), 2),
    kills: stat(assassinRuns.map((r) => r.kills), 2),
    deaths: stat(assassinRuns.map((r) => r.deaths), 2),
    rank: stat(assassinRuns.map((r) => r.rank), 2),
    wins: assassinRuns.filter((r) => r.won).length,
    winRatePct: round((assassinRuns.filter((r) => r.won).length / seedCount) * 100, 1),
    xpPerMin: stat(assassinRuns.map((r) => r.xpPerMin), 1),
    hitRatePct: round((sum(assassinRuns.map((r) => r.effectiveHits)) / Math.max(1, sum(assassinRuns.map((r) => r.slashes)))) * 100, 1),
  },
  pairedDeltaMean_AssassinMinusArcher: {
    xp: round(mean(assassinRuns.map((r, i) => r.xp - archerRuns[i].xp)), 1),
    kills: round(mean(assassinRuns.map((r, i) => r.kills - archerRuns[i].kills)), 2),
    deaths: round(mean(assassinRuns.map((r, i) => r.deaths - archerRuns[i].deaths)), 2),
    rank: round(mean(assassinRuns.map((r, i) => r.rank - archerRuns[i].rank)), 2),
  },
}

// Metric 2: Close-range kill efficiency & chase success rate
const allChases = assassinRuns.flatMap((r) => r.chaseOutcomes)
const closedChases = allChases.filter((c) => c.closedIn)
const killChases = allChases.filter((c) => c.outcome === 'kill')
const closedKillChases = killChases.filter((c) => c.closedIn && c.ttkSec !== null)
const killNoClawNoArmor = closedKillChases.filter((c) => !c.hadClaw && !c.targetHadArmor)
const killClawNoArmor = closedKillChases.filter((c) => c.hadClaw && !c.targetHadArmor)
const killWithArmor = closedKillChases.filter((c) => c.targetHadArmor)

const chaseMetrics = {
  totalChases: allChases.length,
  closedInCount: closedChases.length,
  closedInRatePct: round((closedChases.length / Math.max(1, allChases.length)) * 100, 1),
  kills: killChases.length,
  chaseSuccessRatePct: round((killChases.length / Math.max(1, allChases.length)) * 100, 1),
  closeRangeConversionRatePct: round((closedKillChases.length / Math.max(1, closedChases.length)) * 100, 1),
  outcomes: {
    kill: killChases.length,
    stolen: allChases.filter((c) => c.outcome === 'stolen').length,
    died: allChases.filter((c) => c.outcome === 'died').length,
    escaped: allChases.filter((c) => c.outcome === 'escaped').length,
    matchEnd: allChases.filter((c) => c.outcome === 'end').length,
  },
  timeToKillAfterClosingSec: stat(closedKillChases.map((c) => c.ttkSec!), 2),
  slashesToKillAfterClosing: stat(closedKillChases.map((c) => c.slashesToKill), 2),
  breakdownAvgSlashes: {
    noClawNoArmor: { n: killNoClawNoArmor.length, slashes: round(mean(killNoClawNoArmor.map((c) => c.slashesToKill)), 2), ttkSec: round(mean(killNoClawNoArmor.map((c) => c.ttkSec!)), 2) },
    clawNoArmor: { n: killClawNoArmor.length, slashes: round(mean(killClawNoArmor.map((c) => c.slashesToKill)), 2), ttkSec: round(mean(killClawNoArmor.map((c) => c.ttkSec!)), 2) },
    targetArmored: { n: killWithArmor.length, slashes: round(mean(killWithArmor.map((c) => c.slashesToKill)), 2), ttkSec: round(mean(killWithArmor.map((c) => c.ttkSec!)), 2) },
  },
}

// Metric 3: Level-6 sustained survival time & XP/minute resource rate
const aLv6Lives = assassinRuns.flatMap((r) => r.lv6Lives)
const aLv6Died = aLv6Lives.filter((l) => l.died)
const aLv6TotalSec = sum(assassinRuns.map((r) => r.lv6Ticks)) * STEP
const aLv6Xp = sum(assassinRuns.map((r) => r.xpAtLv6))
const bLv6Lives = archerRuns.flatMap((r) => r.lv6Lives)
const bLv6Died = bLv6Lives.filter((l) => l.died)
const bLv6TotalSec = sum(archerRuns.map((r) => r.lv6Ticks)) * STEP
const bLv6Xp = sum(archerRuns.map((r) => r.xpAtLv6))

const survivalMetrics = {
  assassin: {
    matchesReachedLv6: assassinRuns.filter((r) => r.firstLv6Sec !== null).length,
    firstLv6Sec: stat(assassinRuns.filter((r) => r.firstLv6Sec !== null).map((r) => r.firstLv6Sec!), 1),
    lv6StintsTotal: aLv6Lives.length,
    lv6StintsEndedInDeath: aLv6Died.length,
    lv6StintsSurvivedToEnd: aLv6Lives.length - aLv6Died.length,
    lv6SurvivalAllStintsSec: stat(aLv6Lives.map((l) => l.durationSec), 1),
    lv6SurvivalDiedOnlySec: stat(aLv6Died.map((l) => l.durationSec), 1),
    pctOfMatchTimeAtLv6: round((aLv6TotalSec / (seedCount * MATCH_TIME)) * 100, 1),
    xpPerMinOverall: round(mean(assassinRuns.map((r) => r.xpPerMin)), 1),
    xpPerMinWhileLv6: aLv6TotalSec > 0 ? round(aLv6Xp / (aLv6TotalSec / 60), 1) : 0,
  },
  archer: {
    matchesReachedLv6: archerRuns.filter((r) => r.firstLv6Sec !== null).length,
    firstLv6Sec: stat(archerRuns.filter((r) => r.firstLv6Sec !== null).map((r) => r.firstLv6Sec!), 1),
    lv6StintsTotal: bLv6Lives.length,
    lv6StintsEndedInDeath: bLv6Died.length,
    lv6StintsSurvivedToEnd: bLv6Lives.length - bLv6Died.length,
    lv6SurvivalAllStintsSec: stat(bLv6Lives.map((l) => l.durationSec), 1),
    lv6SurvivalDiedOnlySec: stat(bLv6Died.map((l) => l.durationSec), 1),
    pctOfMatchTimeAtLv6: round((bLv6TotalSec / (seedCount * MATCH_TIME)) * 100, 1),
    xpPerMinOverall: round(mean(archerRuns.map((r) => r.xpPerMin)), 1),
    xpPerMinWhileLv6: bLv6TotalSec > 0 ? round(bLv6Xp / (bLv6TotalSec / 60), 1) : 0,
  },
}

// Metric 4: Multi-target cleave yield (overall & plazas)
const totalSlashes = sum(assassinRuns.map((r) => r.slashes))
const totalEffHits = sum(assassinRuns.map((r) => r.effectiveHits))
const totalHitTargets = sum(assassinRuns.map((r) => r.hitTargets))
const totalMulti = sum(assassinRuns.map((r) => r.multiHits))
const plazaSlashes = sum(assassinRuns.map((r) => r.plazaSlashes))
const plazaEffHits = sum(assassinRuns.map((r) => r.plazaEffectiveHits))
const plazaHitTargets = sum(assassinRuns.map((r) => r.plazaHitTargets))
const plazaMulti = sum(assassinRuns.map((r) => r.plazaMultiHits))
const outsideSlashes = sum(assassinRuns.map((r) => r.outsideSlashes))
const outsideEffHits = sum(assassinRuns.map((r) => r.outsideEffectiveHits))
const outsideHitTargets = sum(assassinRuns.map((r) => r.outsideHitTargets))

const cleaveMetrics = {
  overall: {
    slashes: totalSlashes,
    effectiveHits: totalEffHits,
    hitTargets: totalHitTargets,
    multiTargetSlashes: totalMulti,
    multiShareOfHitsPct: round((totalMulti / Math.max(1, totalEffHits)) * 100, 2),
    cleaveYield: round(totalHitTargets / Math.max(1, totalEffHits), 3),
    maxTargetsPerSlash: Math.max(...assassinRuns.map((r) => r.maxTargetsPerSlash)),
  },
  inPlaza: {
    slashes: plazaSlashes,
    effectiveHits: plazaEffHits,
    hitTargets: plazaHitTargets,
    multiTargetSlashes: plazaMulti,
    multiShareOfHitsPct: round((plazaMulti / Math.max(1, plazaEffHits)) * 100, 2),
    cleaveYield: round(plazaHitTargets / Math.max(1, plazaEffHits), 3),
    maxTargetsPerSlash: Math.max(...assassinRuns.map((r) => r.plazaMaxTargetsPerSlash)),
  },
  outsidePlaza: {
    slashes: outsideSlashes,
    effectiveHits: outsideEffHits,
    hitTargets: outsideHitTargets,
    cleaveYield: round(outsideHitTargets / Math.max(1, outsideEffHits), 3),
  },
  historyConsistencyOk: assassinRuns.every(
    (r) =>
      r.history.role === 'assassin' &&
      r.history.hits <= r.history.slashes &&
      r.history.hitTargets >= r.history.hits &&
      r.history.slashes === r.slashes &&
      r.history.hits === r.effectiveHits &&
      r.history.hitTargets === r.hitTargets,
  ),
}

const report = {
  design: {
    seeds: `1..${seedCount}`,
    matchSeconds: MATCH_TIME,
    archerPolicy: 'BotController roamer (GameSimulation(seed, true, "archer"))',
    assassinPolicy: 'Simple visible-only melee bot (turn 12 rad/s, slashes when meleeTargets non-empty)',
    note: '7 AI opponents remain Archer in both arms; RNG streams diverge after slot 0 interacts differently.',
  },
  metric1_comparison: comparison,
  metric2_chaseAndKill: chaseMetrics,
  metric3_lv6SurvivalAndXp: survivalMetrics,
  metric4_cleaveYield: cleaveMetrics,
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`=== Assassin vs Archer Balance Benchmark (${seedCount} seeds x ${MATCH_TIME}s) ===\n`)
  console.log('1) Same-Seed Final Comparison (slot 0 vs 7 Archer AI)')
  console.log(`   Metric   | Archer mean (med)    | Assassin mean (med)  | Delta (A - R)`)
  console.log(`   ---------+----------------------+----------------------+--------------`)
  console.log(`   XP       | ${String(comparison.archer.xp.mean).padStart(7)} (${String(comparison.archer.xp.median).padStart(5)})    | ${String(comparison.assassin.xp.mean).padStart(7)} (${String(comparison.assassin.xp.median).padStart(5)})    | ${comparison.pairedDeltaMean_AssassinMinusArcher.xp >= 0 ? '+' : ''}${comparison.pairedDeltaMean_AssassinMinusArcher.xp}`)
  console.log(`   Kills    | ${String(comparison.archer.kills.mean).padStart(7)} (${String(comparison.archer.kills.median).padStart(5)})    | ${String(comparison.assassin.kills.mean).padStart(7)} (${String(comparison.assassin.kills.median).padStart(5)})    | ${comparison.pairedDeltaMean_AssassinMinusArcher.kills >= 0 ? '+' : ''}${comparison.pairedDeltaMean_AssassinMinusArcher.kills}`)
  console.log(`   Deaths   | ${String(comparison.archer.deaths.mean).padStart(7)} (${String(comparison.archer.deaths.median).padStart(5)})    | ${String(comparison.assassin.deaths.mean).padStart(7)} (${String(comparison.assassin.deaths.median).padStart(5)})    | ${comparison.pairedDeltaMean_AssassinMinusArcher.deaths >= 0 ? '+' : ''}${comparison.pairedDeltaMean_AssassinMinusArcher.deaths}`)
  console.log(`   Rank     | ${String(comparison.archer.rank.mean).padStart(7)} (${String(comparison.archer.rank.median).padStart(5)})    | ${String(comparison.assassin.rank.mean).padStart(7)} (${String(comparison.assassin.rank.median).padStart(5)})    | ${comparison.pairedDeltaMean_AssassinMinusArcher.rank >= 0 ? '+' : ''}${comparison.pairedDeltaMean_AssassinMinusArcher.rank}`)
  console.log(`   Wins     | ${comparison.archer.wins}/${seedCount} (${comparison.archer.winRatePct}%)         | ${comparison.assassin.wins}/${seedCount} (${comparison.assassin.winRatePct}%)`)
  console.log(`   Hit Rate | ${comparison.archer.hitRatePct}%               | ${comparison.assassin.hitRatePct}% (per-slash)\n`)

  console.log('2) Assassin Close-Range Kill Efficiency & Chase Success')
  console.log(`   Chases: ${chaseMetrics.totalChases} | Closed in: ${chaseMetrics.closedInCount} (${chaseMetrics.closedInRatePct}%) | Kills: ${chaseMetrics.kills}`)
  console.log(`   Chase success rate: ${chaseMetrics.chaseSuccessRatePct}% | Close-range conversion: ${chaseMetrics.closeRangeConversionRatePct}%`)
  console.log(`   Outcomes: kill=${chaseMetrics.outcomes.kill}, stolen=${chaseMetrics.outcomes.stolen}, died=${chaseMetrics.outcomes.died}, escaped=${chaseMetrics.outcomes.escaped}, end=${chaseMetrics.outcomes.matchEnd}`)
  console.log(`   Time to kill after closing: mean ${chaseMetrics.timeToKillAfterClosingSec.mean}s (med ${chaseMetrics.timeToKillAfterClosingSec.median}s, p90 ${chaseMetrics.timeToKillAfterClosingSec.p90}s)`)
  console.log(`   Slashes to kill after closing: mean ${chaseMetrics.slashesToKillAfterClosing.mean} (med ${chaseMetrics.slashesToKillAfterClosing.median})`)
  console.log(`   Breakdown: no-claw/no-armor n=${chaseMetrics.breakdownAvgSlashes.noClawNoArmor.n} (${chaseMetrics.breakdownAvgSlashes.noClawNoArmor.slashes} slashes, ${chaseMetrics.breakdownAvgSlashes.noClawNoArmor.ttkSec}s) | claw/no-armor n=${chaseMetrics.breakdownAvgSlashes.clawNoArmor.n} (${chaseMetrics.breakdownAvgSlashes.clawNoArmor.slashes} slashes, ${chaseMetrics.breakdownAvgSlashes.clawNoArmor.ttkSec}s) | vs-armor n=${chaseMetrics.breakdownAvgSlashes.targetArmored.n} (${chaseMetrics.breakdownAvgSlashes.targetArmored.slashes} slashes, ${chaseMetrics.breakdownAvgSlashes.targetArmored.ttkSec}s)\n`)

  console.log('3) Level-6 Sustained Survival Time & XP/min Resource Rate')
  console.log(`   Assassin: reached Lv6 in ${survivalMetrics.assassin.matchesReachedLv6}/${seedCount} matches | avg first Lv6: ${survivalMetrics.assassin.firstLv6Sec.mean}s`)
  console.log(`     Stints: ${survivalMetrics.assassin.lv6StintsTotal} total (${survivalMetrics.assassin.lv6StintsEndedInDeath} died, ${survivalMetrics.assassin.lv6StintsSurvivedToEnd} survived to 300s)`)
  console.log(`     Survival (all stints): mean ${survivalMetrics.assassin.lv6SurvivalAllStintsSec.mean}s (med ${survivalMetrics.assassin.lv6SurvivalAllStintsSec.median}s) | died-only: mean ${survivalMetrics.assassin.lv6SurvivalDiedOnlySec.mean}s`)
  console.log(`     Time at Lv6: ${survivalMetrics.assassin.pctOfMatchTimeAtLv6}% | XP/min overall: ${survivalMetrics.assassin.xpPerMinOverall} | XP/min at Lv6: ${survivalMetrics.assassin.xpPerMinWhileLv6}`)
  console.log(`   Archer:   reached Lv6 in ${survivalMetrics.archer.matchesReachedLv6}/${seedCount} matches | avg first Lv6: ${survivalMetrics.archer.firstLv6Sec.mean}s`)
  console.log(`     Stints: ${survivalMetrics.archer.lv6StintsTotal} total (${survivalMetrics.archer.lv6StintsEndedInDeath} died, ${survivalMetrics.archer.lv6StintsSurvivedToEnd} survived to 300s)`)
  console.log(`     Survival (all stints): mean ${survivalMetrics.archer.lv6SurvivalAllStintsSec.mean}s (med ${survivalMetrics.archer.lv6SurvivalAllStintsSec.median}s) | died-only: mean ${survivalMetrics.archer.lv6SurvivalDiedOnlySec.mean}s`)
  console.log(`     Time at Lv6: ${survivalMetrics.archer.pctOfMatchTimeAtLv6}% | XP/min overall: ${survivalMetrics.archer.xpPerMinOverall} | XP/min at Lv6: ${survivalMetrics.archer.xpPerMinWhileLv6}\n`)

  console.log('4) Multi-Target Cleave Yield (hitTargets / effectiveHits)')
  console.log(`   Overall: ${cleaveMetrics.overall.hitTargets} / ${cleaveMetrics.overall.effectiveHits} = ${cleaveMetrics.overall.cleaveYield} (${cleaveMetrics.overall.multiTargetSlashes} multi-hit slashes, ${cleaveMetrics.overall.multiShareOfHitsPct}%, max ${cleaveMetrics.overall.maxTargetsPerSlash} targets/slash, ${cleaveMetrics.overall.slashes} total slashes)`)
  console.log(`   Plazas:  ${cleaveMetrics.inPlaza.hitTargets} / ${cleaveMetrics.inPlaza.effectiveHits} = ${cleaveMetrics.inPlaza.cleaveYield} (${cleaveMetrics.inPlaza.multiTargetSlashes} multi-hit slashes, ${cleaveMetrics.inPlaza.multiShareOfHitsPct}%, max ${cleaveMetrics.inPlaza.maxTargetsPerSlash} targets/slash, ${cleaveMetrics.inPlaza.slashes} total slashes)`)
  console.log(`   Outside: ${cleaveMetrics.outsidePlaza.hitTargets} / ${cleaveMetrics.outsidePlaza.effectiveHits} = ${cleaveMetrics.outsidePlaza.cleaveYield} (${cleaveMetrics.outsidePlaza.slashes} total slashes)`)
  console.log(`   MatchHistory consistency check (role=assassin, hits<=slashes, hitTargets>=hits, exact event match): ${cleaveMetrics.historyConsistencyOk ? 'PASS' : 'FAIL'}`)
}

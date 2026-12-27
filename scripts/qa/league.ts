// bun scripts/qa/league.ts [--detail] from project root
// No controller injection or mutations of GameSimulation. Read brain targets only to
// distinguish a decision to engage from mere geometrical visibility at each tick.
const source = process.cwd() + '/src/'
const { GameSimulation } = await import(source + 'core/GameSimulation.ts')
const {
  STEP, MATCH_TIME, SIZE, CELL, VISION, POWERS, POWER_WEIGHT_TOTAL, LEVELS, CRYSTALS,
  ARROW_CAP, ORBS, ORB_CAP, SCHEDULED_KINDS, SCHEDULED_ORBS, isScheduled,
} = await import(source + 'config/balance.ts')
const { visible } = await import(source + 'ai/pathfinding.ts')
const { distanceSq, clamp } = await import(source + 'core/math.ts')
const { cell, onRing } = await import(source + 'core/maze.ts')
const seeds = Array.from({ length: 100 }, (_, i) => i + 1)
const checkpoints = [60, 120, 150, 180, 240, 270, 290, 300]
const slots = ['substitute', 'hunter', 'hunter', 'roamer', 'roamer', 'roamer', 'scavenger', 'scavenger']
const keys = Object.keys(POWERS)
const round = (n: number) => Math.round(n * 1e4) / 1e4
const ratio = (a: number, b: number) => (b ? round(a / b) : null)
const sum = (ns: number[]) => ns.reduce((x, y) => x + y, 0)
const agg = (ns: number[]) => {
  if (!ns.length) return { n: 0 }
  const sorted = ns.slice().sort((x, y) => x - y)
  const quant = (p: number) => {
    const m = p * (sorted.length - 1),
      j = Math.floor(m)
    return round(sorted[j] + (m - j) * (sorted[Math.min(j + 1, sorted.length - 1)] - sorted[j]))
  }
  return {
    n: ns.length,
    mean: round(sum(ns) / ns.length),
    min: sorted[0],
    p10: quant(0.1),
    p50: quant(0.5),
    p90: quant(0.9),
    p95: quant(0.95),
    p99: quant(0.99),
    max: sorted.at(-1),
  }
}
const tally = (xs: number[], count: number, offset = 1) =>
  Array.from({ length: count }, (_, i) => xs.filter((v) => v === i + offset).length)
const byKey = (init: () => any) => Object.fromEntries(keys.map((k) => [k, init()]))
const sensor = () => ({
  firstShot: [] as number[],
  sightToShot: [] as number[],
  drawDelay: [] as number[],
  allShots: [] as number[],
  maxTurn: 0,
  acquisitions: 0,
  notVisibleAtShot: 0,
  turnOverLimit: 0,
})
const sensors = Array.from({ length: 8 }, sensor)
const errors = {
  nonFinite: 0,
  wallOrBounds: 0,
  overWall: 0,
  ledger: 0,
  cap: 0,
  orbSchedule: 0,
  roleMismatch: 0,
  shotWithoutTarget: 0,
  missingTargetLOS: 0,
}
const violations = []
const launches: Record<string, any>[] = []
const activity = { FORAGE: 0, ENGAGE: 0, RETREAT: 0 }
function inWall(maze: any, a: any) {
  const { x, z, radius: r } = a
  if (!(x >= CELL && x < CELL * (SIZE - 1) && z >= CELL && z < CELL * (SIZE - 1)) || maze.walls[cell(a)])
    return true
  const x1 = Math.floor((x + r) / CELL),
    z1 = Math.floor((z + r) / CELL)
  for (let row = Math.floor((z - r) / CELL); row <= z1; row++) {
    for (let col = Math.floor((x - r) / CELL); col <= x1; col++) {
      if (!maze.walls[row * SIZE + col]) continue
      const dx = x - clamp(x, col * CELL, (col + 1) * CELL),
        dz = z - clamp(z, row * CELL, (row + 1) * CELL)
      if (dx * dx + dz * dz < r * r - 1e-6) return true
    }
  }
  return false
}
function run(seed: number) {
  const game = new GameSimulation(seed, true)
  const players = game.actors
  if (players.length !== 8) throw Error('wrong number of actors')
  const last = players.map((a: any) => ({
    x: a.x,
    z: a.z,
    yaw: a.yaw,
    hp: a.hp,
    xp: a.xp,
    charging: a.charging,
  }))
  const dist = players.map((a: any) => ({ x: a.x, z: a.z, tick: 0 }))
  const memory = players.map(() => ({
    target: -1,
    acquisition: 0,
    drawn: false,
    fired: false,
    recovering: false,
  }))
  const firstContact = new Int32Array(64)
  const hits = new Int32Array(8),
    shots = new Int32Array(8),
    score = new Int32Array(8),
    captainTime = new Int32Array(8)
  const pickup = players.map(() => byKey(() => [0, 0]))
  const scheduled = SCHEDULED_KINDS.map((kind: string) => ({
    kind,
    cap: SCHEDULED_ORBS[kind].cap,
    period: Math.round(SCHEDULED_ORBS[kind].interval / STEP),
    remaining: game.orbs.filter((o: any) => o.kind === kind).length,
  }))
  if (scheduled.some(pool => pool.remaining !== pool.cap)) throw Error('missing initial scheduled supply')
  const pickupSites = new Set<number>()
  let ringPickups = 0, activations = 0
  const longestIdle = new Int32Array(8)
  const everLed = new Uint8Array(8)
  const pending = Array(8).fill(null),
    deaths: any[] = []
  const changes: number[][] = []
  const ranksAt: any = {}
  const data = {
    maxIdleSeconds: 0,
    idleOver3: 0,
    idleOver6: 0,
    recoveryStarts: 0,
    shots: 0,
    hits: 0,
    acquisitions: 0,
    firstShots: 0,
    fastFirstShots: 0,
    occludedShots: 0,
    excessTurns: 0,
  }
  let lead = -1,
    topXP = 10,
    overWall = 0,
    firstKill = -1,
    lastLeaderXP = 10
  for (let step = 1; step <= MATCH_TIME / STEP; step++) {
    // Last observed live positions are exactly what target selection sees.
    for (let i = 0; i < 8; i++)
      for (let j = i + 1; j < 8; j++) {
        const ix = i * 8 + j
        if (!players[i].hp || !players[j].hp || !visible(game.maze, players[i], players[j]))
          firstContact[ix] = 0
        else if (!firstContact[ix]) firstContact[ix] = step
      }
    game.step()
    if (game.tick !== step) throw Error('incorrect tick')
    const brains = game.bots.brains
    let xp = 0,
      totalDeaths = 0,
      natural = 0
    for (let i = 0; i < 8; i++) {
      const a = players[i],
        b = brains.get(i),
        sensor = sensors[i],
        m = memory[i],
        prior = last[i],
        d = dist[i]
      if (!Number.isFinite(a.x + a.z + a.vx + a.vz + a.yaw + a.pitch + a.hp + a.xp + a.charge))
        errors.nonFinite++
      if (inWall(game.maze, a)) errors.wallOrBounds++
      xp += a.xp
      totalDeaths += a.deaths
      if (b && b.role !== (i === 0 ? 'roamer' : slots[i])) errors.roleMismatch++
      if (b) activity[b.state]++
      const target = b?.target ?? -1
      if (m.target !== target) {
        m.target = target
        m.acquisition = step
        m.fired = m.drawn = false
        if (target >= 0) {
          sensor.acquisitions++
          data.acquisitions++
        }
      }
      if (target >= 0 && !m.drawn && a.charging && !prior.charging) {
        m.drawn = true
        sensor.drawDelay.push(step - m.acquisition)
      }
      if (a.hp <= 0 || !prior.hp || distanceSq(a, d) >= 1) {
        d.x = a.x
        d.z = a.z
        d.tick = step
      } else {
        longestIdle[i] = Math.max(longestIdle[i], step - d.tick)
        if (step - d.tick === 180) data.idleOver3++
        if (step - d.tick === 360) {
          data.idleOver6++
          violations.push({ reason: 'within1m6s', seed, tick: step, actor: i, x: a.x, z: a.z })
        }
      }
      if (b?.recovering && !m.recovering) data.recoveryStarts++
      m.recovering = !!b?.recovering
    }
    for (const e of game.events) {
      const i = e.actor,
        a = players[i]
      if (e.type === 'power') {
        if (isScheduled(e.power)) scheduled.find(pool => pool.kind === e.power)!.remaining--
        const site = cell(e)
        pickupSites.add(site)
        if (onRing(site)) ringPickups++
        pickup[i][e.power][0]++
        if (e.value) pickup[i][e.power][1]++
        else activations++
      }
      if (e.type === 'hurt') {
        data.hits++
        hits[e.source]++
      }
      if (e.type === 'shot') {
        shots[i]++
        data.shots++
        const sensor = sensors[i],
          m = memory[i],
          j = m.target
        const turn = Math.abs(Math.atan2(Math.sin(a.yaw - last[i].yaw), Math.cos(a.yaw - last[i].yaw)))
        sensor.maxTurn = Math.max(sensor.maxTurn, turn)
        if (turn > 8 * STEP + 1e-8) {
          sensor.turnOverLimit++
          data.excessTurns++
        }
        if (j < 0) {
          errors.shotWithoutTarget++
          continue
        }
        const seen = firstContact[Math.min(i, j) * 8 + Math.max(i, j)]
        if (!seen) {
          sensor.notVisibleAtShot++
          data.occludedShots++
          errors.missingTargetLOS++
        }
        sensor.allShots.push(step - m.acquisition)
        if (!m.fired) {
          m.fired = true
          data.firstShots++
          const delay = step - m.acquisition
          sensor.firstShot.push(delay)
          if (seen) sensor.sightToShot.push(step - seen)
          if (delay * STEP < 0.26) data.fastFirstShots++
        }
      }
      if (e.type === 'kill') {
        if (firstKill < 0) firstKill = step
        const row = {
          id: i,
          deathTick: step,
          previousLeader: lead === i,
          previouslyLed: !!everLed[i],
          respawnTick: null,
          returnTick: null,
        }
        deaths.push(row)
        pending[i] = row
      }
      if (e.type === 'respawn' && pending[i]) pending[i].respawnTick = step
    }
    for (const c of game.crystals) {
      xp += c.value
      natural += Number(c.natural)
    }
    const ledger = game.ledger
    const expected =
      ledger.initial + ledger.natural + ledger.converted + ledger.minted - ledger.expired - ledger.lost
    if (xp !== expected || ledger.minted > totalDeaths) errors.ledger++
    let weighted = game.orbs.length
    for (const pool of scheduled) {
      if (step % pool.period === 0) pool.remaining = pool.cap
      let count = 0
      for (const orb of game.orbs) if (orb.kind === pool.kind) count++
      if (count !== pool.remaining) errors.orbSchedule++
      weighted -= count
    }
    if (
      game.arrows.length > ARROW_CAP ||
      natural > CRYSTALS.cap ||
      game.crystals.length > CRYSTALS.cap + 25 * totalDeaths ||
      game.orbs.length > ORB_CAP ||
      weighted > ORBS.cap
    )
      errors.cap++
    const rank = game.rankings()
    const current = rank[0].xp > LEVELS[0] ? rank[0].id : -1
    if (current !== lead) changes.push([step, current])
    lead = current
    if (lead >= 0) {
      everLed[lead] = 1
      if (step <= 180 / STEP) captainTime[lead]++
      const death = pending[lead]
      if (death?.respawnTick && !death.returnTick) death.returnTick = step
    }
    if (step % 60 === 0 && checkpoints.includes(step / 60)) {
      ranksAt[step / 60] = { ids: rank.map((a: any) => a.id), xp: rank.map((a: any) => a.xp) }
    }
    for (let i = 0; i < 8; i++) {
      const a = players[i],
        p = last[i]
      p.x = a.x
      p.z = a.z
      p.hp = a.hp
      p.xp = a.xp
      p.yaw = a.yaw
      p.charging = a.charging
    }
  }
  if (!game.done || game.time !== 300) throw Error('late end')
  errors.overWall += game.ledger.overWall
  data.maxIdleSeconds = round(Math.max(...longestIdle) * STEP)
  const winner = game.rankings()[0].id
  const final = players.map((a: any) => ({
    id: a.id,
    role: slots[a.id],
    name: a.name,
    xp: a.xp,
    level: a.level,
    kills: a.kills,
    deaths: a.deaths,
    shots: shots[a.id],
    hits: hits[a.id],
    maxIdle: round(longestIdle[a.id] * STEP),
    orbs: pickup[a.id],
  }))
  const mid = ranksAt[150]
  const mostLeading = Array.from(captainTime).indexOf(Math.max(...captainTime))
  const lastSwitch = changes.at(-1)[0]
  return {
    seed,
    winner,
    topXP: final[winner].xp,
    secondXP: ranksAt[300].xp[1],
    firstKillSec: round(firstKill * STEP),
    longestLeaderFirst180: mostLeading,
    leadingTicksFirst180: [...captainTime],
    lastSwitchTick: lastSwitch,
    halfWinnerRank: mid.ids.indexOf(winner) + 1,
    halfWinnerDeficit: mid.xp[0] - mid.xp[mid.ids.indexOf(winner)],
    ranksAt,
    summary: data,
    orbs: { sites: pickupSites.size, ringPickups, activations },
    final,
    changes,
    deaths,
  }
}
const matches = seeds.map(run)
const all = matches.flatMap((m) => m.final)
const reactions = (ids: number[]) => {
  const s = ids.map((i) => sensors[i])
  const first = s.flatMap((r) => r.firstShot),
    draws = s.flatMap((r) => r.drawDelay)
  const seconds = (values: number[]) => agg(values.map((t) => round(t * STEP)))
  return {
    acquisitions: sum(s.map((r) => r.acquisitions)),
    firstDrawSeconds: seconds(draws),
    firstShotSeconds: seconds(first),
    firstShotUnder260ms: first.filter((t) => t * STEP < 0.26).length,
    allShots: sum(s.map((r) => r.allShots.length)),
    preActionInvisible: sum(s.map((r) => r.notVisibleAtShot)),
    firstShotSinceContinuousVisibilitySeconds: seconds(s.flatMap((r) => r.sightToShot)),
    maxReleaseTurnDegrees: round((Math.max(...s.map((r) => r.maxTurn)) * 180) / Math.PI),
    releaseTurnOver8radPerSec: sum(s.map((r) => r.turnOverLimit)),
  }
}
function group(ids: number[]) {
  const rows = all.filter((a) => ids.includes(a.id))
  const wins = matches.filter((m) => ids.includes(m.winner)).length
  const kills = sum(rows.map((a) => a.kills)),
    deaths = sum(rows.map((a) => a.deaths)),
    shots = sum(rows.map((a) => a.shots)),
    hits = sum(rows.map((a) => a.hits))
  return {
    ids,
    entries: rows.length,
    wins,
    winShare: ratio(wins, matches.length),
    winRatePerSeat: ratio(wins, rows.length),
    kills,
    deaths,
    killsPerSeat: ratio(kills, rows.length),
    deathsPerSeat: ratio(deaths, rows.length),
    KDR: ratio(kills, deaths),
    xp: agg(rows.map((a) => a.xp)),
    level: agg(rows.map((a) => a.level)),
    levelCounts: tally(
      rows.map((a) => a.level),
      6,
    ),
    shots,
    hits,
    hitRate: ratio(hits, shots),
    zeroKills: rows.filter((a) => !a.kills).length,
    powers: Object.fromEntries(
      keys.map((k) => [k, [sum(rows.map((a) => a.orbs[k][0])), sum(rows.map((a) => a.orbs[k][1]))]]),
    ),
    reaction: reactions(ids),
  }
}
const powers = (ms: any[]) => {
  const rows = ms.flatMap((m) => m.final)
  const total = sum(rows.flatMap((a) => keys.map((k) => a.orbs[k][0])))
  return {
    games: ms.length,
    total,
    distinctSitesPerGame: agg(ms.map(m => m.orbs.sites)),
    ringPickupsPerGame: agg(ms.map(m => m.orbs.ringPickups)),
    activationsPerGame: agg(ms.map(m => m.orbs.activations)),
    byKind: Object.fromEntries(
      keys.map((k) => {
        const consumed = sum(rows.map((a) => a.orbs[k][0]))
        const converted = sum(rows.map((a) => a.orbs[k][1]))
        return [
          k,
          {
            name: POWERS[k].name,
            ...(isScheduled(k)
              ? { refill: SCHEDULED_ORBS[k] }
              : { weight: POWERS[k].weight, weightedChance: ratio(POWERS[k].weight, POWER_WEIGHT_TOTAL) }),
            consumed,
            share: ratio(consumed, total),
            activated: consumed - converted,
            converted,
            conversionRate: ratio(converted, consumed),
            gamesPicked: ms.filter((m) => m.final.some((a) => a.orbs[k][0])).length,
            gamesActivated: ms.filter((m) => m.final.some((a) => a.orbs[k][0] > a.orbs[k][1])).length,
          },
        ]
      }),
    ),
  }
}
const milestones = checkpoints.slice(0, -1).map((t) => {
  const held = matches.filter((m) => m.winner === m.ranksAt[t].ids[0])
  return {
    t,
    leaderWon: held.length,
    keptWithoutInterruption: held.filter((m) => m.lastSwitchTick <= t / STEP).length,
    winnerBelowOnXP: matches.filter((m) => {
      const r = m.ranksAt[t]
      return r.xp[0] > r.xp[r.ids.indexOf(m.winner)]
    }).length,
  }
})
const deaths = matches.flatMap((m) =>
  m.deaths.map((d) => ({ ...d, seed: m.seed, champion: m.winner === d.id })),
)
function comeback(rows: any[]) {
  const respawned = rows.filter((d) => d.respawnTick !== null)
  const returned = respawned.filter((d) => d.returnTick !== null)
  return {
    deaths: rows.length,
    withRespawn: respawned.length,
    reachedFirstNextLife: returned.length,
    rateAmongRespawns: ratio(returned.length, respawned.length),
    matchesWithReturn: new Set(returned.map((r) => r.seed)).size,
    distinctPlayerMatchesWithReturn: new Set(returned.map((r) => r.seed + '/' + r.id)).size,
    returnAndWon: returned.filter((r) => r.champion).length,
    secondsRespawnToFirst: agg(returned.map((r) => round((r.returnTick - r.respawnTick) * STEP))),
  }
}
const profile = {
  design: {
    seeds: '1..100 inclusive, sequential and unfiltered',
    ticksPerMatch: 18000,
    ticksExecuted: 18000 * matches.length,
    tickRate: 1 / STEP,
    allBots: true,
    matchSeconds: MATCH_TIME,
    slots,
    substitute:
      'id=0 uses roamer policy in player starting lane. Seven official bot seats are independent of this slot.',
    chronology:
      'All rankings use game.rankings() after every step. Changes = [tick,id]. A lead requires >10 XP, -1 means no earned lead.',
    comeback:
      'Death while leading uses the preceding tick. A successful return requires #1 after respawn in the very next life. Previously-led includes leaders who lost the lead before dying.',
    reaction:
      'Only the first shot of each continuous BotController target lock counts in the first-shot delay distribution. Seen clock starts when both live and geometrically visible within 22 m before movement. No shot episodes count toward acquisitions but not first-shot timing.',
    movement:
      'Reset each 1m displacement, death or respawn. Flag one episode at 3s / 6s without a new 1m displacement. RecoveryStarts count actual controller interventions, not confirmed stalls.',
    powers:
      'Per-seat orbs pairs are [times picked, inactive pickups converted to +2 XP]. ByKind share measures pickups, not RNG spawn distribution.',
    bins: 'Array histograms ordered from level 1 or rank 1 upward. Reported wins divided by games = winShare, divided by games × seats in group = winRatePerSeat.',
    balance: { LEVELS, CRYSTALS, ORBS, SCHEDULED_ORBS },
    run: 'bun scripts/qa/league.ts',
  },
  summary: {
    games: matches.length,
    entries: all.length,
    roles: {
      substitute: group([0]),
      hunter: group([1, 2]),
      roamer: group([3, 4, 5]),
      scavenger: group([6, 7]),
      roamerIncludingSubstitute: group([0, 3, 4, 5]),
    },
    slots: Array.from({ length: 8 }, (_, i) => group([i])),
    economy: {
      topXP: agg(matches.map((m) => m.topXP)),
      winnersLevel5Or6: matches.filter((m) => m.topXP >= 80).length,
      overallLevel: agg(all.map((a) => a.level)),
      finalLevelCount: tally(
        all.map((a) => a.level),
        6,
      ),
      topSecondDifference: agg(matches.map((m) => m.topXP - m.secondXP)),
      winnersByXPtie: matches.filter((m) => m.topXP === m.secondXP).length,
      first10TopXP: matches.slice(0, 10).map((m) => m.topXP),
      first10Median: agg(matches.slice(0, 10).map((m) => m.topXP)).p50,
    },
    lead: {
      milestones,
      firstEarnedLeaderWon: matches.filter((m) => m.changes[0][1] === m.winner).length,
      leaderMostTicksFirst180Won: matches.filter((m) => m.longestLeaderFirst180 === m.winner).length,
      differentLeadersPerGame: agg(
        matches.map((m) => new Set(m.changes.filter((c) => c[1] !== -1).map((c) => c[1])).size),
      ),
      changesAfterHalf: agg(matches.map((m) => m.changes.filter((c) => c[0] > 150 / STEP).length)),
      winnerHalfRankCount: tally(
        matches.map((m) => m.halfWinnerRank),
        8,
      ),
      winnerHalfDeficit: agg(matches.map((m) => m.halfWinnerDeficit)),
      bottomHalfWinners: matches.filter((m) => m.halfWinnerRank > 4).length,
      strictComebackBy20XP: matches.filter((m) => m.halfWinnerDeficit >= 20).length,
      winnerNeverLedFirstHalf: matches.filter(
        (m) => !m.changes.some((c) => c[0] <= 150 / STEP && c[1] === m.winner),
      ).length,
      lastLeadChangeSec: agg(matches.map((m) => round(m.lastSwitchTick * STEP))),
      winningAfterAnyDeath: matches.filter((m) => m.final[m.winner].deaths > 0).length,
      winningAfterLateDeath: matches.filter((m) =>
        m.deaths.some((d) => d.id === m.winner && d.deathTick > 150 / STEP),
      ).length,
      deathWhileFirst: comeback(deaths.filter((d) => d.previousLeader)),
      deathAfterEarlierLead: comeback(deaths.filter((d) => d.previouslyLed)),
      allDeaths: comeback(deaths),
      lateLeaderDeaths: comeback(deaths.filter((d) => d.previousLeader && d.deathTick > 150 / STEP)),
      firstKillSec: agg(matches.map((m) => m.firstKillSec)),
    },
    movement: {
      maxIdlePerGameSeconds: agg(matches.map((m) => m.summary.maxIdleSeconds)),
      idleOver3: sum(matches.map((m) => m.summary.idleOver3)),
      idleOver6: sum(matches.map((m) => m.summary.idleOver6)),
      recoveryStarts: sum(matches.map((m) => m.summary.recoveryStarts)),
      stateTicks: activity,
      violations,
    },
    reaction: reactions([0, 1, 2, 3, 4, 5, 6, 7]),
    powerFirst10: powers(matches.slice(0, 10)),
    powerAll: powers(matches),
    errors,
  },
  matches,
}
if (process.argv.includes('--detail')) console.log(JSON.stringify(profile))
else report(profile)

function report(run: typeof profile) {
  const { matches, summary, design } = run
  if (
    matches.length !== 100 ||
    matches.some((r, i) => r.seed !== i + 1) ||
    matches.some((r) => r.final.length !== 8)
  )
    throw Error('missing sample')
  const entries = matches.flatMap((r) => r.final)
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  const total = (key: string) => sum(entries.map((a) => a[key]))
  if (total('deaths') !== total('kills') || total('deaths') !== matches.flatMap((r) => r.deaths).length)
    throw Error('death mismatch')
  if (total('shots') !== summary.reaction.allShots) throw Error('shot mismatch')
  if (summary.powerAll.total !== sum(Object.values(summary.powerAll.byKind).map((p) => p.consumed)))
    throw Error('power mismatch')
  const leadSwapsAfter = [0, 150, 180, 240, 270, 290].map((second) => {
    let swaps = 0,
      gamesWithChange = 0,
      priorLeaderKilledSameTick = 0,
      finalSwapWithLeaderKilled = 0
    for (const m of matches) {
      let changed = false
      for (let i = 1; i < m.changes.length; i++) {
        const [tick, id] = m.changes[i],
          prior = m.changes[i - 1][1]
        if (tick <= second * 60 || prior < 0 || id < 0) continue
        changed = true
        swaps++
        if (m.deaths.some((d) => d.id === prior && d.deathTick === tick)) {
          priorLeaderKilledSameTick++
          if (i === m.changes.length - 1) finalSwapWithLeaderKilled++
        }
      }
      if (changed) gamesWithChange++
    }
    return { second, gamesWithChange, swaps, priorLeaderKilledSameTick, finalSwapWithLeaderKilled }
  })
  const slots = summary.slots.map((r, i) => ({
    id: i,
    name: matches[0].final[i].name,
    group: design.slots[i],
    wins: r.wins,
    winRate: r.winRatePerSeat,
    meanKills: r.killsPerSeat,
    meanDeaths: r.deathsPerSeat,
    meanXP: r.xp.mean,
    meanLevel: r.level.mean,
  }))
  const timeline = matches.map((r) => ({
    seed: r.seed,
    winner: r.winner,
    winnerXP: r.topXP,
    secondXP: r.secondXP,
    leader60: r.ranksAt[60].ids[0],
    leader120: r.ranksAt[120].ids[0],
    leader150: r.ranksAt[150].ids[0],
    leader180: r.ranksAt[180].ids[0],
    leader270: r.ranksAt[270].ids[0],
    halfWinnerRank: r.halfWinnerRank,
    halfWinnerDeficit: r.halfWinnerDeficit,
    lastSwitchTick: r.lastSwitchTick,
    leaderDeaths: r.deaths.filter((d) => d.previousLeader).length,
    sameLifeReturns: r.deaths.filter((d) => d.previousLeader && d.returnTick).length,
  }))
  console.log(
    JSON.stringify(
      {
        design,
        detail:
          'Use --detail to include the per-game audit trail. Changes after T exclude the initial earned leader and count swaps with tick > T*60. Co-occurrence of a death and a lead change need not imply sole causality.',
        totals: {
          kills: total('kills'),
          deaths: total('deaths'),
          shots: total('shots'),
          hits: total('hits'),
        },
        summary: { ...summary, slots, lead: { ...summary.lead, leadSwapsAfter } },
        timeline,
      },
      null,
      2,
    ),
  )
}

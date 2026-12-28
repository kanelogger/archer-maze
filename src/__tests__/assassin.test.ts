import { describe, expect, it } from 'vitest'
import {
  ASSASSIN_COOLDOWN,
  ASSASSIN_RANGE,
  ASSASSIN_SPEEDS,
  BOOST,
  CELL,
  CRYSTALS,
  HEIGHT,
  LEVELS,
  MAGNET,
  RADIUS,
  SIZE,
  STEP,
} from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { applyPower, createActor, meleeTargets, moveSpeed } from '../core/combat'
import { hasLineOfSight } from '../core/collision'
import { center } from '../core/maze'
import { statsFor } from '../core/progression'
import type { Command, Maze } from '../core/types'

function openMaze(): Maze {
  const walls = new Uint8Array(SIZE * SIZE)
  const open: number[] = []
  for (let z = 0; z < SIZE; z++) {
    for (let x = 0; x < SIZE; x++) {
      const idx = z * SIZE + x
      if (x === 0 || z === 0 || x === SIZE - 1 || z === SIZE - 1) walls[idx] = 1
      else open.push(idx)
    }
  }
  return { walls, open, plazas: [Math.floor(SIZE / 2) * SIZE + Math.floor(SIZE / 2)] }
}

const idle = (yaw = 0): Command => ({
  move: { x: 0, z: 0 },
  yaw,
  pitch: 0,
  draw: false,
  release: false,
  pressed: false,
  held: false,
})

function findOpenStrip(maze: Maze, cellsNeeded: number) {
  for (let z = 1; z < SIZE - 1; z++) {
    let run = 0
    for (let x = 1; x < SIZE - 1; x++) {
      if (!maze.walls[z * SIZE + x]) {
        run++
        if (run >= cellsNeeded) {
          return { xStart: x - cellsNeeded + 1, z }
        }
      } else {
        run = 0
      }
    }
  }
  throw new Error(`No open horizontal strip of length ${cellsNeeded}`)
}

function findWallCorner(maze: Maze) {
  for (let z = 1; z < SIZE - 2; z++) {
    for (let x = 1; x < SIZE - 2; x++) {
      const idx = z * SIZE + x
      // L-corner: (x, z) and (x+1, z+1) are open, (x, z+1) is a wall.
      // Placing actor in (x, z) and crystal in (x+1, z+1) near their shared vertex keeps
      // them within MAGNET while the segment cuts through the wall tile (x, z+1).
      if (!maze.walls[idx] && maze.walls[idx + SIZE] && !maze.walls[idx + SIZE + 1]) {
        const cx = (x + 1) * CELL
        const cz = (z + 1) * CELL
        return {
          actorPos: { x: cx - 0.6, z: cz - 0.3 },
          crystalPos: { x: cx + 0.3, z: cz + 0.6 },
        }
      }
    }
  }
  throw new Error('No wall corner found')
}

function verifyLedger(game: GameSimulation) {
  const actorXp = game.actors.reduce((sum, a) => sum + a.xp, 0)
  const crystalXp = game.crystals.reduce((sum, c) => sum + c.value, 0)
  const { initial, natural, converted, minted, lost, expired } = game.ledger
  expect(actorXp + crystalXp).toBe(initial + natural + converted + minted - lost - expired)
}

function placeFarAway(game: GameSimulation, keepIds: number[]) {
  const keep = new Set(keepIds)
  for (const a of game.actors) {
    if (!keep.has(a.id)) a.hp = 0
    if (!keep.has(a.id)) a.respawn = 999
  }
  game.orbs.length = 0
  const removed = game.crystals.reduce((sum, c) => sum + c.value, 0)
  game.crystals.length = 0
  game.ledger.expired += removed
  game.arrows.length = 0
}

describe('assassin progression and role management (P1-1)', () => {
  it('switches player role only at tick 0 while keeping all 7 bots as archer', () => {
    const game = new GameSimulation(12, false, 'archer')
    expect(game.actors[0].role).toBe('archer')
    expect(game.history.role).toBe('archer')
    game.setPlayerRole('assassin')
    expect(game.actors[0]).toMatchObject({
      role: 'assassin',
      scale: 1,
      radius: RADIUS,
      height: HEIGHT,
      speed: ASSASSIN_SPEEDS[0],
    })
    expect(game.history.role).toBe('assassin')
    for (let i = 1; i < game.actors.length; i++) expect(game.actors[i].role).toBe('archer')
    game.step(idle(game.actors[0].yaw))
    expect(game.tick).toBe(1)
    game.setPlayerRole('archer')
    expect(game.actors[0].role).toBe('assassin')
    expect(game.history.role).toBe('assassin')
  })

  it('keeps role, constant size and ASSASSIN_SPEEDS across crystals, duplicate orbs, multi-level jumps, max-level scoring and respawn', () => {
    const game = new GameSimulation(21, false, 'assassin')
    const player = game.actors[0]
    placeFarAway(game, [0])

    // Normal crystal pickup: 10 -> 20 (Lv1 -> Lv2)
    game.crystals.push({ id: 9001, x: player.x, z: player.z, value: 10, natural: true, age: 0 })
    game.ledger.natural += 10
    player.hp = 2
    game.step(idle(player.yaw))
    expect(player).toMatchObject({
      role: 'assassin',
      xp: 20,
      level: 2,
      hp: player.maxHp,
      scale: 1,
      radius: RADIUS,
      height: HEIGHT,
      speed: ASSASSIN_SPEEDS[1],
    })

    // Duplicate orb conversion XP: full-health heal converts +2 XP (20 -> 22)
    game.orbs.push({ id: 9002, kind: 'heal', x: player.x, z: player.z })
    game.step(idle(player.yaw))
    expect(player).toMatchObject({
      role: 'assassin',
      xp: 22,
      level: 2,
      scale: 1,
      radius: RADIUS,
      height: HEIGHT,
      speed: ASSASSIN_SPEEDS[1],
    })

    // Multi-level jump: +100 XP (22 -> 122, Lv2 -> Lv6)
    player.hp = 1
    game.crystals.push({ id: 9003, x: player.x, z: player.z, value: 100, natural: true, age: 0 })
    game.ledger.natural += 100
    game.step(idle(player.yaw))
    expect(player).toMatchObject({
      role: 'assassin',
      xp: 122,
      level: 6,
      hp: player.maxHp,
      scale: 1,
      radius: RADIUS,
      height: HEIGHT,
      speed: ASSASSIN_SPEEDS[5],
    })

    // Speed buff on Lv6 assassin reaches 13.988 m/s
    applyPower(player, 'speed')
    expect(moveSpeed(player)).toBeCloseTo(ASSASSIN_SPEEDS[5] * BOOST, 6)
    expect(moveSpeed(player)).toBeCloseTo(13.988, 3)

    // Max-level continued scoring stays Lv6 assassin with constant size & speed
    game.crystals.push({ id: 9004, x: player.x, z: player.z, value: 25, natural: true, age: 0 })
    game.ledger.natural += 25
    game.step(idle(player.yaw))
    expect(player).toMatchObject({
      role: 'assassin',
      xp: 147,
      level: 6,
      scale: 1,
      radius: RADIUS,
      height: HEIGHT,
      speed: ASSASSIN_SPEEDS[5],
    })

    // Death & respawn preserve assassin stats
    player.hp = 0
    player.respawn = STEP
    player.xp = LEVELS[0]
    game.step(idle(player.yaw))
    expect(player).toMatchObject({
      role: 'assassin',
      level: 1,
      scale: 1,
      radius: RADIUS,
      height: HEIGHT,
      speed: ASSASSIN_SPEEDS[0],
    })
  })
})

describe('assassin melee geometry (P2-4)', () => {
  const maze = openMaze()
  const basePos = { x: 25, z: 25 }

  it('reaches a diagonal target at 3.53 m but cannot cleave around a solid corner', () => {
    const corner = openMaze()
    const edge = 5 * CELL
    const attacker = createActor(0, 'A', { x: edge - 0.9, z: edge - 1.5 }, 0, 'assassin')
    const right = createActor(1, 'R', { x: edge + 1.38, z: edge + 1.2 }, 0)
    const left = createActor(2, 'L', { x: attacker.x - 2.28, z: right.z }, 0)
    const group = [attacker, right, left]
    expect(meleeTargets(corner, attacker, group)).toEqual([right, left])
    // Both endpoints stay in open tiles. The segment alone crosses the wall.
    corner.walls[4 * SIZE + 5] = 1
    expect(hasLineOfSight(corner, attacker, right)).toBe(false)
    expect(meleeTargets(corner, attacker, group)).toEqual([left])
  })

  it('keeps the 3.6 m reach and the 15-tick repeat window together', () => {
    expect(ASSASSIN_RANGE).toBe(3.6)
    expect(ASSASSIN_COOLDOWN).toBe(0.25)
    expect(ASSASSIN_COOLDOWN / STEP).toBe(15)
  })

  it('cleaves two targets out to 3.6 m on one input, leaving victims beyond reach or arc unharmed', () => {
    const game = new GameSimulation(44, false, 'assassin')
    placeFarAway(game, [0, 1, 2, 3, 4])
    const [player, front, right, wide, far] = game.actors
    Object.assign(player, center(game.maze.plazas[0]), { yaw: 0 })
    const at = (d: number, degrees: number) => ({
      x: player.x + d * Math.sin((degrees * Math.PI) / 180),
      z: player.z + d * Math.cos((degrees * Math.PI) / 180),
    })
    Object.assign(front, at(3.6, 0))
    Object.assign(right, at(3.6, 45))
    Object.assign(wide, at(3.55, -45.1))
    Object.assign(far, at(3.61, -20))
    game.step({ ...idle(), pressed: true })
    expect([front.hp, right.hp, wide.hp, far.hp]).toEqual([3, 3, 5, 5])
    const contacts = game.events.filter(e => e.type === 'hurt' && e.source === player.id)
    expect(contacts).toHaveLength(2)
    for (const { hit } of contacts) {
      expect(Math.hypot(hit!.x - player.x, hit!.z - player.z)).toBeCloseTo(ASSASSIN_RANGE - RADIUS)
    }
    expect(game.history).toMatchObject({ slashes: 1, hits: 1, hitTargets: 2 })
    verifyLedger(game)
  })

  it('aligns range by victim radius increment relative to Lv1 RADIUS', () => {
    const attacker = createActor(0, 'A', basePos, 0, 'assassin')
    const lv1 = createActor(1, 'Lv1', { x: basePos.x, z: basePos.z + ASSASSIN_RANGE }, 0, 'archer')
    expect(meleeTargets(maze, attacker, [attacker, lv1])).toEqual([lv1])
    lv1.z = basePos.z + ASSASSIN_RANGE + 0.01
    expect(meleeTargets(maze, attacker, [attacker, lv1])).toEqual([])

    const lv6 = createActor(2, 'Lv6', basePos, 0, 'archer')
    Object.assign(lv6, statsFor(LEVELS[5], 'archer'))
    const maxCenterDist = ASSASSIN_RANGE + (lv6.radius - RADIUS)
    lv6.z = basePos.z + maxCenterDist
    expect(meleeTargets(maze, attacker, [attacker, lv6])).toEqual([lv6])
    lv6.z = basePos.z + maxCenterDist + 0.01
    expect(meleeTargets(maze, attacker, [attacker, lv6])).toEqual([])
  })

  it('applies 45° standard arc, 75° close padding arc, and forbids backstabbing', () => {
    const attacker = createActor(0, 'A', basePos, 0, 'assassin')
    const atAngle = (dist: number, deg: number) => {
      const rad = (deg * Math.PI) / 180
      return { x: basePos.x + Math.sin(rad) * dist, z: basePos.z + Math.cos(rad) * dist }
    }

    // Standard distance (2.0m): 45° hits, 46° misses
    const v = createActor(1, 'V', atAngle(2.0, 45), 0, 'archer')
    expect(meleeTargets(maze, attacker, [attacker, v])).toEqual([v])
    Object.assign(v, atAngle(2.0, 46))
    expect(meleeTargets(maze, attacker, [attacker, v])).toEqual([])

    // Close padding (Lv1 vs Lv1: 0.42 + 0.42 + 0.35 = 1.19m): 75° hits, 76° misses
    Object.assign(v, atAngle(1.19, 75))
    expect(meleeTargets(maze, attacker, [attacker, v])).toEqual([v])
    Object.assign(v, atAngle(1.19, 76))
    expect(meleeTargets(maze, attacker, [attacker, v])).toEqual([])

    // Just outside close padding (1.20m): 70° misses
    Object.assign(v, atAngle(1.2, 70))
    expect(meleeTargets(maze, attacker, [attacker, v])).toEqual([])

    // Never hits behind attacker even when overlapping closely
    for (const angle of [90, 135, 180]) {
      Object.assign(v, atAngle(0.5, angle))
      expect(meleeTargets(maze, attacker, [attacker, v])).toEqual([])
    }
  })

  it('cleaves multiple valid enemies, skips dead/invulnerable, and respects wall LOS', () => {
    const blockedMaze = openMaze()
    const attacker = createActor(0, 'A', center(5 * SIZE + 5), 0, 'assassin')
    const left = createActor(1, 'L', { x: attacker.x - 0.8, z: attacker.z + 1.5 }, 0, 'archer')
    const right = createActor(2, 'R', { x: attacker.x + 0.8, z: attacker.z + 1.5 }, 0, 'archer')
    const invuln = createActor(3, 'I', { x: attacker.x, z: attacker.z + 1.2 }, 0, 'archer')
    invuln.invulnerable = 1
    const dead = createActor(4, 'D', { x: attacker.x, z: attacker.z + 1.0 }, 0, 'archer')
    dead.hp = 0

    expect(meleeTargets(blockedMaze, attacker, [attacker, left, right, invuln, dead])).toEqual([left, right])

    // Place a wall tile between attacker and a victim within range
    blockedMaze.walls[6 * SIZE + 5] = 1
    attacker.z = 6 * CELL - 0.5
    const behindWall = createActor(5, 'W', { x: attacker.x, z: 6 * CELL + 0.5 }, 0, 'archer')
    expect(hasLineOfSight(blockedMaze, attacker, behindWall)).toBe(false)
    expect(meleeTargets(blockedMaze, attacker, [attacker, behindWall])).toEqual([])
  })
})

describe('assassin simulation timing, input, crystal magnet, and economy', () => {
  it('resolves slashes after movement and collectOrbs (P2-2) and clears protection on slash', () => {
    const game = new GameSimulation(44, false, 'assassin')
    const strip = findOpenStrip(game.maze, 3)
    const p = game.actors[0]
    const bot = game.actors[1]
    placeFarAway(game, [0, 1])
    const pos = center(strip.z * SIZE + strip.xStart + 1)
    Object.assign(p, { x: pos.x, z: pos.z, yaw: Math.PI / 2, pitch: 0, invulnerable: 3 })
    Object.assign(bot, { x: pos.x + 1.5, z: pos.z, yaw: -Math.PI / 2, pitch: 0, hp: 5, armor: 0, invulnerable: 0 })
    // Place an armor orb directly on bot and a claw orb directly on player:
    // Both MUST be picked up before resolveSlashes() runs.
    game.orbs.push({ id: 9101, kind: 'armor', x: bot.x, z: bot.z })
    game.orbs.push({ id: 9102, kind: 'claw', x: p.x, z: p.z })
    game.step({ ...idle(Math.PI / 2), pressed: true })
    expect(p.invulnerable).toBe(0)
    expect(p.claw).toBe(true)
    // Bot got +3 armor from collectOrbs, then took 3 claw-boosted slash damage -> armor broken, HP still 5.
    expect(bot.armor).toBe(0)
    expect(bot.armorTime).toBe(0)
    expect(bot.hp).toBe(5)
    const slashIdx = game.events.findIndex((e) => e.type === 'slash' && e.actor === 0)
    const hurtIdx = game.events.findIndex((e) => e.type === 'hurt' && e.source === 0)
    expect(slashIdx).toBeGreaterThanOrEqual(0)
    expect(hurtIdx).toBeGreaterThan(slashIdx)
    expect(game.events[slashIdx].side).toBe(1)
  })

  it('auto-slashes while held every 0.25s, never slows movement, never slashes on release (P2-3)', () => {
    const game = new GameSimulation(55, false, 'assassin')
    const strip = findOpenStrip(game.maze, 4)
    const p = game.actors[0]
    placeFarAway(game, [0])
    const start = center(strip.z * SIZE + strip.xStart)
    Object.assign(p, { x: start.x, z: start.z, yaw: Math.PI / 2, pitch: 0 })
    const slashTicks: number[] = []
    const sides: Array<-1 | 1 | undefined> = []
    // Hold left click for 50 ticks (slashes at tick 1, 16, 31, 46) while moving full speed +X
    for (let i = 0; i < 50; i++) {
      game.step({
        move: { x: 1, z: 0 },
        yaw: Math.PI / 2,
        pitch: 0,
        draw: true,
        release: false,
        pressed: i === 0,
        held: true,
      })
      const slash = game.events.find((e) => e.type === 'slash' && e.actor === 0)
      if (slash) {
        slashTicks.push(game.tick)
        sides.push(slash.side)
      }
      expect(Math.hypot(p.vx, p.vz)).toBeCloseTo(ASSASSIN_SPEEDS[0], 4)
    }
    expect(slashTicks).toEqual([1, 16, 31, 46])
    expect(sides).toEqual([1, -1, 1, -1])

    // Release after waiting past cooldown does NOT trigger an extra slash
    const waitTicks = Math.round(ASSASSIN_COOLDOWN / STEP)
    for (let i = 0; i < waitTicks; i++) game.step(idle(Math.PI / 2))
    game.step({ ...idle(Math.PI / 2), draw: true, release: true, pressed: false, held: false })
    expect(game.events.some((e) => e.type === 'slash')).toBe(false)
  })

  it('kills in 3 base hits or 2 claw hits, drops crystals, and conserves XP ledger', () => {
    const game = new GameSimulation(66, false, 'assassin')
    const strip = findOpenStrip(game.maze, 3)
    const p = game.actors[0]
    const bot = game.actors[1]
    placeFarAway(game, [0, 1])
    const pos = center(strip.z * SIZE + strip.xStart + 1)
    Object.assign(p, { x: pos.x, z: pos.z, yaw: Math.PI / 2, pitch: 0 })
    Object.assign(bot, { x: pos.x + 1.5, z: pos.z, yaw: -Math.PI / 2, pitch: 0, hp: 5, invulnerable: 0, xp: 20 })
    game.ledger.natural += 10

    const cdTicks = Math.round(ASSASSIN_COOLDOWN / STEP)
    const pinTarget = (t: typeof bot) => Object.assign(t, { x: pos.x + 1.5, z: pos.z, yaw: -Math.PI / 2, invulnerable: 0 })
    // Hit 1: 5 -> 3
    pinTarget(bot)
    game.step({ ...idle(Math.PI / 2), pressed: true })
    expect(bot.hp).toBe(3)
    for (let i = 0; i < cdTicks - 1; i++) game.step(idle(Math.PI / 2))
    // Hit 2: 3 -> 1
    pinTarget(bot)
    game.step({ ...idle(Math.PI / 2), pressed: true })
    expect(bot.hp).toBe(1)
    for (let i = 0; i < cdTicks - 1; i++) game.step(idle(Math.PI / 2))
    // Hit 3: 1 -> 0 (kill + drop crystals)
    pinTarget(bot)
    game.step({ ...idle(Math.PI / 2), pressed: true })
    expect(bot.hp).toBe(0)
    expect(p.kills).toBe(1)
    expect(game.crystals.length).toBeGreaterThan(0)
    verifyLedger(game)

    // Repeat with claw: 2 hits kill a 5 HP target
    const bot2 = game.actors[2]
    Object.assign(bot2, { hp: 5, maxHp: 5, respawn: 0 })
    applyPower(p, 'claw')
    for (let i = 0; i < cdTicks - 1; i++) game.step(idle(Math.PI / 2))
    pinTarget(bot2)
    game.step({ ...idle(Math.PI / 2), pressed: true })
    expect(bot2.hp).toBe(2)
    for (let i = 0; i < cdTicks - 1; i++) game.step(idle(Math.PI / 2))
    pinTarget(bot2)
    game.step({ ...idle(Math.PI / 2), pressed: true })
    expect(bot2.hp).toBe(0)
    expect(p.kills).toBe(2)
    verifyLedger(game)
  })

  it('pulls a laterally offset crystal fast enough for a 13.988 m/s assassin, but drops lock behind walls (P2-1)', () => {
    const game = new GameSimulation(77, false, 'assassin')
    const strip = findOpenStrip(game.maze, 4)
    const p = game.actors[0]
    placeFarAway(game, [0])
    Object.assign(p, statsFor(LEVELS[5], 'assassin'))
    applyPower(p, 'speed')
    expect(moveSpeed(p)).toBeCloseTo(13.988, 3)
    expect(moveSpeed(p) + 4).toBeGreaterThan(CRYSTALS.speed)

    const start = center(strip.z * SIZE + strip.xStart)
    Object.assign(p, { x: start.x, z: start.z, yaw: Math.PI / 2, pitch: 0 })
    // Place crystal laterally offset inside MAGNET so a straight +X run cannot collide with it
    // (closest path distance 2.2m >> 0.5m pickup radius); it must chase and catch up.
    const crystal = { id: 9201, x: start.x + 0.2, z: start.z + 2.2, value: 5, natural: true, age: 0 }
    expect(Math.hypot(crystal.x - p.x, crystal.z - p.z)).toBeLessThan(MAGNET)
    expect(hasLineOfSight(game.maze, p, crystal)).toBe(true)
    game.crystals.push(crystal)
    game.ledger.natural += 5
    const xpBefore = p.xp
    for (let i = 0; i < 30; i++) {
      game.step({ ...idle(Math.PI / 2), move: { x: 1, z: 0 } })
    }
    expect(p.xp).toBe(xpBefore + 5)
    expect(game.crystals.find((c) => c.id === 9201)).toBeUndefined()

    // Sanity check: at the same 13.988 m/s movement speed without the assassin magnet boost
    // (base CRYSTALS.speed = 14 m/s), the laterally offset crystal cannot catch up within 30 ticks.
    const baseGame = new GameSimulation(77, false, 'assassin')
    const bp = baseGame.actors[0]
    placeFarAway(baseGame, [0])
    Object.assign(bp, statsFor(LEVELS[5], 'assassin'))
    applyPower(bp, 'speed')
    bp.role = 'archer'
    expect(moveSpeed(bp)).toBeCloseTo(13.988, 3)
    Object.assign(bp, { x: start.x, z: start.z, yaw: Math.PI / 2, pitch: 0 })
    const unboosted = { id: 9203, x: start.x + 0.2, z: start.z + 2.2, value: 5, natural: true, age: 0 }
    baseGame.crystals.push(unboosted)
    baseGame.ledger.natural += 5
    const baseXpBefore = bp.xp
    for (let i = 0; i < 30; i++) {
      baseGame.step({ ...idle(Math.PI / 2), move: { x: 1, z: 0 } })
    }
    expect(bp.xp).toBe(baseXpBefore)
    expect(baseGame.crystals.find((c) => c.id === 9203)).toBeDefined()
    expect(unboosted.z).toBeLessThan(start.z + 2.2)

    // Now test wall LOS break: crystal strictly within MAGNET radius across a wall corner MUST NOT be pulled
    const corner = findWallCorner(game.maze)
    Object.assign(p, corner.actorPos)
    const blocked = {
      id: 9202,
      ...corner.crystalPos,
      value: 3,
      natural: true,
      age: 0,
    }
    expect(Math.hypot(blocked.x - p.x, blocked.z - p.z)).toBeLessThan(MAGNET)
    expect(hasLineOfSight(game.maze, p, blocked)).toBe(false)
    game.crystals.push(blocked)
    game.ledger.natural += 3
    const startX = blocked.x,
      startZ = blocked.z
    for (let i = 0; i < 20; i++) game.step(idle(0))
    expect(blocked.x).toBe(startX)
    expect(blocked.z).toBe(startZ)
    expect(p.xp).toBe(xpBefore + 5)
  })
})

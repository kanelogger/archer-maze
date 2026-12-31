import { expect, it } from 'vitest'
import { BotController } from '../ai/BotController'
import { blockedByRing, jumpLead, observeJump } from '../ai/HunterSight'
import { JUMP_GRAVITY, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { stepLength } from '../core/Footing'
import { moveCircle, muzzle } from '../core/collision'
import { distance, rng } from '../core/math'
import { cell, center } from '../core/maze'

// An open square with one visible rival. Advancing only the decision clock
// lets the tests control what has and has not been observed on each step.
function encounter(id = 1, gap = 7.5) {
  const game = new GameSimulation(33, false, 'assassin')
  const controller = new BotController(rng(7))
  game.orbs.length = game.crystals.length = 0
  const tile = 9 * (SIZE + 1)
  const here = center(tile)
  game.maze.walls.fill(0)
  for (const a of game.actors) if (a.id && a.id !== id) a.hp = 0
  const bot = Object.assign(game.actors[id], here, { yaw: 0, pitch: 0 })
  const blade = Object.assign(game.actors[0], { x: here.x, z: here.z + gap, yaw: Math.PI, vz: -21 })
  const read = () => {
    game.tick++
    const cmd = controller.update(game).get(id)!
    bot.yaw = cmd.yaw
    bot.pitch = cmd.pitch
    return cmd
  }
  return { game, bot, blade, read, tile }
}

it('requires a visible approach and a fresh reaction before crossing a burst', () => {
  const { read, bot, blade } = encounter()
  for (let tick = 1; tick <= 15; tick++) expect(read().evade).toBeFalsy()
  const response = read()
  expect(response.evade).toBe(true)
  expect(response.move.z).toBeLessThan(0)
  expect(Math.abs(response.move.x)).toBeGreaterThan(.6)
  expect(response.release).toBe(false)
  expect(bot.hp).toBe(5)
  expect(blade.hp).toBe(5)
})

it('forgets the defence immediately behind stone and cannot follow a hidden change of direction', () => {
  const a = encounter(), b = encounter()
  for (const side of [a, b]) {
    for (let i = 0; i < 16; i++) side.read()
    side.game.maze.walls[side.tile + SIZE] = 1
    side.bot.charging = true
  }
  a.blade.vx = -18
  b.blade.vx = 18
  b.blade.yaw = 1
  b.blade.x += 1.25
  for (let i = 0; i < 3; i++) {
    const left = a.read(), right = b.read()
    expect(left).toEqual(right)
    expect(left.cancel).toBe(true)
    expect(left.evade || left.jump || left.release).toBeFalsy()
  }
  a.game.maze.walls[a.tile + SIZE] = 0
  for (let i = 0; i < 10; i++) expect(a.read().evade).toBeFalsy()
  expect(Array.from({ length: 6 }, a.read).some(c => c.evade)).toBe(true)
})

it('does not inspect an opponent’s weapon or movement controls', () => {
  const { read, blade } = encounter()
  for (const key of ['charging', 'charge', 'cooldown', 'stepCooldown', 'stepYaw', 'parry', 'stagger']) {
    Object.defineProperty(blade, key, { get() { throw Error('Unobservable state ' + key) } })
  }
  expect(Array.from({length: 20}, read).some(c => c.evade)).toBe(true)
})

it('allows a feint and reserves the long escape for a committed close or fast approach', () => {
  const slow = encounter(), retreat = encounter(), far = encounter(1, 8.5), close = encounter(1, 4.25)
  slow.blade.vz = close.blade.vz = -8
  retreat.blade.vz = 21
  for (const fixture of [slow, retreat, far]) {
    for (let i = 0; i < 25; i++) expect(fixture.read().evade).toBeFalsy()
  }
  expect(Array.from({length: 20}, close.read).some(c => c.evade)).toBe(true)
})

it('chooses the open exit instead of spending a step into stone', () => {
  const { game, read, bot, tile } = encounter()
  game.maze.walls[tile - SIZE] = 1
  game.maze.walls[tile - 1] = 1
  const cmd = Array.from({length: 20}, read).find(c => c.evade)!
  const exit = moveCircle(game.maze, bot, { x: stepLength * cmd.move.x, z: stepLength * cmd.move.z }, bot.radius)
  expect(exit.x).toBeGreaterThan(bot.x + 4)
  expect(distance(bot, exit)).toBeGreaterThan(4.5)
})

it('lets a hunter vault once on a second approach but never grants emergency jumps to scavengers', () => {
  for (const id of [1, 3, 6]) {
    const { bot, read } = encounter(id, 4.15)
    bot.stepCooldown = 1.32
    const commands = Array.from({length: 128}, read)
    expect(commands.filter(c => c.jump)).toHaveLength(id === 1 ? 1 : 0)
    expect(commands.some(c => c.evade)).toBe(false)
  }
})

it('gives a scavenger a short escape radius and leaves a roamer on its usual route', () => {
  for (const [id, gap, escapes] of [[6, 6, 1], [6, 6.3, 0], [3, 4, 0]]) {
    const { read } = encounter(id, gap)
    expect(Array.from({length: 25}, read).some(c => c.evade)).toBe(!!escapes)
  }
})

it('tracks the visible course after a burst before loosing at ordinary draw strength', () => {
  const { read, blade, bot, game } = encounter(1, 5.4)
  for (let i = 0; i < 26; i++) read()
  bot.charging = true
  bot.charge = .49
  const seen = game.tick + 1
  expect(read().release).toBe(false)
  blade.vz = 0
  while (game.tick < seen + 5) {
    bot.charge += STEP
    expect(read().release).toBe(false)
  }
  expect(read().release).toBe(true)
})

it('estimates an arc from two visible heights, preserves the reaction window and caps the correction', () => {
  const height = (tick: number) => .45 + 8 * STEP * tick - JUMP_GRAVITY * STEP * STEP * tick * (tick + 1) / 2
  let sight = observeJump(undefined, height(0), 0)
  for (let n = 1; n <= 17; n++) {
    sight = observeJump(sight, height(n), n)
    expect(sight.tick).toBe(6 * Math.floor(n / 6))
    const lift = jumpLead(sight, n, height(n), 1, 5.2, 24)
    if (n <= 12) expect(lift).toBe(0)
    if (n === 17) expect(lift).toBeCloseTo(.8 * height(n + 12), 6)
  }
  expect(jumpLead(sight, 33, .05, 1, 12, 24)).toBe(0)
})

it('only lets hunters adjust to a seen jump and never reads the opponent’s vertical velocity', () => {
  for (const id of [1, 3, 6]) {
    const air = encounter(id, 6), flat = encounter(id, 6)
    for (const fixture of [air, flat]) {
      Object.assign(fixture.blade, { role: 'archer', vz: 0 })
      Object.defineProperty(fixture.blade, 'vy', { get() { throw Error('Direct vertical velocity read') } })
      for (let i = 0; i < 48; i++) fixture.read()
      // Keep the first draw below its minimum duration while comparing
      // pitch. Releasing would put both brains on a new reaction timer.
      Object.assign(fixture.bot, { charging: true, charge: .05 })
    }
    let adjusted = false
    for (let i = 1; i <= 20; i++) {
      air.blade.y = i * STEP * 10 - .5 * JUMP_GRAVITY * STEP * STEP * i * (i + 1)
      const airborne = air.read(), ground = flat.read()
      if (i <= 13 || id !== 1) expect(airborne.pitch).toBe(ground.pitch)
      if (airborne.pitch > ground.pitch + .01) adjusted = true
    }
    expect(adjusted).toBe(id === 1)
  }
})

it('checks an actual visible wave crossing, excluding hidden, rear, expired and not-yet-readable fronts', () => {
  const { game, bot } = encounter()
  const origin = game.chimes.centres[0]
  Object.assign(bot, origin, { z: origin.z - 5 })
  const cast = { yaw: 0, pitch: 0 }
  const from = muzzle(bot)
  const blocked = () => blockedByRing(game, bot, cast, from, .38, 24)
  game.chimes.last[0] = 0
  game.tick = 60
  expect(blocked()).toBe(false)
  game.tick = 72
  expect(blocked()).toBe(true)
  expect(blockedByRing(game, bot, cast, from, .05, 24)).toBe(false)
  expect(blockedByRing(game, bot, cast, { ...from, y: 3.5 }, .38, 24)).toBe(false)
  bot.yaw = Math.PI
  expect(blocked()).toBe(false)
  bot.yaw = 0
  game.maze.walls[cell(origin)] = 1
  expect(blocked()).toBe(false)
  game.maze.walls[cell(origin)] = 0
  game.tick = 119
  expect(blocked()).toBe(false)
})

it('only a hunter waits for a passing crest, and never beyond its usual draw limit', () => {
  for (const id of [1, 3, 6]) {
    const { read, blade, bot, game } = encounter(id, 9)
    Object.assign(blade, { role: 'archer', vz: 0 })
    for (let i = 0; i < 80; i++) read()
    Object.assign(game.chimes.centres[0], { x: bot.x, z: bot.z + 4.5 })
    game.chimes.last[0] = game.tick + 1 - 72
    Object.assign(bot, { charging: true, charge: .45 })
    const shot = read()
    expect(shot.release).toBe(id !== 1)
    if (id === 1) {
      bot.charge = MAX_CHARGE - 2 * STEP
      expect(read().release).toBe(true)
    }
  }
})

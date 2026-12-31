import { expect, it } from 'vitest'
import { CELL, STEP } from '../config/balance'
import { hasLineOfSight, moveCircle } from '../core/collision'
import { checkCharge, stepCooldown, stepDestination, stepIndex, stepLength, stepTicks, strideAt } from '../core/Footing'
import { GameSimulation } from '../core/GameSimulation'
import { commandFromKeys, ReplayRecorder, type SoloInput } from '../core/soloReplay'
import { wallGrace } from '../core/WallStep'
import type { GameEvent, Role } from '../core/types'
import { DuelView } from '../lan/DuelView'
import type { Snapshot } from '../lan/protocol'

// The opening of seed 42 has an east wall 1.83 m away and an open
// northward tangent. Use ordinary keys throughout, including in replays.
function keys(t: number, jump: number): SoloInput {
  return {
    yaw: 0, pitch: -.15, f: Number(t > 0 && t === jump), r: Number(t === 0 || t < jump),
    evade: t === 0, jump: t === jump, held: false, pressed: false, release: false, cancel: false,
  }
}

function route(role: Role, at: number, edit?: (t: number, input: SoloInput, game: GameSimulation) => void) {
  const game = new GameSimulation(42, false, role)
  const a = game.actors[0]
  const record = new ReplayRecorder()
  let travel = 0, vertical = 0, evades = 0
  const kicks: GameEvent[] = []
  const trace = [{...a}]
  for (let t = 0; t < 38; t++) {
    const input = keys(t, at)
    edit?.(t, input, game)
    record.record(input)
    const {x, z, vy} = a
    game.step(commandFromKeys(input))
    travel += Math.hypot(a.x-x, a.z-z)
    if (a.vy > vy) vertical++
    const playerEvents = game.events.filter(e => !e.actor)
    kicks.push(...playerEvents.filter(e => e.type === 'kick'))
    evades += playerEvents.filter(e => e.type === 'evade').length
    trace.push({...a})
    expect(hasLineOfSight(game.maze, {x,z}, a)).toBe(true)
  }
  return {game, a, travel, vertical, evades, kicks, trace, record}
}

it.each(['archer', 'assassin'] as const)('uses one %s jump before or after a hard stop and pays for every metre', role => {
  for (const at of [1, 4, 5, 8, 15, 16, 18, stepTicks + wallGrace - 1]) {
    const { a, travel, vertical, evades, kicks, trace } = route(role, at)
    expect(kicks).toHaveLength(1)
    expect(evades).toBe(1)
    expect(vertical).toBe(1)
    expect(kicks[0].hit!.x).toBeCloseTo(CELL * 16, 6)
    expect(kicks[0].yaw).toBeCloseTo(0, 6)
    expect(travel).toBeGreaterThan(4.0)
    expect(travel).toBeLessThanOrEqual(stepLength + 1e-8)
    expect(a.stepCooldown).toBeCloseTo(stepCooldown - 37 * STEP, 8)
    expect(a.x).toBeCloseTo(71.58, 7)
    expect(Math.max(...trace.map(f => f.x))).toBeCloseTo(71.58, 7)
    expect(stepIndex(a)).toBe(-1)
    expect(a.invulnerable).toBe(0)
  }
})

it('keeps simultaneous Q+jump, a regular diagonal slide, and expired or abandoned contacts unchanged', () => {
  expect(route('archer', 0).kicks).toHaveLength(0)
  expect(route('archer', stepTicks + wallGrace).kicks).toHaveLength(0)
  expect(route('archer', 18, (t, key) => {
    if (t === 16) key.r = -1
  }).kicks).toHaveLength(0)
  const slide = route('assassin', 8, (t, key) => { if (t === 0) key.f = 1 })
  expect(slide.kicks).toHaveLength(0)
  expect(slide.a.stepYaw).toBeCloseTo(Math.PI / 4, 8)
  expect(slide.a.z - 33.75).toBeCloseTo(stepLength / Math.sqrt(2), 7)
  const blind = route('archer', 8, (_, key) => { key.f = 0 })
  expect(blind.kicks).toHaveLength(0)
  expect(blind.travel).toBeCloseTo(1.83, 7)
})

it('cannot use an airborne tap as a second launch or redirect a charge impulse', () => {
  const air = route('assassin', 8, (t, key) => {
    if (t === 0 || t > 8) key.jump = true
  })
  expect(air.vertical).toBe(1)
  expect(air.kicks).toHaveLength(0)
  for (const hit of [4, 11]) {
    const run = route('archer', 8, (t, key, g) => {
      if (t === hit) checkCharge(g.actors[0], 0, 1, {x: -1, y: 0, z: 0})
      if (t > 8) key.jump = true
    })
    expect(run.kicks).toHaveLength(Number(hit > 8))
    expect(run.trace.slice(hit+1).every(a => stepIndex(a) < 0)).toBe(true)
    expect(run.a.stepDelay).toBe(0)
    expect(run.a.x).toBeLessThan(71.1)
  }
})

it('re-sweeps a rounded corner that used to add a millimetre to the seventh stride', () => {
  const game = new GameSimulation(1)
  let at = {x: 62.05050241160207, z: 29.012370325773954}
  const angle = .21203422142497916
  for (let k = 0; k < stepTicks; k++) {
    const d = strideAt(k)
    const delta = {x: d * Math.sin(angle), z: d * Math.cos(angle)}
    const next = stepDestination(game.maze, at, delta, .42)
    expect(Math.hypot(next.x-at.x, next.z-at.z)).toBeLessThanOrEqual(d + 1e-8)
    expect(hasLineOfSight(game.maze, at, next)).toBe(true)
    const check = moveCircle(game.maze, next, {x:0,z:0}, .42)
    expect(check.x).toBeCloseTo(next.x, 7)
    expect(check.z).toBeCloseTo(next.z, 7)
    at = next
  }
})

it('reconstructs a pending jump, a delayed turn and its cooldown from the input stream alone', () => {
  for (const at of [1, 8, 20]) {
    const { trace, record } = route('archer', at)
    for (const tick of [3, 7, 10, 17, 21, 28, 38]) {
      const branch = record.branch(42, 'archer', tick)
      while (branch.advance()) {}
      expect(branch.game.actors[0]).toEqual(trace[tick])
    }
  }
})

it('relays the wall impulse to a remote player and caps prediction at the remaining stride', () => {
  const { game, trace, kicks } = route('assassin', 20)
  const snapshot = (tick: number): Snapshot => ({
    tick, actors: game.actors.map((a, i) => ({...a, ...(!i ? trace[tick] : {})})),
    arrows: [], orbs: [], crystals: [], events: tick === 22 ? [{tick:21, events:kicks}] : [],
  })
  const local = new DuelView(42, 0, snapshot(20))
  const guest = new DuelView(42, 1, snapshot(20))
  const relayed: GameEvent[] = []
  guest.receive(snapshot(22), () => relayed.push(...guest.events))
  expect(relayed).toHaveLength(1)
  expect(relayed[0]).toMatchObject({type: 'kick', actor: 1, hit: kicks[0].hit})
  for (let tick = 22; tick <= 30; tick += 2) {
    local.receive(snapshot(tick), () => {})
    const predicted = {...local.actors[0]}
    local.preview(predicted, commandFromKeys(keys(tick, 20)), 2 * STEP)
    expect(predicted.z).toBeCloseTo(trace[tick+2].z, 8)
    expect(predicted.x).toBeCloseTo(trace[tick+2].x, 8)
    expect(local.actors[0]).toEqual(trace[tick])
  }
})

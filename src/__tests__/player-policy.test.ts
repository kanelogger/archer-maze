import { afterEach, expect, it, vi } from 'vitest'
import { play } from '../../scripts/qa/player-input'
import { PlayerPolicy, policy } from '../../scripts/qa/player-policy'
import { CELL, SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { Controls } from '../scene/Controls'

afterEach(() => vi.unstubAllGlobals())

it('delays input and drops a lost contact without reading stats or pickups through stone', () => {
  const game = new GameSimulation(5, false, 'assassin')
  const pilot = new PlayerPolicy(5)
  const [player, target] = game.actors
  game.actors.length = 2
  game.crystals.length = game.orbs.length = 0
  game.maze.walls.fill(0)
  Object.assign(player, { x: 4.5 * CELL, z: 4.5 * CELL, yaw: 0 })
  Object.assign(target, { x: player.x, z: player.z + 3 })
  for (; game.tick < policy.delayTicks; game.tick++) expect(pilot.read(game)).toBeUndefined()
  expect(pilot.read(game)!.held).toBe(true)
  game.maze.walls[5 * SIZE + 4] = 1
  target.z = player.z + 2 * CELL
  game.orbs.push({ id: 1, x: target.x, z: target.z, kind: 'heal' })
  const forbidden = () => {
    throw Error('Read hidden state')
  }
  Object.defineProperty(target, 'hp', { get: forbidden })
  Object.defineProperty(game.orbs[0], 'kind', { get: forbidden })
  for (let i = 0; i < policy.delayTicks + policy.sampleTicks; i++) {
    game.tick++
    const input = pilot.read(game)!
    if (i === policy.delayTicks + policy.sampleTicks - 1) expect(input.held).toBe(false)
  }
  expect(pilot.breaks).toBe(1)
  expect(pilot.counts.lastSeen).toBeGreaterThan(0)
})

it.each(['archer', 'assassin'] as const)('reproduces %s commands via actual Controls events', role => {
  const game = new GameSimulation(1, false, role)
  const player = game.actors[0]
  const pilot = new PlayerPolicy(1)
  const canvas = new EventTarget()
  const debug = { game, stats: () => ({ seed: 1, ready: true, state: 'playing' }) }
  vi.stubGlobal('window', Object.assign(new EventTarget(), { __debug: debug }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { querySelector: () => canvas }))
  vi.stubGlobal('location', { hostname: '127.0.0.1' })
  let frame: () => void
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frame = callback })
  const controls = new Controls(canvas as HTMLCanvasElement, () => {})
  controls.start(player)
  const trial = play(15)
  try {
    while (trial.report().running && game.tick < 1000) {
      const next = pilot.read(game)
      const cmd = controls.read(next?.command.camera)
      if (next) {
        const { yaw, pitch, draw, held, pressed, release, move } = next.command
        expect(cmd).toMatchObject({ yaw, pitch, draw, held, pressed, release, move })
      }
      game.step(player.hp ? cmd : undefined)
      for (const e of game.events)
        if (!e.actor && (e.type === 'kill' || e.type === 'respawn')) controls.reset(player, { keepView: true })
      frame!()
    }
    const report = trial.report()
    expect(report.seconds).toBe(15)
    expect(report.attacks).toBeGreaterThan(0)
    expect(report.skipped).toBe(0)
    expect(controls.read()).toMatchObject({ held: false, move: { x: 0, z: 0 } })
  } finally {
    trial.stop()
    controls.dispose()
  }
})

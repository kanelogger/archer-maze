import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '@babylonjs/core/Culling/ray'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { BotController } from '../ai/BotController'
import { AIM_RANGE, CELL, LEVELS, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { aim, hasLineOfSight, sweep } from '../core/collision'
import { forward } from '../core/math'
import { statsFor } from '../core/progression'
import type { Command } from '../core/types'
import { Presentation } from '../scene/Presentation'
import { ShoulderCamera } from '../scene/ShoulderCamera'

// A stationary opponent isolates aim from lead prediction. Only the bot's
// input is disabled; the real actor capsule, walls, gravity and CCD remain.
beforeEach(() => {
  vi.spyOn(BotController.prototype, 'update').mockImplementation(() => new Map())
})
afterEach(() => vi.restoreAllMocks())

function lane(xp: number, facingWall: boolean) {
  const game = new GameSimulation(11)
  game.actors.length = 2
  game.orbs.length = game.crystals.length = 0
  const [player, target] = game.actors
  const maze = game.maze
  maze.walls.fill(1)
  maze.open.length = maze.plazas.length = 0
  for (let z = 2; z < 15; z++) {
    const tile = z * SIZE + 9
    maze.walls[tile] = 0
    maze.open.push(tile)
  }
  const x = 9.5 * CELL
  const size = statsFor(xp)
  Object.assign(player, size, {
    x,
    z: facingWall ? 2 * CELL + size.radius : 3.2 * CELL,
    yaw: facingWall ? Math.PI : 0,
    pitch: -0.1,
  })
  const fixed = { x, z: 5 * CELL }
  Object.assign(target, fixed)
  const engine = new NullEngine()
  const scene = new Scene(engine)
  const view = new ShoulderCamera(scene, maze)
  const motion = new Presentation(game.actors)
  view.update(player, 0)
  view.present(player)

  function tick(input: Omit<Command, 'camera'>) {
    motion.save()
    game.step({ ...input, camera: view.shotOrigin })
    view.update(player, STEP)
    // Render halfway between simulation ticks, just as on a 120 Hz display.
    view.present(motion.sample(0.5)[0])
  }

  function checkReticle(charge: number) {
    // Independently check Babylon's optical axis against the target; a
    // clear wall/range indicator alone does not mean the aim is on target.
    view.camera.getViewMatrix(true)
    const ray = view.camera.getForwardRay(AIM_RANGE)
    const far = ray.origin.add(ray.direction.scale(ray.length))
    const sight = sweep(maze, ray.origin, far, game.actors, player.id, 0)
    expect(sight?.actor?.id).toBe(target.id)
    const preview = aim(maze, player, game.actors, charge, view.camera.position)
    expect(preview.blocked || preview.outOfRange).toBe(false)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(preview.target[axis]).toBeCloseTo(sight!.point[axis], 3)
    }
    expect(hasLineOfSight(maze, player, target)).toBe(true)
  }

  function verifyHit() {
    expect(game.events.filter(e => e.type === 'shot' && e.actor === player.id)).toHaveLength(1)
    expect(game.arrows).toHaveLength(1)
    for (let i = 0; i < 30 && game.arrows.length; i++) game.step()
    expect(game.arrows).toHaveLength(0)
    expect(game.events).toContainEqual(expect.objectContaining({
      type: 'hurt', actor: target.id, source: player.id, value: 2, charged: true,
    }))
    expect(target).toMatchObject({ ...fixed, hp: target.maxHp - 2 })
  }

  return {
    game, player, target, view, tick, checkReticle, verifyHit,
    dispose() {
      scene.dispose()
      engine.dispose()
    },
  }
}

// The no-release pass identifies both switch ticks from camera state, not
// from shot outcomes. Replay the identical approach in a fresh match for
// every release before, on and after each switch.
function walk(xp: number, releaseAt = -1) {
  const replay = lane(xp, false)
  const { player, target, view, tick, checkReticle, verifyHit } = replay
  const switches: number[] = []
  try {
    for (let frame = 1; frame <= 185; frame++) {
      const eye = view.camera.position
      const x = target.x - eye.x, z = target.z - eye.z
      const yaw = Math.atan2(x, z)
      const pitch = Math.atan2(target.height * 0.6 - eye.y, Math.hypot(x, z))
      const heading = forward(yaw)
      const key = frame <= 56 ? 0 : frame <= 136 ? -1 : 1
      const move = { x: heading.x * key, z: heading.z * key }
      const near = view.weaponMix > 0
      const release = frame === releaseAt
      const charge = player.charge
      if (release) {
        expect(charge).toBe(MAX_CHARGE)
        checkReticle(charge)
      }
      tick({ yaw, pitch, move, draw: !release, release })
      if (near !== (view.weaponMix > 0)) switches.push(frame)
      if (frame === 136) expect(player.z).toBeCloseTo(2 * CELL + player.radius)
      if (release) {
        checkReticle(charge)
        verifyHit()
        return switches
      }
    }
    expect(releaseAt).toBe(-1)
    return switches
  } finally {
    replay.dispose()
  }
}

it.each([LEVELS[0], LEVELS[5]])('hits through both camera gates at %i XP', xp => {
  const gates = walk(xp)
  expect(gates).toHaveLength(2)
  expect(gates[0]).toBeLessThan(136)
  expect(gates[1]).toBeGreaterThan(136)
  for (const gate of gates) {
    for (const offset of [-1, 0, 1]) {
      const actual = walk(xp, gate + offset)
      expect(actual.includes(gate)).toBe(offset >= 0)
    }
  }
})

it.each([LEVELS[0], LEVELS[5]])('distinguishes a blocked shot from a 180° flick and release at %i XP', xp => {
  for (const flick of [false, true]) {
    const replay = lane(xp, true)
    const { game, player, target, view, tick, checkReticle, verifyHit } = replay
    try {
      const pitch = Math.atan2(target.height * 0.6 - 1.43 * player.scale, target.z - player.z)
      const move = { x: 0, z: 0 }
      for (let i = 0; i < 59; i++) tick({ yaw: Math.PI, pitch, move, draw: true, release: false })
      expect(view.weaponMix).toBe(0)
      expect(player.charge).toBe(MAX_CHARGE)
      expect(aim(game.maze, player, game.actors, player.charge, view.camera.position).blocked).toBe(true)
      tick({ yaw: flick ? 0 : Math.PI, pitch, move, draw: false, release: true })
      if (flick) {
        expect(view.weaponMix).toBeGreaterThan(0)
        checkReticle(MAX_CHARGE)
        verifyHit()
      } else {
        expect(game.events.some(e => e.type === 'impact')).toBe(true)
        expect(game.arrows).toHaveLength(0)
        expect(target.hp).toBe(target.maxHp)
      }
    } finally {
      replay.dispose()
    }
  }
})

import { expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { hasLineOfSight } from '../core/collision'
import type { GameEvent, Vec3 } from '../core/types'
import { BladePath, bladeStroke, contactDelay } from '../scene/BladeStroke'
import { ARC_STEPS } from '../scene/BladeWake'
import { DaggerDrop } from '../scene/DaggerDrop'
import { Effects } from '../scene/Effects'
import { LeafBed } from '../scene/GroundCover'
import type { Lighting } from '../scene/Lighting'
import { Rain } from '../scene/Rain'

it('interpolates the real steel edge through a missed frame and retires it before the next cut', () => {
  const path = new BladePath()
  const tip = new Vector3(), guard = new Vector3()
  expect(path.sample(0, tip, guard)).toBe(false)
  path.record(0, new Vector3(1, 1.5, 2), new Vector3(.8, 1.42, 1.8))
  path.record(1, new Vector3(-1, 1.1, 2), new Vector3(-.8, 1.02, 1.8))
  path.record(1, new Vector3(-5, 4, 3), new Vector3(-3, 2, 5))
  expect(path.sample(.5, tip, guard)).toBe(true)
  expect(tip.x).toBeCloseTo(0, 6)
  expect(tip.y).toBeCloseTo(1.3, 6)
  expect(guard.y).toBeCloseTo(1.22, 6)
  path.begin()
  expect(path.sample(.5, tip, guard)).toBe(false)
})

it('joins a moving blade to its far contact, preserving one mesh and the recorded material strike', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(42, false, 'assassin')
    const effects = new Effects(scene, game, new GlowLayer('glow', scene))
    const [a, b] = game.actors
    Object.assign(a, center(game.maze.plazas[0]), { yaw: 0, pitch: 0 })
    Object.assign(b, { x: a.x, z: a.z + 3.6 })
    const e: GameEvent = { type: 'slash', actor: 0, x: a.x, z: a.z, yaw: 0, side: 1 }
    const hit: GameEvent = { type: 'hurt', source: 0, actor: 1, x: b.x, z: b.z,
      hit: { x: b.x, y: 1.12, z: b.z - b.radius } }
    game.events.push(e, hit)
    const path = new BladePath()
    effects.bindBlade(0, path)
    effects.event(e)
    for (const side of [1, -1]) {
      const point = new Vector3(a.x + side * .64, 1.21 + side * .17, a.z + .97)
      path.record(side === 1 ? 0 : 1, point, point.subtract(new Vector3(0, 0, .395)))
    }
    game.tick += 5
    const point = { x: b.x + .14, y: 1.12, z: b.z - b.radius }
    effects.event({ ...hit, hit: point })
    b.x += .8
    effects.render(STEP)
    const wake = scene.getMeshByName('blade wake')!
    expect(wake.subMeshes[0].indexCount).toBe(wake.getTotalIndices())
    const data = wake.getVerticesData('position')!
    let closest = Infinity
    const tip = new Vector3(), base = new Vector3()
    path.sample(bladeStroke(5 * STEP).cut, tip, base)
    const second = 2 * (ARC_STEPS + 1)
    for (let i = 0; i <= ARC_STEPS; i++) {
      const far = Vector3.FromArray(data, i * 6)
      closest = Math.min(closest, Math.hypot(far.x - point.x, far.y - point.y, far.z - point.z))
      const inner = Vector3.FromArray(data, i * 6 + 3)
      const steel = Vector3.FromArray(data, second * 3 + i * 6)
      expect(Vector3.Distance(inner, steel)).toBeLessThan(.00001)
      expect(hasLineOfSight(game.maze, inner, far)).toBe(true)
    }
    const blade = Vector3.FromArray(data, second * 3 + ARC_STEPS * 6)
    expect(Vector3.Distance(blade, tip)).toBeLessThan(.00001)
    expect(closest).toBeLessThan(.04)
    game.tick += 12
    effects.render(STEP)
    expect(wake.isEnabled()).toBe(false)
  } finally {
    engine.dispose()
  }
})

it('lifts nearby leaves in sweep order without revealing a strike behind cover', () => {
  const game = new GameSimulation(42, false, 'assassin')
  const bed = new LeafBed(game.maze, 42)
  const a = Object.assign(game.actors[0], center(game.maze.plazas[0]))
  const e: GameEvent = { type: 'slash', actor: 0, x: a.x, z: a.z, yaw: 0, side: 1 }
  bed.leaves.length = 4
  const [early, late, away, beyond] = bed.leaves
  Object.assign(early, { x: a.x + 1.4, z: a.z + 1.6 })
  Object.assign(late, { x: a.x - 1.4, z: a.z + 1.6 })
  Object.assign(away, { x: a.x - 1.4, z: a.z - 1.6 })
  Object.assign(beyond, { x: a.x, z: a.z + 3.3 })
  bed.cut(e, 3.18, 0, a, a)
  const before = contactDelay(e, 0, 1, early) + .02
  bed.step([a], before)
  expect(early.y).toBe(early.base)
  bed.step([a], before + STEP)
  expect(early.y).toBeGreaterThan(early.base)
  expect(late.y).toBe(late.base)
  bed.step([a], .16)
  expect(late.y).toBeGreaterThan(late.base)
  expect(away.y).toBe(away.base)
  expect(beyond.y).toBe(beyond.base)
  const hidden = new LeafBed(game.maze, 42)
  Object.assign(hidden.leaves[0], { x: a.x, z: a.z + 1 })
  game.maze.walls[game.maze.plazas[0] - SIZE] = 1
  hidden.cut(e, 3.18, 0, { x: a.x, z: a.z - 2 * CELL }, a)
  hidden.step([a], .17)
  expect(hidden.leaves[0].y).toBe(hidden.leaves[0].base)
})

it('raises spray only on visible wet ground under a sweep, matching ripple times', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(42, false, 'assassin')
    const camera = new FreeCamera('test', new Vector3(56.25, 2, 23.3), scene)
    scene.activeCamera = camera
    const actor = Object.assign(game.actors[0], { x: 56.25, z: 24.2 })
    const e: GameEvent = { type: 'slash', actor: 0, x: actor.x, z: actor.z, yaw: 0, side: 1 }
    const water = vi.fn((point: Vec3, at: number, energy: number) => {})
    const shower = new Rain(scene, { waterStrike: water } as unknown as Lighting)
    const spray = vi.spyOn(shower, 'splash')
    shower.cut(e, 3.18, 171, game.maze, actor)
    expect(water.mock.calls.length).toBeGreaterThan(0)
    expect(spray.mock.calls.map(row => row.slice(0, 3))).toEqual(water.mock.calls)
    for (const [point, at] of water.mock.calls) {
      expect(hasLineOfSight(game.maze, actor, point)).toBe(true)
      expect(at).toBeGreaterThan(171.025)
      expect(at).toBeLessThan(171.14)
    }
    water.mockClear()
    camera.position.z = 17
    game.maze.walls[4 * SIZE + Math.floor(actor.x / CELL)] = 1
    shower.cut(e, 3.18, 171, game.maze, actor)
    expect(water).not.toHaveBeenCalled()
  } finally {
    engine.dispose()
  }
})

it.each([-1, 1])('keeps a falling dagger rigid and above the stone, including the rebound (hand %i)', side => {
  const game = new GameSimulation(42, false, 'assassin')
  const a = Object.assign(game.actors[0], { x: CELL + .42, z: CELL + .42 })
  const grip = new Vector3(a.x, 1.26, a.z)
  const axis = new Vector3(.55 * side, .52, .71).normalize()
  const blade = new DaggerDrop(grip, axis, Math.PI, side, .04, -.5, -.9)
  for (let i = 0; i <= 52; i++) {
    blade.sample(.04 + i * .01, a, game.maze)
    expect(blade.axis.length()).toBeCloseTo(1)
    for (const length of [-.11, .055, .45]) {
      const p = blade.grip.add(blade.axis.scale(length))
      expect(p.x).toBeGreaterThan(CELL)
      expect(p.z).toBeGreaterThan(CELL)
      expect(p.y).toBeGreaterThan(.019)
    }
  }
  expect(blade.contact).toBe(side > 0 ? .39 : .43)
  expect(blade.sample(blade.contact, a, game.maze).grip.y).toBeCloseTo(.026, 5)
  expect(blade.sample(blade.contact + .045, a, game.maze).grip.y).toBeGreaterThan(.031)
  expect(blade.sample(.59, a, game.maze).grip.y).toBeCloseTo(.026, 5)
})

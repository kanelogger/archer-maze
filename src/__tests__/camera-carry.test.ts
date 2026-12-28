import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { CELL, LEVELS, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { sweep } from '../core/collision'
import { GameSimulation } from '../core/GameSimulation'
import { forward } from '../core/math'
import { statsFor } from '../core/progression'
import type { Lighting } from '../scene/Lighting'
import { ShoulderCamera } from '../scene/ShoulderCamera'
import { ViewBow } from '../scene/ViewBow'

// The null engine does not run GLSL. Project the actual rest/draw vertices
// with the view-model shader's 16:9 lens. Measure from the top of the screen.
function extent(mesh: Mesh, limbOnly = false) {
  const { matrices, vectors3, floats } = mesh.material!.serialize()
  if (!limbOnly) {
    expect(floats.loaded).toBe(1)
    expect(floats.recoil).toBe(0)
    expect(floats.handPull).toBe(floats.pull)
  }
  const pose = Matrix.FromArray(matrices.pose)
  pose.setTranslation(Vector3.FromArray(vectors3.grip))
  const zoom = 1.34 + 0.09 * floats.raised
  const rest = mesh.getVerticesData('position')!
  const flex = mesh.getVerticesData('flex')!
  const fabric = mesh.getVerticesData('tailoring')!
  const point = new Vector3()
  let top = 1,
    glove = 1,
    arrow = 1
  for (let i = 0, j = 0; i < rest.length; i += 3, j += 4) {
    if (limbOnly && (flex[j + 3] >= 10 || fabric[i + 1])) continue
    point.set(
      rest[i] + floats.pull * flex[j],
      rest[i + 1] + floats.pull * flex[j + 1],
      rest[i + 2] + floats.pull * flex[j + 2],
    )
    Vector3.TransformCoordinatesToRef(point, pose, point)
    if (point.z < 0.1 || Math.abs(point.x) * zoom > (16 / 9) * point.z) continue
    const y = 0.5 - (0.5 * zoom * point.y) / point.z
    top = Math.min(top, y)
    if (fabric[i + 1]) glove = Math.min(glove, y)
    if (flex[j + 3] >= 10 && flex[j + 3] < 20) arrow = Math.min(arrow, y)
  }
  return { top, glove, arrow }
}

// Reproduce the recorded half-turn beside a straight wall, including the
// preceding charged walk and sidestep. A seven-tick flick spends only six
// ticks in the near view. Before carrying low it filled 78% of screen height.
function turn(xp: number, ticks: number, draw = false, stopAtWall = false) {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(3172742380)
    const actor = game.actors[0]
    Object.assign(actor, statsFor(xp))
    const { yaw, pitch } = actor
    const straight = forward(yaw)
    const left = { x: -straight.z, z: straight.x }
    const scene = new Scene(engine)
    const view = new ShoulderCamera(scene, game.maze)
    const bow = new ViewBow(scene, { moon: Vector3.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve') as Mesh
    view.update(actor, 0)
    const frames = []
    for (let i = -74; i <= ticks + 12; i++) {
      const t = Math.max(0, Math.min(i / ticks, stopAtWall ? 0.5 : 1))
      game.step({
        yaw: yaw + 1162 * 0.0027 * t,
        pitch: pitch + 66 * 0.0027 * t,
        move: i <= -15 ? straight : i <= 0 ? left : { x: 0, z: 0 },
        draw: i <= -15 || draw,
        release: i === -14 && !draw,
        camera: view.shotOrigin,
      })
      const ray = view.shotOrigin(actor)
      view.update(actor, STEP)
      view.present(actor)
      bow.render(actor, game.time, view.weaponMix)
      if (i <= 0) continue
      const lens = view.camera.position
      for (const axis of ['x', 'y', 'z'] as const) expect(lens[axis]).toBeCloseTo(ray[axis], 7)
      const pivot = { x: actor.x, y: 1.43 * actor.scale, z: actor.z }
      expect(sweep(game.maze, pivot, lens, [], -1, 0.359)).toBeNull()
      expect(mesh.isEnabled()).toBe(view.closeMix > 0.58)
      if (mesh.isEnabled()) frames.push({ ...extent(mesh), tick: i, carry: view.weaponMix })
    }
    expect(mesh.isEnabled()).toBe(stopAtWall)
    expect(frames.length).toBeGreaterThan(0)
    return frames
  } finally {
    engine.dispose()
  }
}

for (const xp of [LEVELS[0], LEVELS[5]]) {
  it(`withdraws the bow after firing during a turn back to shoulder view at ${xp} XP`, () => {
    const engine = new NullEngine()
    try {
      const game = new GameSimulation(1)
      const p = game.actors[0]
      game.actors.length = 1
      game.crystals.length = game.orbs.length = 0
      game.maze.walls.fill(1)
      for (let z = 2; z < 15; z++) game.maze.walls[z * SIZE + 9] = 0
      Object.assign(p, statsFor(xp), { yaw: 0, pitch: -0.1, x: 9.5 * CELL })
      p.z = 2 * CELL + p.radius
      const scene = new Scene(engine)
      const view = new ShoulderCamera(scene, game.maze)
      const bow = new ViewBow(scene, { moon: Vector3.Up(), lamps: [] } as unknown as Lighting)
      const mesh = scene.getMeshByName('first person recurve') as Mesh
      view.update(p, 0)
      const top: number[] = []
      let shots = 0
      for (let i = -46; i < 24; i++) {
        game.step({
          yaw: Math.max(0, i) * 0.14,
          pitch: -0.1,
          move: { x: 0, z: i < 0 ? 0 : 1 },
          draw: i < 0,
          release: i === 0,
          camera: view.shotOrigin,
        })
        shots += game.events.filter(e => !e.actor && e.type === 'shot').length
        const ray = view.shotOrigin(p)
        view.update(p, STEP)
        view.present(p)
        bow.render(p, game.time, view.weaponMix)
        for (const key of ['x', 'y', 'z'] as const) expect(view.camera.position[key]).toBeCloseTo(ray[key], 6)
        expect(mesh.isEnabled()).toBe(view.closeMix > 0.58)
        if (!mesh.isEnabled()) break
        if (i < 0) expect(mesh.material!.serialize().floats.pull).toBeCloseTo(p.charge / MAX_CHARGE)
        if (i === 0) expect(mesh.material!.serialize().floats.loaded).toBe(0)
        if (i > 0) top.push(extent(mesh, true).top)
      }
      expect(shots).toBe(1)
      expect(mesh.isEnabled()).toBe(false)
      expect(top.at(-1)).toBeGreaterThan(0.36)
      for (let i = top.length - 3; i < top.length; i++) {
        expect(top[i]).toBeGreaterThan(top[i - 1])
        expect(top[i] - top[i - 1]).toBeLessThan(0.2)
      }
    } finally {
      engine.dispose()
    }
  })

  it.each([7, 15])(`carries the resting bow low through a %i-tick flick at ${xp} XP`, (ticks) => {
    const idle = turn(xp, ticks)
    if (ticks === 7) expect(idle).toHaveLength(6)
    for (const frame of idle) {
      expect(frame.top).toBeGreaterThan(0.7)
      expect(frame.arrow).toBeLessThan(0.95)
      expect(frame.glove).toBe(1)
    }
    for (const frame of turn(xp, ticks, true)) {
      expect(frame.glove).toBeLessThan(0.8)
      expect(frame.arrow).toBeLessThan(0.7)
    }
  })

  it(`raises the bow after stopping and preserves a deliberate slow turn at ${xp} XP`, () => {
    const held = turn(xp, 7, false, true)
    expect(held[0].top).toBeGreaterThan(0.7)
    const ready = held.find((f) => f.carry === 1)!
    expect(ready.tick - 4).toBeLessThanOrEqual(9)
    expect(ready.top).toBeLessThan(0.3)
    for (let i = 1; i < held.length; i++) {
      expect(held[i].carry).toBeGreaterThanOrEqual(held[i - 1].carry)
      expect(Math.abs(held[i].top - held[i - 1].top)).toBeLessThan(0.12)
    }
    const slow = turn(xp, 60)
    expect(slow[0].carry).toBe(1)
    expect(slow[0].top).toBeLessThan(0.3)
  })
}

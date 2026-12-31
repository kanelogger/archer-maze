import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { CELL, LEVELS, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { sweep } from '../core/collision'
import { updateBow } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { forward } from '../core/math'
import { statsFor } from '../core/progression'
import type { Lighting } from '../scene/Lighting'
import { ShoulderCamera } from '../scene/ShoulderCamera'
import { ViewBow } from '../scene/ViewBow'
import { cameraPose } from '../core/cameraPose'

it.each(['archer', 'assassin'] as const)('raises the %s hands if the player stops midway out of a corner', role => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(42, false, role)
    const p = game.actors[0]
    game.maze.walls.fill(1)
    for (let z = 2; z < 15; z++) game.maze.walls[z * SIZE + 9] = 0
    const scene = new Scene(engine)
    for (const xp of [10, 110]) {
      Object.assign(p, statsFor(xp, role), {
        x: 9.5 * CELL, yaw: 0, pitch: -.1, charging: role === 'archer', charge: role === 'archer' ? MAX_CHARGE : 0,
      })
      // Find the stop at a 1.45 m boom (scaled with the character) in
      // the overlap between the first- and third-person thresholds.
      const start = 2 * CELL + p.radius
      let lo = start, hi = start + 3 * p.scale
      for (let i = 0; i < 30; i++) {
        p.z = (hi + lo) / 2
        if (cameraPose(game.maze, p, Infinity, 0).distance / p.scale > 1.45) hi = p.z
        else lo = p.z
      }
      const view = new ShoulderCamera(scene, game.maze)
      p.z = start
      view.update(p, 0)
      for (let tick = 0; tick < 50; tick++) {
        const last = p.z
        p.z = Math.min(lo, p.z + STEP * p.speed)
        p.vz = (p.z - last) / STEP
        const shot = view.shotOrigin(p)
        view.update(p, STEP)
        view.present(p)
        expect(view.weaponMix).toBeGreaterThan(0)
        for (const axis of ['x','y','z'] as const) expect(view.camera.position[axis]).toBeCloseTo(shot[axis], 6)
      }
      expect(view.distance / p.scale).toBeCloseTo(1.45, 4)
      expect(view.weaponMix).toBeCloseTo(1, 6)
    }
  } finally {
    engine.dispose()
  }
})

it('lowers a knife entering a wall at a brisk pan, then brings it up once the lens settles', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(42, false, 'assassin')
    const p = game.actors[0]
    game.maze.walls.fill(1)
    for (let z = 2; z < 15; z++) game.maze.walls[z * SIZE + 9] = 0
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    Object.assign(p, { x: 9.5 * CELL, z: 2 * CELL + p.radius, yaw: -Math.PI / 2, pitch: -.1 })
    view.update(p, 0)
    for (let i = 0; i < 26 && !view.weaponMix; i++) {
      p.yaw += 4.8 * STEP
      view.update(p, STEP)
    }
    expect(view.weaponMix).toBeGreaterThan(0)
    expect(view.weaponMix).toBeLessThan(.55)
    for (let i = 0; i < 15; i++) view.update(p, STEP)
    expect(view.weaponMix).toBeCloseTo(1, 6)
  } finally {
    engine.dispose()
  }
})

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

it('keeps the bow low during a short boom extension on respawn by a different wall', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(1)
    const scene = new Scene(engine)
    const view = new ShoulderCamera(scene, game.maze)
    const bow = new ViewBow(scene, { moon: Vector3.Up() } as Lighting)
    const mesh = scene.getMeshByName('first person recurve') as Mesh
    // Actual last spectator and first live poses of the seed 1 run. The
    // server's replay arm is still short when the spawn jumps across town.
    const p = Object.assign(game.actors[0], {
      x: 49.962, z: 51.043339, yaw: -4.342204, pitch: -.1635, hp: 0, respawn: STEP,
    })
    view.update(p, 0)
    expect(view.distance).toBeLessThan(.16)
    Object.assign(p, { x: 6.75, z: 78.75, yaw: Math.PI / 2, pitch: -.15, hp: 5, respawn: 0 })
    for (let i = 0; i < 12; i++) {
      const expected = view.shotOrigin(p)
      view.update(p, STEP)
      view.present(p)
      bow.render(p, i * STEP, view.weaponMix)
      expect(view.distance).toBeCloseTo(expected.distance, 7)
      if (!i) expect(view.weaponMix).toBeGreaterThan(0)
      if (mesh.isEnabled()) {
        const { top, glove } = extent(mesh)
        expect(top).toBeGreaterThan(.7)
        expect(glove).toBe(1)
      }
    }
    expect(view.weaponMix).toBe(0)
  } finally {
    engine.dispose()
  }
})

it('keeps both sleeve openings out of the frame through draw, release and a dash', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(3)
    const p = game.actors[0]
    const bow = new ViewBow(scene, { moon: Vector3.Up() } as Lighting)
    const mesh = scene.getMeshByName('first person recurve') as Mesh
    const positions = mesh.getVerticesData('position')!
    const flex = mesh.getVerticesData('flex')!
    const uv = mesh.getVerticesData('uv')!
    const hems = [0, 20].map(tag => {
      const vertices = Array.from({ length: mesh.getTotalVertices() }, (_, i) => i).filter(i => flex[i * 4 + 3] === tag)
      const end = Math.max(...vertices.map(i => uv[2 * i + 1]))
      const ring = vertices.filter(i => uv[2 * i + 1] === end)
      expect(ring.length).toBeGreaterThan(16)
      return ring
    })
    for (let i = 0; i <= 98; i++) {
      p.charging = i >= 10 && i < 65
      p.charge = p.charging ? Math.min(MAX_CHARGE, (i - 9) * STEP) : 0
      p.cooldown = i < 65 ? 0 : Math.max(0, .25 - (i - 65) * STEP)
      p.vx = i >= 20 && i <= 35 ? 26 : 0
      bow.render(p, i * STEP, 1, {
        stride: i * .31, moving: 1, lateral: Math.sin(.17 * i), depth: Math.cos(.29 * i), evade: Number(p.vx > 0),
      })
      const { matrices, vectors3, floats } = mesh.material!.serialize()
      const matrix = Matrix.FromArray(matrices.pose)
      const wrist = Matrix.FromArray(matrices.wrist)
      matrix.setTranslation(Vector3.FromArray(vectors3.grip))
      const zoom = 1.34 + .09 * floats.raised
      for (const [side, ring] of hems.entries()) {
        for (const k of ring) {
          const point = Vector3.FromArray(positions, k * 3)
          if (side) {
            point.z += flex[k * 4 + 2] * floats.handPull
            Vector3.TransformCoordinatesToRef(point, wrist, point)
          }
          Vector3.TransformCoordinatesToRef(point, matrix, point)
          if (point.z > .1 && point.y * zoom > -point.z && Math.abs(point.x) * zoom < 32 / 9 * point.z) {
            throw Error('Open sleeve ' + side + ' at step ' + i)
          }
        }
      }
    }
  } finally {
    engine.dispose()
  }
})

it('lets down a cancelled draw with the arrow still nocked and accepts an immediate new shot', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const p = new GameSimulation(3).actors[0]
    const bow = new ViewBow(scene, { moon: Vector3.Up() } as Lighting)
    const mesh = scene.getMeshByName('first person recurve') as Mesh
    const command = { move: { x: 0, z: 0 }, yaw: p.yaw, pitch: p.pitch, draw: true, release: false }
    const sample = (tick: number) => {
      bow.render(p, tick * STEP, 1)
      return mesh.material!.serialize().floats
    }
    for (let i = 0; i < 48; i++) {
      updateBow(p, command)
      sample(i)
    }
    expect(p.charge).toBe(MAX_CHARGE)
    expect(updateBow(p, { ...command, cancel: true })).toBeNull()
    expect(p.charge).toBe(0)
    expect(p.cooldown).toBe(0)
    let last = 1
    for (let i = 48; i < 63; i++) {
      const pose = sample(i)
      expect(pose.energy).toBe(0)
      expect(pose.loaded).toBe(1)
      expect(pose.recoil).toBe(0)
      expect(pose.gripPressure).toBeCloseTo(pose.pull, 6)
      expect(pose.handPull).toBeCloseTo(pose.pull, 6)
      expect(sample(i).pull).toBe(pose.pull)
      expect(last - pose.pull).toBeLessThan(.19)
      expect(pose.pull).toBeLessThanOrEqual(last)
      last = pose.pull
    }
    expect(last).toBe(0)
    Object.assign(p, { charging: true, charge: MAX_CHARGE })
    sample(64)
    updateBow(p, { ...command, cancel: true })
    expect(sample(65).pull).toBeGreaterThan(.8)
    expect(updateBow(p, { ...command, release: true })).toBe(0)
    const shot = sample(66)
    expect(shot.loaded).toBe(0)
    expect(shot.pull).toBe(0)
  } finally {
    engine.dispose()
  }
})

it('does not fire a phantom arrow on stagger, including a stagger following a genuine release', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const p = new GameSimulation(3).actors[0]
    const bow = new ViewBow(scene, { moon: Vector3.Up() } as Lighting)
    const mesh = scene.getMeshByName('first person recurve') as Mesh
    const carry = { stride: 0, moving: 0, depth: 0, lateral: 0, shotTime: -1 }
    const pose = (time: number) => {
      bow.render(p, time, 1, carry)
      return mesh.material!.serialize().floats
    }
    Object.assign(p, { charge: MAX_CHARGE, charging: true })
    pose(1)
    Object.assign(p, { charge: 0, charging: false, cooldown: .19, stagger: .18 })
    expect(pose(1 + STEP)).toMatchObject({ loaded: 1, recoil: 0, energy: 0 })
    expect(pose(1 + 2 * STEP).pull).toBeGreaterThan(.8)
    Object.assign(p, { charge: MAX_CHARGE, charging: true, cooldown: 0, stagger: 0 })
    pose(2)
    carry.shotTime = 2 + STEP
    Object.assign(p, { charge: 0, charging: false, cooldown: .25 })
    expect(pose(carry.shotTime).loaded).toBe(0)
    // The hit extends the gameplay lock. It must not restart the string.
    Object.assign(p, { cooldown: .19, stagger: .18 })
    expect(pose(carry.shotTime + .21).loaded).toBeGreaterThan(.7)
    expect(pose(carry.shotTime + .26)).toMatchObject({ loaded: 1, recoil: 0, energy: 0 })
  } finally {
    engine.dispose()
  }
})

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

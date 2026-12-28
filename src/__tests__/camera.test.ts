import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { cameraPose, ShoulderCamera } from '../scene/ShoulderCamera'
import { GameSimulation } from '../core/GameSimulation'
import { createActor } from '../core/combat'
import { CELL, GRAVITY, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { aim, hasLineOfSight, muzzle, sweep } from '../core/collision'
import { center, createMaze } from '../core/maze'
import { forward, rng } from '../core/math'
import { statsFor } from '../core/progression'

it('frames the archer at 65 percent of the neutral view across sizes and downward aim', () => {
  const g = new GameSimulation(3172742380)
  const a = g.actors[0]
  const spawn = cameraPose(g.maze, a, Infinity, STEP)
  expect(spawn.y).toBeGreaterThan(2.3)
  expect(spawn.pitch).toBeLessThan(-0.12)
  // Isolate the orbit geometry. The other tests exercise collision retraction.
  Object.assign(a, center(g.maze.plazas[0]), { yaw: 0 })
  for (const xp of [10, 20, 35, 55, 80, 110]) {
    for (const pitch of [(-40 * Math.PI) / 180, -0.35, -0.15, -0.06, 0]) {
      Object.assign(a, statsFor(xp), { pitch })
      const view = cameraPose(g.maze, a, Infinity, STEP)
      const midHeight = a.height / 2
      const angle = Math.atan2(view.y - midHeight, a.z - view.z) + view.pitch
      const projected = 0.5 + Math.tan(angle) / (2 * Math.tan((34 * Math.PI) / 180))
      expect(projected).toBeCloseTo(0.65, 5)
      expect(view.y).toBeLessThanOrEqual(3.3)
    }
  }
})

it('frames the assassin higher at 78 percent of the neutral view while staying below the ceiling', () => {
  const assassinGame = new GameSimulation(3172742380, false, 'assassin')
  const archerGame = new GameSimulation(3172742380, false, 'archer')
  const spawn = cameraPose(assassinGame.maze, assassinGame.actors[0], Infinity, STEP)
  const archerSpawn = cameraPose(archerGame.maze, archerGame.actors[0], Infinity, STEP)
  expect(spawn.y).toBeGreaterThanOrEqual(2.85)
  expect(spawn.y).toBeLessThanOrEqual(3.05)
  expect(spawn.y).toBeGreaterThan(archerSpawn.y)

  const a = assassinGame.actors[0]
  Object.assign(a, center(assassinGame.maze.plazas[0]), { yaw: 0 })
  for (const xp of [10, 20, 35, 55, 80, 110]) {
    for (const pitch of [(-40 * Math.PI) / 180, -0.35, -0.15, -0.06, 0]) {
      Object.assign(a, statsFor(xp, 'assassin'), { pitch })
      const view = cameraPose(assassinGame.maze, a, Infinity, STEP)
      const midHeight = a.height / 2
      const angle = Math.atan2(view.y - midHeight, a.z - view.z) + view.pitch
      const projected = 0.5 + Math.tan(angle) / (2 * Math.tan((34 * Math.PI) / 180))
      expect(projected).toBeCloseTo(0.78, 5)
      expect(view.y).toBeLessThanOrEqual(3.3)
      expect(view.x - a.x).toBeCloseTo(0.86, 5)
      expect(hasLineOfSight(assassinGame.maze, a, view)).toBe(true)
    }
  }
})

it('keeps both living and spectator views inside the same corridor at every scale', () => {
  const maze = createMaze(rng(5))
  for (const role of ['archer', 'assassin'] as const) {
    const a = createActor(0, 'A', center(maze.open[0]), 0, role)
    let arm = Infinity
    for (const i of maze.open) {
      Object.assign(a, center(i), statsFor(i % 2 ? 10 : 110, role))
      for (const pitch of [-1, -0.06, 1]) {
        Object.assign(a, { pitch, hp: i % 3 ? 5 : 0, yaw: i * 0.32, respawn: 1 })
        const p = cameraPose(maze, a, arm, STEP)
        expect(p.y).toBeLessThanOrEqual(3.3000001)
        expect((p.pitch * 180) / Math.PI).toBeGreaterThanOrEqual(-40)
        expect((p.pitch * 180) / Math.PI).toBeLessThanOrEqual(25)
        expect(hasLineOfSight(maze, a, p)).toBe(true)
        arm = p.distance
      }
    }
  }
})

it('zeros a downward shot on the ground before the far wall', () => {
  const maze = createMaze(rng(1))
  const a = createActor(0, 'A', center(maze.plazas[0]), 0)
  a.pitch = -Math.PI / 12
  const camera = cameraPose(maze, a, Infinity, STEP)
  const shot = aim(maze, a, [a], MAX_CHARGE, camera)
  const origin = muzzle(a)
  const t = (shot.target.z - origin.z) / shot.velocity.z
  expect(shot.target.y).toBeCloseTo(0)
  expect(shot.target.x).toBeCloseTo(camera.x)
  expect(origin.y + shot.velocity.y * t - (GRAVITY * t * t) / 2).toBeCloseTo(0)
})

it('uses the current camera on a flick shot released during a turn', () => {
  const game = new GameSimulation(1)
  const [a, target] = game.actors
  game.actors.splice(2)
  game.orbs.length = 0
  Object.assign(a, center(game.maze.plazas[0]), {
    yaw: Math.PI / 18,
    pitch: -0.07,
    charging: true,
    charge: MAX_CHARGE,
  })
  Object.assign(target, { x: a.x + 0.86, z: a.z + 4 })
  const arm = cameraPose(game.maze, a, Infinity, STEP).distance
  game.step({
    move: { x: 0, z: 0 },
    yaw: 0,
    pitch: -0.07,
    draw: false,
    release: true,
    camera: (shooter) => cameraPose(game.maze, shooter, arm, STEP),
  })
  for (let i = 0; i < 5; i++) game.step()
  expect(target.hp).toBe(3)
})

it('reports a wall clipping the arrow radius even when the centerline is clear', () => {
  const maze = createMaze(rng(2))
  const a = createActor(0, 'A', { x: 31.525, z: 24.8 }, 0)
  const target = createActor(1, 'B', { x: 32.385, z: 40.8 }, 0)
  a.pitch = -0.04
  const shot = aim(maze, a, [a, target], MAX_CHARGE, cameraPose(maze, a, Infinity, STEP))
  expect(sweep(maze, muzzle(a), shot.target, [], -1, 0)).toBeNull()
  expect(shot.blocked).toBe(true)
})

it('preserves the rear view when the shoulder, but not the back, touches a wall', () => {
  const maze = createMaze(rng(4))
  const a = createActor(0, 'A', center(maze.plazas[0]), 0)
  a.x = 8.55
  a.z = 16
  maze.walls.fill(0)
  for (let i = 0; i < 19; i++) maze.walls[19 * i + 2] = 1
  const view = cameraPose(maze, a, Infinity, STEP)
  expect(view.distance).toBeGreaterThan(3)
  expect(view.x).toBeLessThan(8.65)
  expect(view.y).toBeGreaterThan(a.height)
  expect(hasLineOfSight(maze, a, view)).toBe(true)
})

// Reproduce the turn from the round 23 capture, then repeat with the player
// closer to the wall and with smaller mouse deltas. Measured before the fix,
// peak retraction per tick was 1.445 m, 3.630 m and 2.041 m respectively.
it.each([
  { strafe: 11, samples: 15, limit: 1.05 },
  { strafe: 15, samples: 15, limit: 1.05 },
  { strafe: 15, samples: 60, limit: 0.32 },
])('slides through a half-turn after $strafe strafe ticks in $samples samples', ({ strafe, samples, limit }) => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(3172742380)
    const player = game.actors[0]
    const { yaw, pitch } = player
    const move = forward(yaw)
    const left = { x: -move.z, z: move.x }
    const view = new ShoulderCamera(scene, game.maze)
    view.update(player, 0)
    for (let i = 0; i < 60 + strafe; i++) {
      game.step({
        move: i < 60 ? move : left,
        yaw,
        pitch,
        draw: i < 60,
        release: i === 60,
        camera: view.shotOrigin,
      })
      view.update(player, STEP)
    }
    view.present(player)
    expect(view.distance).toBeGreaterThan(4)
    const eye = view.camera.position
    const previous = eye.clone()
    let peakRetraction = 0
    let peakMovement = 0
    const near = [view.weaponMix > 0]
    for (let i = 1; i <= samples + 8; i++) {
      const t = Math.min(1, i / samples)
      player.yaw = yaw + 1162 * 0.0027 * t
      player.pitch = pitch + 66 * 0.0027 * t
      const origin = view.shotOrigin(player)
      const arm = view.distance
      view.update(player, STEP)
      view.present(player)
      peakRetraction = Math.max(peakRetraction, arm - view.distance)
      peakMovement = Math.max(peakMovement, eye.subtract(previous).length())
      previous.copyFrom(eye)
      if ((view.weaponMix > 0) !== near.at(-1)) near.push(view.weaponMix > 0)
      expect(Math.hypot(eye.x - origin.x, eye.y - origin.y, eye.z - origin.z)).toBeLessThan(1e-6)
      const pivot = { x: player.x, y: 1.43 * player.scale, z: player.z }
      expect(sweep(game.maze, pivot, eye, [], -1, 0.359)).toBeNull()
    }
    expect(near).toEqual([false, true, false])
    expect(peakRetraction).toBeLessThan(limit)
    expect(peakMovement).toBeLessThan(limit)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('does not snap to the pivot while moving tangentially past a rounded corner', () => {
  const maze = createMaze(rng(5))
  maze.walls.fill(0)
  maze.walls[4 * SIZE + 4] = 1
  const corner = 4 * CELL
  const actor = createActor(0, 'A', { x: corner, z: corner }, Math.PI / 4)
  let arm = Infinity
  for (let i = -8; i <= 8; i++) {
    const angle = Math.PI / 4 + i * 0.05
    actor.x = corner - actor.radius * Math.cos(angle)
    actor.z = corner - actor.radius * Math.sin(angle)
    const pose = cameraPose(maze, actor, arm, STEP)
    expect(hasLineOfSight(maze, actor, pose)).toBe(true)
    expect(pose.distance).toBeGreaterThan(3.8)
    arm = pose.distance
  }
})

it('uses smooth speed-based FOV for assassin (68 -> 72 -> 75 deg) and preserves archer draw zoom', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(3172742380, false, 'assassin')
    const player = game.actors[0]
    Object.assign(player, center(game.maze.plazas[0]), { yaw: 0 })
    const view = new ShoulderCamera(scene, game.maze)
    const deg = () => (view.camera.fov * 180) / Math.PI

    // Lv1 baseline is 68° and charging does not narrow FOV for assassin.
    view.update(player, 0)
    expect(deg()).toBeCloseTo(68, 4)
    player.charge = MAX_CHARGE
    for (let i = 0; i < 60; i++) view.update(player, STEP)
    expect(deg()).toBeCloseTo(68, 3)

    // Lv6 expands smoothly to 72°.
    Object.assign(player, statsFor(110, 'assassin'))
    view.update(player, STEP)
    const midLv6 = deg()
    expect(midLv6).toBeGreaterThan(68)
    expect(midLv6).toBeLessThan(72)
    for (let i = 0; i < 120; i++) view.update(player, STEP)
    expect(deg()).toBeCloseTo(72, 2)

    // Speed buff (轻灵祝福) smoothly expands to 75°.
    player.speedTime = 10
    view.update(player, STEP)
    expect(deg()).toBeGreaterThan(72)
    expect(deg()).toBeLessThan(75)
    for (let i = 0; i < 120; i++) view.update(player, STEP)
    expect(deg()).toBeCloseTo(75, 2)

    // Archer still zooms in from 68° toward 62° while charging.
    player.role = 'archer'
    player.speedTime = 0
    player.charge = MAX_CHARGE
    view.update(player, 0)
    for (let i = 0; i < 120; i++) view.update(player, STEP)
    expect(deg()).toBeCloseTo(62, 2)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

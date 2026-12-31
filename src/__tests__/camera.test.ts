import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import '@babylonjs/core/Culling/ray'
import { Scene } from '@babylonjs/core/scene'
import { cameraPose, ShoulderCamera } from '../scene/ShoulderCamera'
import { GameSimulation } from '../core/GameSimulation'
import { createActor } from '../core/combat'
import { CELL, GRAVITY, JUMP_HEIGHT, MAX_CHARGE, RESPAWN, SIZE, STEP } from '../config/balance'
import { stepCooldown, stepTicks, strideAt } from '../core/Footing'
import { aim, hasLineOfSight, muzzle, sweep } from '../core/collision'
import { center, createMaze } from '../core/maze'
import { forward, rng } from '../core/math'
import { statsFor } from '../core/progression'

it.each([4 / 3, 16 / 9, 21 / 9, 32 / 9])('keeps the near-plane corners inside the camera clearance at aspect %f', aspect => {
  const engine = new NullEngine({
    renderWidth: Math.round(1080 * aspect), renderHeight: 1080, textureSize: 128,
    deterministicLockstep: false, lockstepMaxSteps: 4,
  })
  try {
    const game = new GameSimulation(42, false, 'assassin')
    const p = game.actors[0]
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    const camera = view.camera
    Object.assign(p, { speedTime: 10, vx: 24, stepCooldown })
    for (let i = 0; i < 25; i++) {
      const shot = view.shotOrigin(p)
      view.update(p, STEP)
      view.present(p)
      const radius = camera.minZ * Math.sqrt(1 + (1 + aspect ** 2) * Math.tan(camera.fov / 2) ** 2)
      // The lens centre clears stone by .36 m; fittings reach .23 m.
      expect(radius).toBeLessThan(.13)
      if (aspect <= 16 / 9) expect(camera.minZ).toBe(.06)
      expect(camera.minZ).toBeGreaterThan(.035)
      for (const axis of ['x','y','z'] as const) expect(camera.position[axis]).toBeCloseTo(shot[axis], 6)
    }
  } finally {
    engine.dispose()
  }
})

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

it('lifts the camera with a jumping actor instead of pinning it to ground height', () => {
  const g = new GameSimulation(3172742380)
  const a = g.actors[0]
  Object.assign(a, center(g.maze.plazas[0]), { yaw: 0, y: JUMP_HEIGHT })
  const view = cameraPose(g.maze, a, Infinity, STEP)
  expect(view.y).toBeGreaterThan(JUMP_HEIGHT + 2.0)
  expect(view.y).toBeLessThanOrEqual(JUMP_HEIGHT + 3.3000001)
  const midHeight = a.y + a.height / 2
  const angle = Math.atan2(view.y - midHeight, a.z - view.z) + view.pitch
  const projected = 0.5 + Math.tan(angle) / (2 * Math.tan((34 * Math.PI) / 180))
  expect(projected).toBeCloseTo(0.65, 5)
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

// Consecutive poses from full policy matches, held fixed so a change to
// bot decisions cannot silently remove the cases. These originally shifted
// the lens by 3.495 m and 2.871 m inside a single simulation step.
it.each([
  {
    role: 'archer' as const, seed: 6, tick: 14182, limit: 0.2,
    from: { x: 8.397530, z: 71.815800, yaw: -6.527107 },
    to: { x: 8.373430, z: 71.914913, yaw: -6.521707 },
  },
  {
    role: 'assassin' as const, seed: 11, tick: 3815, limit: 0.65,
    from: { x: 49.862136, z: 26.787261, yaw: 20.122496 },
    to: { x: 49.984621, z: 26.971213, yaw: 20.222396 },
  },
])('anticipates the exposed corner for $role at seed $seed, tick $tick', ({ role, seed, limit, from, to }) => {
  const game = new GameSimulation(seed, false, role)
  const a = Object.assign(game.actors[0], statsFor(110, role), { pitch: -0.0987 }, from)
  const first = cameraPose(game.maze, a, Infinity, STEP)
  Object.assign(a, to)
  const next = cameraPose(game.maze, a, first.distance, STEP)
  expect(Math.hypot(first.x - next.x, first.y - next.y, first.z - next.z)).toBeLessThan(limit)
  expect(next.distance).toBeGreaterThan(1.5 * a.scale)
  expect(next.yaw).toBe(to.yaw)
  expect(next.pitch).toBe(a.pitch)
  expect(sweep(game.maze, { x: a.x, y: 1.43 * a.scale, z: a.z }, next, [], -1, 0.29)).toBeNull()
})

it('keeps the shoulder out when passing the clear side of an exposed corner', () => {
  // The running capture at seed 1, tick 595, crossed this buttress during
  // a draw. A purely radial anticipation rule retracted to 1.42 m.
  const game = new GameSimulation(1)
  const a = Object.assign(game.actors[0], { x: 41.59, z: 67.547, yaw: -6.211, pitch: -0.0987 })
  const view = cameraPose(game.maze, a, Infinity, STEP)
  expect(view.distance).toBeGreaterThan(2.7)
  expect(sweep(game.maze, { x: a.x, y: 1.43, z: a.z }, view, [], -1, 0.359)).toBeNull()
})

it('banks into a sidestep without displacing the optical axis and settles at full draw', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(3)
    const a = Object.assign(game.actors[0], center(game.maze.plazas[0]), { yaw: 0.37, pitch: -0.16 })
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    view.update(a, 0)
    let roll = 0
    for (let i = 0; i < 110; i++) {
      a.vx = a.speed * Math.cos(a.yaw)
      a.vz = -a.speed * Math.sin(a.yaw)
      a.charge = i > 30 ? MAX_CHARGE : 0
      const origin = view.shotOrigin(a)
      view.update(a, STEP)
      view.present(a)
      const camera = view.camera
      roll = Math.max(roll, Math.abs(camera.rotation.z))
      camera.getViewMatrix(true)
      const ray = camera.getForwardRay()
      expect(ray.direction.x).toBeCloseTo(Math.sin(a.yaw) * Math.cos(a.pitch), 5)
      expect(ray.direction.z).toBeCloseTo(Math.cos(a.yaw) * Math.cos(a.pitch), 5)
      expect(ray.direction.y).toBeCloseTo(Math.sin(a.pitch), 5)
      for (const key of ['x', 'y', 'z'] as const) expect(ray.origin[key]).toBeCloseTo(origin[key], 4)
    }
    expect(roll).toBeGreaterThan(0.001)
    expect(roll).toBeLessThanOrEqual(0.005)
    expect(view.camera.rotation.z).toBeCloseTo(0, 6)
  } finally {
    engine.dispose()
  }
})

it('levels the actual view after a bank, death and quarter-turn respawn', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(42)
    const actor = game.actors[0]
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    const draw = (dt: number) => {
      view.update(actor, dt)
      view.present(actor)
      const m = view.camera.getViewMatrix(true).m
      // How far world vertical strays from screen vertical, in radians.
      return Math.atan2(m[4], m[5])
    }
    draw(0)
    actor.vx = actor.speed
    for (let i = 0; i < 15; i++) draw(STEP)
    expect(draw(STEP)).toBeGreaterThan(.001)
    Object.assign(actor, { vx: 0, hp: 0, respawn: 2 })
    draw(STEP)
    actor.respawn = .03
    draw(STEP)
    Object.assign(actor, { x: 47.25, z: 78.75, yaw: 1.5 * Math.PI, hp: 5, respawn: 0 })
    expect(draw(STEP)).toBeCloseTo(0, 6)
    for (const yaw of [0, Math.PI, Math.PI / 2, -Math.PI / 2]) {
      Object.assign(actor, { yaw, pitch: -.35, charge: MAX_CHARGE })
      expect(draw(STEP)).toBeCloseTo(0, 6)
    }
  } finally {
    engine.dispose()
  }
})

it('keeps one continuous shoulder view while strafing past the edge of a pier', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(1)
    // A narrow passage along the north face of the plaza at (40.05, 62.32).
    // The boom folds to a metre for a fraction of a second and extends again.
    const actor = Object.assign(game.actors[0], statsFor(20), { x: 40.05, yaw: -10.93, pitch: -.0987 })
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    let closest = Infinity
    for (let tick = -16; tick <= 16; tick++) {
      actor.z = 63 - actor.radius - Math.abs(tick) * .08
      actor.vz = tick > 0 ? -4.8 : 4.8
      const eye = view.shotOrigin(actor)
      view.update(actor, tick === -16 ? 0 : STEP)
      view.present(actor)
      expect(view.camera.position.x).toBeCloseTo(eye.x, 6)
      expect(view.camera.position.z).toBeCloseTo(eye.z, 6)
      closest = Math.min(closest, view.distance / actor.scale)
      expect(view.weaponMix).toBe(0)
    }
    expect(closest).toBeLessThan(1.1)
    expect(closest).toBeGreaterThan(.9)
    // Stopping beside that same face should still expose the weapon.
    actor.vz = 0
    actor.z = 63 - actor.radius
    for (let i = 0; i < 25; i++) view.update(actor, STEP)
    expect(view.weaponMix).toBeGreaterThan(.99)
  } finally {
    engine.dispose()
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

it('lifts the spectator clear of a wall-side death without changing replay boom length', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(1)
    // Seed 1 tick 1282. The archer backed against the west wall was
    // looking directly at the attacker, with only 12 cm of boom left.
    const a = Object.assign(game.actors[0], {
      x: 49.962, z: 51.043339, yaw: -4.342204, pitch: -.1635, hp: 0,
    })
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    view.distance = .116
    const previous = view.camera.position.clone()
    let lastTilt = 0
    for (let i = 0; i < 120; i++) {
      a.respawn = RESPAWN - i * STEP
      const boom = view.shotOrigin(a)
      view.update(a, STEP)
      view.present(a)
      expect(view.distance).toBeCloseTo(boom.distance, 6)
      const { position, rotation } = view.camera
      expect(position.y).toBeLessThanOrEqual(3.3)
      expect(hasLineOfSight(game.maze, a, position)).toBe(true)
      if (i) {
        expect(position.subtract(previous).length()).toBeLessThan(.25)
        expect(Math.abs(rotation.x - lastTilt)).toBeLessThan(.053)
      }
      if (i >= 16) expect(position.y).toBeGreaterThan(3)
      if (i >= 30) expect(Math.hypot(position.x - a.x, position.z - a.z)).toBeGreaterThan(1.9)
      previous.copyFrom(position)
      lastTilt = rotation.x
    }
    Object.assign(a, { hp: 5, x: 6.75, z: 78.75, yaw: Math.PI / 2 })
    const eye = view.shotOrigin(a)
    view.update(a, STEP)
    view.present(a)
    for (const axis of ['x', 'y', 'z'] as const)
      expect(view.camera.position[axis]).toBeCloseTo(eye[axis], 7)
  } finally {
    engine.dispose()
  }
})

it('never changes spectator sectors midway through a fall or cuts a corner during retreat', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(3, false, 'assassin')
    const a = game.actors[0]
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    // First pose used to jump 1.62 m when the downward tilt shortened
    // the boom. The second grazed a corner midway through the retreat.
    for (const [x, z, yaw, pitch] of [
      [37.002181, 34.503941, 4.05666, .072458],
      [21.925477, 52.445485, 3.2665, .031603],
    ]) {
      Object.assign(a, { x, z, yaw, pitch, hp: 5, respawn: 0 })
      view.distance = Infinity
      view.update(a, 0)
      view.present(a)
      const { position, rotation } = view.camera
      const from = position.clone()
      let heading = rotation.y
      a.hp = 0
      for (let i = 0; i < 52; i++) {
        a.respawn = RESPAWN - i * STEP
        view.update(a, STEP)
        view.present(a)
        expect(hasLineOfSight(game.maze, a, position)).toBe(true)
        expect(position.subtract(from).length()).toBeLessThan(.25)
        expect(Math.abs(rotation.y - heading)).toBeLessThan(.07)
        from.copyFrom(position)
        heading = rotation.y
      }
    }
  } finally {
    engine.dispose()
  }
})

it.each(['archer', 'assassin'] as const)('ties %s dash optics to movement, without widening a drawn sight', role => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(3, false, role)
    const actor = game.actors[0]
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    const base = (68 * Math.PI) / 180
    view.update(actor, 0)
    for (const trial of ['blocked', 'moving', 'aiming']) {
      if (trial === 'aiming' && role === 'assassin') continue
      const aiming = trial === 'aiming'
      actor.charging = aiming
      actor.charge = aiming ? MAX_CHARGE : 0
      for (let i = 0; i < 60; i++) view.update(actor, STEP)
      let peak = 0
      for (let i = 0; i < stepTicks + 60; i++) {
        actor.stepCooldown = stepCooldown - i * STEP
        actor.vz = trial === 'blocked' ? 0 : strideAt(i) / STEP
        const expected = view.shotOrigin(actor)
        view.update(actor, STEP)
        view.present(actor)
        expect(view.camera.position.z).toBeCloseTo(expected.z, 6)
        expect(view.camera.rotation.x).toBeCloseTo(-expected.pitch, 7)
        expect(view.camera.rotation.y).toBe(expected.yaw)
        if (aiming) expect(view.camera.fov).toBeCloseTo((62 * Math.PI) / 180, 6)
        peak = Math.max(peak, view.camera.fov - base)
      }
      if (trial === 'moving') expect(peak).toBeGreaterThan(.01)
      else expect(peak).toBeLessThan(.0001)
      expect(peak).toBeLessThan(.033)
      if (!aiming) expect(view.camera.fov).toBeCloseTo(base, 6)
    }
  } finally {
    engine.dispose()
  }
})

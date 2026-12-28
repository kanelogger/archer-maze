import { afterEach, expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Ray } from '@babylonjs/core/Culling/ray'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import {
  ARROW_RADIUS,
  ASSASSIN_COOLDOWN,
  BOOST,
  CELL,
  COOLDOWN,
  FULL_SPEED,
  GRAVITY,
  LEVELS,
  MAX_CHARGE,
  SIZE,
  STEP,
} from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { moveCircle, muzzle, sweep } from '../core/collision'
import { advanceTimers, die, respawn } from '../core/combat'
import { cell, center } from '../core/maze'
import { statsFor } from '../core/progression'
import { atelier } from '../scene/Atelier'
import { bladeStroke } from '../scene/BladeStroke'
import { Coattails } from '../scene/Coattails'
import { Spine } from '../scene/Doublet'
import type { Lighting } from '../scene/Lighting'
import { Palette } from '../scene/LimbSkin'
import { Limbs } from '../scene/Limbs'
import { Presentation } from '../scene/Presentation'
import { Scarf } from '../scene/Scarf'
import { fitHarness, scabbards } from '../scene/Scabbards'
import { ShoulderCamera } from '../scene/ShoulderCamera'
import { StickmanRig } from '../scene/StickmanRig'
import { ViewBow } from '../scene/ViewBow'
import { ViewDaggers } from '../scene/ViewDaggers'

let engine: NullEngine
afterEach(() => {
  vi.restoreAllMocks()
  engine.dispose()
})

function arena(onlyPlayer = false) {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const game = new GameSimulation(227)
  // No pixels or external assets in this geometry test. Supply only the
  // gradient API used by the contact shadow and replace GPU lighting passes.
  vi.spyOn(engine, 'createCanvas').mockReturnValue({
    getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
  } as unknown as ReturnType<NullEngine['createCanvas']>)
  for (const file of ['leather', 'weave']) new Texture(null, scene).name = '/art/' + file + '.webp'
  const material = new StandardMaterial('unlit', scene)
  const light = {
    moon: Vector3.Up(),
    lamps: [],
    surface: () => material,
    cast() {},
  } as unknown as Lighting
  const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
  const parts = atelier(scene, light, glow)
  const coat = new Coattails(scene, light, glow)
  const limbs = new Limbs(scene, light, glow, game)
  const scarf = new Scarf(scene, light, game)
  const weapon = new ViewBow(scene, light)
  const camera = new ShoulderCamera(scene, game.maze)
  const motion = new Presentation(game.actors)
  const rigs = (onlyPlayer ? game.actors.slice(0, 1) : game.actors).map((a) => new StickmanRig(a))
  const player = game.actors[0]

  function frame(alpha = 1, alert = false) {
    camera.update(player, STEP)
    const pose = motion.sample(alpha)
    camera.present(pose[0])
    limbs.begin()
    coat.begin()
    for (const rig of rigs) rig.step(alert)
    for (const [i, rig] of rigs.entries()) {
      rig.render(
        parts,
        game.time,
        STEP,
        camera.distance,
        scarf,
        limbs,
        coat,
        pose[i],
        alpha,
        camera.weaponMix,
      )
    }
    weapon.render(pose[0], game.time, camera.weaponMix)
    scarf.flush()
    coat.flush()
    limbs.flush()
    for (const batch of Object.values(parts)) batch.flush()
  }
  const mesh = (name: string) => {
    const result = scene.getMeshByName(name)
    if (!result) throw Error('Missing geometry: ' + name)
    return result
  }
  const slot = (name: string, id: number) => {
    const data = mesh(name).getVerticesData('position')!
    const size = data.length / game.actors.length
    return data.slice(id * size, (id + 1) * size)
  }
  return { scene, game, parts, rigs, player, motion, frame, mesh, slot, camera, coat }
}

// At these wall angles a third-person boom still fits, but its lateral
// offset folds to nearly zero. The uncorrected centre ray hit the hood
// 0.94 m from the eye at level one, and 1.41 m at level six.
it.each([
  { xp: 10, x: 7.92, yaw: -0.85, angle: -20 },
  { xp: 10, x: 8.4, yaw: -0.33, angle: -40 },
  { xp: 110, x: 8.19, yaw: -0.29, angle: -20 },
])('keeps the reticle clear of the real hood at $xp XP and $angle degrees', ({ xp, x, yaw, angle }) => {
  const { game, player, parts, camera, frame } = arena(true)
  game.maze.walls.fill(0)
  for (let z = 0; z < SIZE; z++) game.maze.walls[z * SIZE + 2] = 1
  Object.assign(player, statsFor(xp), { x, z: 19, yaw, pitch: (angle * Math.PI) / 180, invulnerable: 3 })
  const hood = parts.hood.mesh
  const vertices = hood.getVerticesData('position')!
  const faces = hood.getIndices()!
  const points = Array.from({ length: vertices.length / 3 }, (_, i) => Vector3.FromArray(vertices, i * 3))
  const hitsHood = (ray: Ray) => {
    for (let i = 0; i < faces.length; i += 3) {
      if (ray.intersectsTriangle(points[faces[i]], points[faces[i + 1]], points[faces[i + 2]])) return true
    }
    return false
  }
  frame()
  // Batch reuses this array. Capture it on its initial submission, before
  // subsequent GPU updates release the vertex buffer's CPU reference.
  const matrix = hood.getVertexBuffer('world0')!.getData() as Float32Array
  for (const charging of [false, true]) {
    player.charging = charging
    for (let tick = 0; tick < 60; tick++) {
      game.tick++
      if (charging) player.charge = Math.min(MAX_CHARGE, player.charge + STEP)
      const origin = camera.shotOrigin(player)
      frame()
      if ((tick + 1) % 15) continue
      expect(camera.weaponMix).toBe(0)
      expect(hood.thinInstanceCount).toBe(1)
      const lens = camera.camera
      expect(lens.position.y).toBeLessThanOrEqual(3.3)
      for (const axis of ['x', 'y', 'z'] as const) expect(lens.position[axis]).toBeCloseTo(origin[axis], 6)
      const pivot = { x, y: 1.43 * player.scale, z: player.z }
      expect(sweep(game.maze, pivot, lens.position, [], -1, 0.359)).toBeNull()
      const transform = Matrix.FromArray(matrix)
      const local = lens.getViewMatrix(true).clone().invert().multiply(transform.invert())
      const eye = local.getTranslation()
      expect(hitsHood(new Ray(eye, eye.negate().normalize()))).toBe(true)
      for (const [u, v] of [
        [0, 0],
        [0, -0.03],
        [0, 0.03],
        [-0.03, 0],
        [0.03, 0],
      ]) {
        const ray = Ray.Transform(new Ray(Vector3.Zero(), new Vector3(u, v, 1).normalize()), local)
        expect(hitsHood(ray), `ray (${u}, ${v}), charge ${player.charge}`).toBe(false)
      }
    }
  }
})

it('submits one continuous scarf and coat per actor, including turns and mixed levels', () => {
  const { scene, game, parts, rigs, frame, motion, mesh, slot } = arena()
  const total = scene.meshes.length
  const cloth = ['riding coat', 'scarf tails']
  const skins = ['archer cloth', 'archer leather', 'archer brass']
  expect(game.actors).toHaveLength(8)
  // Put one archer against two walls. Other archers can change detail level
  // in flight while their shared position and index streams remain valid.
  for (const a of game.actors) Object.assign(a, statsFor(LEVELS[a.id % LEVELS.length]))
  const [player, corner, runner] = game.actors
  Object.assign(player, center(game.maze.plazas[0]))
  corner.x = corner.z = CELL + corner.radius
  const last = new Map<string, ArrayLike<number>>()
  for (let i = 0; i < 78; i++) {
    motion.save()
    game.tick++
    if (i === 25) Object.assign(runner, { x: player.x + 3, z: player.z })
    if (i === 55) Object.assign(runner, center(game.maze.plazas[1]))
    for (const a of game.actors) {
      a.yaw += (a.id % 2 ? 1 : -1) * 0.085
      a.pitch = 0.36 * Math.sin(i / 21 + a.id)
      a.vx = i < 54 ? a.speed * Math.sin(i / 11) : 0
      a.vz = i < 54 ? a.speed * Math.cos(i / 11) : 0
      a.charging = true
      a.charge = Math.min(MAX_CHARGE, i * STEP)
    }
    frame(i % 2 ? 0.75 : 0.25)
    expect(parts.hood.mesh.thinInstanceCount).toBe(8)
    expect(parts.gaze.mesh.thinInstanceCount).toBe(8)
    expect(parts.veil.mesh.thinInstanceCount).toBe(8)
    expect(rigs.every((r) => r.arrowTip && Number.isFinite(r.arrowTip.length()))).toBe(true)
    if (i % 6 !== 0) continue
    for (const name of [...cloth, ...skins]) {
      const m = mesh(name)
      expect(m.isEnabled()).toBe(true)
      const coords = m.getVerticesData('position')!
      const normals = m.getVerticesData('normal')!
      expect(coords.length).toBeGreaterThan(0)
      expect(coords.length).toBe(normals.length)
      expect(coords.every(Number.isFinite)).toBe(true)
      expect(normals.every(Number.isFinite)).toBe(true)
      const active = m.subMeshes[0].indexCount
      const indices = m.getIndices()!
      expect(active).toBeGreaterThan(0)
      expect(active).toBeLessThanOrEqual(indices.length)
      for (let j = 0; j < active; j++) {
        if (indices[j] * 3 >= coords.length) throw Error(name + ' index outside vertex stream')
      }
      if (i === 0) last.set(name, coords.slice())
      if (i === 12) expect(coords.some((v, j) => Math.abs(v - last.get(name)![j]) > 0.015)).toBe(true)
    }
    for (const a of game.actors) {
      for (const name of cloth) {
        const data = slot(name, a.id)
        for (let j = 0; j < data.length; j += 3) {
          const p = { x: data[j], z: data[j + 2] }
          const distance = Math.hypot(p.x - a.x, p.z - a.z)
          if (distance > 1.75 * a.scale || data[j + 1] < 0) throw Error(name + ' detached from actor')
          if (name === 'scarf tails' && game.maze.walls[cell(p)]) throw Error('Scarf crossed a wall')
        }
      }
    }
  }
  expect(scene.meshes.length).toBe(total)
  for (const batch of [parts.hood, parts.gaze, parts.veil, parts.recurve, parts.plumes]) {
    const normals = batch.mesh.getVerticesData('normal')!
    for (let i = 0; i < normals.length; i += 3) {
      if (!(Math.hypot(normals[i], normals[i + 1], normals[i + 2]) > 0.01)) {
        throw Error(batch.mesh.name + ' has invalid normals')
      }
    }
  }
})

it('hands off to the first-person bow at a wall, clears hidden slots and restores them on respawn', () => {
  const { game, player, rigs, frame, parts, mesh, slot } = arena()
  const closeBow = mesh('first person recurve')
  const plaza = center(game.maze.plazas[0])
  const pose = (visible: boolean, firstPerson: boolean) => {
    expect(closeBow.isEnabled()).toBe(firstPerson)
    expect(parts.hood.mesh.thinInstanceCount).toBe(visible ? 8 : 7)
    expect(!!rigs[0].arrowTip).toBe(visible)
    for (const name of ['scarf tails', 'riding coat']) {
      expect(slot(name, 0).some((v) => v !== 0)).toBe(visible)
      expect(slot(name, 1).some((v) => v !== 0)).toBe(true)
    }
  }
  Object.assign(player, plaza, { yaw: 0 })
  frame()
  pose(true, false)
  Object.assign(player, { x: CELL * 1.5, z: CELL + player.radius })
  for (let i = 0; i < 15; i++) {
    game.tick++
    frame()
    pose(false, true)
  }
  for (const key of ['position', 'flex', 'drawnNormal']) {
    const vertices = closeBow.getVerticesData(key)!
    expect(vertices.length).toBeGreaterThan(0)
    expect(vertices.every(Number.isFinite)).toBe(true)
  }
  Object.assign(player, plaza)
  for (let i = 0; i < 30; i++) {
    game.tick++
    frame()
    // Never show the world bow and view bow in the same frame.
    expect(closeBow.isEnabled()).not.toBe(!!rigs[0].arrowTip)
  }
  pose(true, false)
  die(player, game.time)
  frame()
  expect(slot('scarf tails', 0).some((v) => v > 0)).toBe(true)
  for (let i = 0; i < 60; i++) {
    advanceTimers(player)
    game.tick++
    frame()
  }
  pose(false, false)
  respawn(player, plaza, 0)
  frame()
  pose(true, false)
})

it.each([LEVELS[0], LEVELS[LEVELS.length - 1]])(
  'preserves bowstring length through draw and release at %i XP, then nocks a new arrow',
  (xp) => {
    const { game, player, rigs, frame, parts, motion } = arena(true)
    Object.assign(player, center(game.maze.plazas[0]), statsFor(xp), { yaw: 0, pitch: 0, invulnerable: 3 })
    game.crystals.length = game.orbs.length = 0
    for (const rival of game.actors.slice(1)) die(rival, 0)
    const links = vi.spyOn(parts.fletching, 'link')
    let restLength = 0
    function step(draw: boolean, release = false) {
      links.mockClear()
      motion.save()
      game.step({ yaw: 0, pitch: 0, move: { x: 0, z: 0 }, draw, release })
      if (release) rigs[0].shot = game.time
      frame()
      const length = links.mock.calls.reduce(
        (sum, [a, b]) => sum + Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
        0,
      )
      if (!restLength) restLength = length
      expect(restLength).toBeGreaterThan(player.scale)
      // Sum both free and contact sections, independent of tessellation.
      expect(Math.abs(length / restLength - 1)).toBeLessThan(0.03)
    }

    step(false)
    for (let i = 0; i < Math.ceil(MAX_CHARGE / STEP); i++) step(true)
    const tip = rigs[0].arrowTip!
    const markers = parts.glints.mesh.thinInstanceGetWorldMatrices()
    expect(markers.some((m) => Vector3.Distance(m.getTranslation(), tip) < 0.002)).toBe(true)
    const start = muzzle(player)
    step(false, true)
    expect(rigs[0].arrowTip).toBeUndefined()
    const arrow = game.arrows.find((a) => a.owner === player.id)!
    expect(arrow.x).toBeCloseTo(start.x)
    expect(arrow.y).toBeCloseTo(start.y - (GRAVITY * STEP * STEP) / 2)
    expect(arrow.z).toBeCloseTo(start.z + FULL_SPEED * STEP)
    // The cosmetic shoulder offset and simulation muzzle differ, but the
    // first projectile sample should still be within the archer's reach.
    expect(Math.hypot(arrow.x - tip.x, arrow.y - tip.y, arrow.z - tip.z)).toBeLessThan(
      player.radius + ARROW_RADIUS,
    )
    for (let i = 0; i < Math.ceil(COOLDOWN / STEP); i++) step(false)
    expect(rigs[0].arrowTip).toBeDefined()
  },
)

it('keeps the dark skull inside the hood when viewed from behind', () => {
  const { frame, parts } = arena(true)
  frame()
  const { hood, cap } = parts
  const hoodInverse = hood.mesh.thinInstanceGetWorldMatrices()[0].clone().invert()
  const inside = cap.mesh.thinInstanceGetWorldMatrices()[0].multiply(hoodInverse)
  const vertices = hood.mesh.getVerticesData('position')!
  const triangles = hood.mesh.getIndices()!
  const points: Vector3[] = []
  for (let i = 0; i < vertices.length; i += 3) points.push(Vector3.FromArray(vertices, i))
  const skull = cap.mesh.getVerticesData('position')!
  let checked = 0
  for (let i = 0; i < skull.length; i += 3) {
    const vertex = Vector3.TransformCoordinates(Vector3.FromArray(skull, i), inside)
    if (vertex.y < 0.04) continue
    const ray = new Ray(vertex, new Vector3(0, 0, -1))
    let covered = false
    for (let j = 0; j < triangles.length && !covered; j += 3) {
      const hit = ray.intersectsTriangle(
        points[triangles[j]],
        points[triangles[j + 1]],
        points[triangles[j + 2]],
      )
      covered = !!hit && hit.distance > 0
    }
    expect(covered).toBe(true)
    checked++
  }
  expect(checked).toBeGreaterThan(0)
})

it('raises different idle carries into guard, aligns even a quick shot, then lowers the bow after release', () => {
  const { game, rigs, frame, parts } = arena()
  game.maze.walls.fill(0)
  for (const a of game.actors) Object.assign(a, { x: 14 + a.id * 3, z: 24, yaw: 0, pitch: 0 })
  frame()
  const idle = rigs.map(r => r.arrowTip!.y)
  expect(idle[1]).toBeGreaterThan(idle[3] + 0.09)
  expect(idle[3]).toBeGreaterThan(idle[6] + 0.09)
  expect(Math.abs(idle[1] - idle[2])).toBeGreaterThan(0.008)
  for (let tick = 0; tick < 18; tick++) {
    game.tick++
    frame(1, true)
  }
  const guard = rigs.map(r => r.arrowTip!.y)
  expect(guard[1]).toBeGreaterThan(idle[1])
  expect(guard[6]).toBeGreaterThan(idle[6] + 0.3)
  const shafts = vi.spyOn(parts.timber, 'link')
  for (let tick = 1; tick <= 6; tick++) {
    for (const a of game.actors)
      Object.assign(a, { yaw: a.id * 0.83, pitch: -0.18 + a.id * 0.05, charging: true, charge: tick * STEP })
    shafts.mockClear()
    game.tick++
    frame(1, true)
  }
  const arrows = shafts.mock.calls.filter(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 0.8)
  expect(arrows).toHaveLength(8)
  for (const a of game.actors.slice(1)) {
    const [base, head] = arrows[a.id]
    const dir = new Vector3(head.x - base.x, head.y - base.y, head.z - base.z).normalize()
    expect(dir.y).toBeCloseTo(Math.sin(a.pitch), 5)
    expect(dir.x).toBeCloseTo(Math.sin(a.yaw) * Math.cos(a.pitch), 5)
    expect(dir.z).toBeCloseTo(Math.cos(a.yaw) * Math.cos(a.pitch), 5)
    Object.assign(a, { charging: false, charge: 0, pitch: 0, cooldown: COOLDOWN })
    rigs[a.id].shot = game.time
  }
  for (let i = 0; i < 90; i++) {
    game.tick++
    for (const a of game.actors.slice(1)) advanceTimers(a)
    frame()
    if (i === 3) expect(rigs[6].arrowTip).toBeUndefined()
  }
  expect(rigs[6].arrowTip!.y).toBeLessThan(guard[6] - 0.3)
})

it('renders third-person assassin with dual daggers, hides quiver/bow, and animates alternating slashes', () => {
  const { game, player, rigs, frame, parts } = arena(true)
  Object.assign(player, statsFor(LEVELS[0], 'assassin'), { role: 'assassin', claw: false, yaw: 0 })
  frame()
  expect(rigs[0].arrowTip).toBeUndefined()
  expect(parts.quiver.mesh.isEnabled()).toBe(false)
  expect(parts.recurve.mesh.isEnabled()).toBe(false)
  expect(parts.blade.mesh.isEnabled()).toBe(true)
  expect(parts.blade.mesh.thinInstanceCount).toBe(2)
  expect(parts.cut.mesh.thinInstanceCount).toBe(4) // belt and three layers of the scabbard clasp
  expect(parts.glints.mesh.isEnabled()).toBe(false)

  const bladeData = parts.blade.mesh.getVertexBuffer('world0')!.getData() as Float32Array
  const idleR = Array.from(bladeData.slice(16, 32))

  // Right slash moves the right blade distinctly.
  rigs[0].slash(game.time, 1)
  game.tick += 5
  frame()
  const rightSlashR = Array.from(bladeData.slice(16, 32))
  expect(rightSlashR.every(Number.isFinite)).toBe(true)
  expect(Math.hypot(rightSlashR[12] - idleR[12], rightSlashR[13] - idleR[13], rightSlashR[14] - idleR[14])).toBeGreaterThan(0.05)

  // Left slash moves the left blade distinctly and claw adds edge glints.
  player.claw = true
  rigs[0].slash(game.time, -1)
  game.tick += 5
  frame()
  expect(parts.glints.mesh.isEnabled()).toBe(true)
  expect(parts.glints.mesh.thinInstanceCount).toBeGreaterThanOrEqual(4)
  const leftSlashL = Array.from(bladeData.slice(0, 16))
  expect(leftSlashL.every(Number.isFinite)).toBe(true)
})

it('carries separate crossed sheaths through a corner turn using only existing equipment batches', () => {
  const { game, scene, parts, player, coat, slot } = arena(true)
  const count = scene.meshes.length
  player.x = player.z = CELL + player.radius
  const batches = [parts.hide, parts.brass, parts.cut, parts.rivet].map((batch) => ({
    batch,
    positions: batch.mesh.getVerticesData('position')!,
    upload: vi.spyOn(batch.mesh, 'thinInstanceSetBuffer'),
  }))
  const fit = (point: Vector3, radius: number) =>
    Object.assign(point, moveCircle(game.maze, player, { x: point.x - player.x, z: point.z - player.z }, radius))
  for (let tick = 0; tick < 96; tick++) {
    const yaw = (tick * Math.PI) / 16
    player.yaw = yaw
    const poseLean = tick < 32 ? 0.3 : tick < 64 ? -0.17 : 0.05
    const { center, lean } = fitHarness(player, game.maze, 0.04, poseLean)
    const cs = Math.cos(yaw), sn = Math.sin(yaw)
    const hip = new Vector3(player.x + cs * center * 0.46, 0.8, player.z - sn * center * 0.46)
    const chest = new Vector3(player.x + cs * center + sn * lean, 1.21, player.z + cs * lean - sn * center)
    const pose = new Spine(hip, chest, 1, yaw - 0.16, yaw - 0.51, 0.14)
    const impact = tick >= 32 && tick < 64 ? 1 : 0
    scabbards(parts, pose, fit, impact)
    coat.begin()
    coat.doublet.skin(0, pose, 0.023, 0, impact)
    coat.flush()
    const cloth = slot('tailored torso', 0)
    const mounts: Vector3[] = []
    for (const { batch, positions, upload } of batches) {
      batch.flush()
      const matrices = upload.mock.calls.find(([name]) => name === 'matrix')![1]!
      for (let k = 0; k < batch.mesh.thinInstanceCount; k++) {
        const matrix = Matrix.FromArray(matrices, k * 16)
        const axis = Vector3.FromArray(matrices, k * 16 + 4)
        if (batch === parts.hide && Math.abs(axis.length() - 0.46) < 0.001) {
          mounts.push(matrix.getTranslation())
          const local = matrix.clone().invert()
          for (let i = 0; i < cloth.length; i += 3) {
            const p = Vector3.TransformCoordinates(Vector3.FromArray(cloth, i), local)
            if (Math.abs(p.y) < 0.5 && Math.abs(p.x) < 0.49 && p.z > 0)
              throw Error('Cloak through sheath at tick ' + tick + ' ' + p)
          }
        }
        for (let i = 0; i < positions.length; i += 3) {
          const { x, z } = Vector3.TransformCoordinates(Vector3.FromArray(positions, i), matrix)
          if (!(x > CELL && z > CELL)) throw Error('Scabbard through stone at tick ' + tick)
        }
      }
    }
    expect(mounts).toHaveLength(2)
    expect(Vector3.Distance(mounts[0], mounts[1])).toBeCloseTo(0.037, 4)
  }
  expect(scene.meshes.length).toBe(count)
})

it('keeps both rigid dagger tips on their claw glints throughout the cut, including against a wall', () => {
  const { game, player, rigs, parts, frame } = arena(true)
  game.maze.walls.fill(0)
  for (let x = 0; x < SIZE; x++) game.maze.walls[4 * SIZE + x] = 1
  const wall = 4 * CELL
  Object.assign(player, statsFor(LEVELS[0], 'assassin'), {
    role: 'assassin', claw: true, yaw: 0, x: 14, z: wall - player.radius,
  })
  rigs[0] = new StickmanRig(player, game.maze)
  frame()
  const grip = vi.spyOn(Palette.prototype, 'hand')
  const blades = parts.blade.mesh.getVertexBuffer('world0')!.getData() as Float32Array
  const glints = parts.glints.mesh.getVertexBuffer('world0')!.getData() as Float32Array
  for (const side of [-1, 1] as const) {
    player.z = wall - (side === 1 ? player.radius : 3)
    rigs[0].slash(game.time, side, 1)
    for (let i = 0; i < 18; i++) {
      player.cooldown = Math.max(0, ASSASSIN_COOLDOWN - i * STEP)
      grip.mockClear()
      frame()
      expect(grip).toHaveBeenCalledTimes(2)
      for (const k of [0, 16]) {
        const [, , axis, , , release] = grip.mock.calls[k / 16]
        expect(release).toBe(0)
        expect(blades[k + 4]).toBeCloseTo(axis.x * 0.395, 5)
        expect(blades[k + 5]).toBeCloseTo(axis.y * 0.395, 5)
        expect(blades[k + 6]).toBeCloseTo(axis.z * 0.395, 5)
        expect(Math.hypot(blades[k + 4], blades[k + 5], blades[k + 6])).toBeCloseTo(0.395, 5)
        for (const d of [0, 1, 2]) {
          const tip = blades[k + 12 + d] + blades[k + 4 + d]
          expect(tip).toBeCloseTo(glints[2 * k + 28 + d], 4)
          if (d === 2) expect(tip).toBeLessThan(wall - 0.05)
        }
      }
      game.tick++
    }
  }
})

it('blends windup into contact continuously and checks the striking wrist on impact only', () => {
  let prev = bladeStroke(0, 1)
  for (let ms = 1; ms <= 280; ms++) {
    const sample = bladeStroke(ms / 1000, 1)
    for (const key of ['wind', 'arc', 'recoil', 'brace', 'lift'] as const) {
      expect(Math.abs(sample[key] - prev[key])).toBeLessThan(0.061)
    }
    prev = sample
  }
  expect(bladeStroke(0.069).cut).toBeCloseTo(0.5)
  expect(bladeStroke(0.084).recoil).toBe(0)
  expect(bladeStroke(0.084, 0.58).recoil).toBeCloseTo(0.58)
  expect(bladeStroke(0.084, 1).recoil).toBe(1)
  expect(bladeStroke(0.15, 1).recoil).toBe(0)
  expect(bladeStroke(0.21, 1).arc).toBeGreaterThan(0)
  expect(bladeStroke(0.22, 1)).toEqual(bladeStroke(-0.1))
})

it('recoils away from the impact point, dampens shield hits and preserves the aim ray', () => {
  const { game, player, rigs, frame } = arena(true)
  const rig = rigs[0]
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0 })
  const snapshot = { ...player }
  const hurt = { type: 'hurt' as const, actor: 0, x: player.x, z: player.z, value: 1 }
  const right = { ...hurt, hit: { x: player.x + 0.4, z: player.z, y: 1.3 } }
  rig.impact(game.time, right)
  game.tick += 3
  frame()
  const recoil = rig.carry.lateral
  expect(recoil).toBeLessThan(-0.8)
  expect(rig.carry.depth).toBeCloseTo(0)
  rig.impact(game.time, { ...right, armorLost: 1 })
  game.tick += 3
  frame()
  expect(rig.carry.lateral).toBeLessThan(0)
  expect(rig.carry.lateral).toBeGreaterThan(recoil * 0.5)
  const behind = { ...game.actors[1], x: player.x, z: player.z - 1.25 }
  rig.impact(game.time, { ...hurt, hit: { x: player.x, z: player.z, y: 1.3 } }, behind)
  game.tick += 3
  frame()
  expect(rig.carry.depth).toBeGreaterThan(0.8)
  game.tick += 16
  frame()
  expect(rig.carry.depth).toBe(0)
  expect(player).toEqual(snapshot)
})

it('preserves thigh and shin lengths through boosted diagonal sprints, reversals and slashes', () => {
  const { game, player, rigs, frame, motion } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(110, 'assassin'), { role: 'assassin', speedTime: 5, x: 20, z: 20 })
  const leg = vi.spyOn(Limbs.prototype, 'leg')
  for (let i = 0; i < 96; i++) {
    motion.save()
    game.tick++
    const angle = Math.floor(i / 12) * Math.PI * 0.75
    player.yaw = i % 24 < 12 ? Math.PI : 0
    player.vx = Math.sin(angle) * player.speed * BOOST
    player.vz = Math.cos(angle) * player.speed * BOOST
    player.x += player.vx * STEP
    player.z += player.vz * STEP
    if (i % 24 === 0) rigs[0].slash(game.time, i % 48 === 0 ? 1 : -1)
    leg.mockClear()
    frame(i % 2 ? 0.5 : 1)
    for (const [, , hip, knee, ankle] of leg.mock.calls) {
      expect(Vector3.Distance(hip, knee)).toBeCloseTo(0.445, 4)
      expect(Vector3.Distance(knee, ankle)).toBeCloseTo(0.429, 4)
    }
  }
})

it('builds anchored Bezier sleeves on ViewDaggers with smooth circumference and valid lighting uniforms', () => {
  const { scene, game, player } = arena(true)
  const light = { moon: Vector3.Up(), lamps: [] } as unknown as Lighting
  const daggers = new ViewDaggers(scene, light)
  const mesh = scene.getMeshByName('first person daggers')!
  const partInfo = mesh.getVerticesData('partInfo')!
  const uvs = mesh.getVerticesData('uv')!
  let sleeveVerts = 0
  let cuffVerts = 0
  let shoulderVerts = 0
  const maxSides = new Set<number>()
  const positions = mesh.getVerticesData('position')!
  const gloves = [0, 0]
  let minClearance = Infinity
  for (let i = 0; i < mesh.getTotalVertices(); i++) {
    const w = partInfo[i * 4 + 3]
    if (Math.abs(partInfo[i * 4] - 1.22) < .001) {
      gloves[Number(partInfo[i * 4 + 1] > 0)]++
      minClearance = Math.min(minClearance, Math.hypot(positions[3 * i], positions[3 * i + 2]))
    }
    if (w > 0) {
      sleeveVerts++
      if (w <= 0.002) cuffVerts++
      if (w >= 0.999) shoulderVerts++
      maxSides.add(Math.round(uvs[i * 2] * 26))
    }
  }
  expect(sleeveVerts).toBe(2 * 27 * 27)
  expect(cuffVerts).toBe(2 * 27)
  expect(shoulderVerts).toBe(2 * 27)
  expect(maxSides.size).toBe(27)
  expect(gloves[0]).toBeGreaterThan(10000)
  expect(gloves[0]).toBe(gloves[1])
  expect(minClearance).toBeGreaterThan(.019)
  expect(minClearance).toBeLessThan(.025)
  expect(mesh.getIndices()!.every(index => index < mesh.getTotalVertices())).toBe(true)

  Object.assign(player, statsFor(LEVELS[0], 'assassin'), { role: 'assassin', claw: true })
  daggers.slash(game.time, 1)
  daggers.render(player, game.time + 0.08, 1)
  const { matrices, vectors3, floats } = mesh.material!.serialize()
  expect(matrices.poseL.every(Number.isFinite)).toBe(true)
  expect(matrices.poseR.every(Number.isFinite)).toBe(true)
  expect(vectors3.gripL.every(Number.isFinite)).toBe(true)
  expect(vectors3.gripR.every(Number.isFinite)).toBe(true)
  expect(floats.claw).toBe(1)
  expect(floats.slashGlow).toBeGreaterThan(0)
  daggers.dispose()
})

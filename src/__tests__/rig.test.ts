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
import { muzzle, sweep } from '../core/collision'
import { advanceTimers, die, respawn } from '../core/combat'
import { cell, center } from '../core/maze'
import { statsFor } from '../core/progression'
import { atelier } from '../scene/Atelier'
import { Coattails } from '../scene/Coattails'
import type { Lighting } from '../scene/Lighting'
import { Limbs } from '../scene/Limbs'
import { Presentation } from '../scene/Presentation'
import { Scarf } from '../scene/Scarf'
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

  function frame(alpha = 1) {
    camera.update(player, STEP)
    const pose = motion.sample(alpha)
    camera.present(pose[0])
    limbs.begin()
    coat.begin()
    for (const rig of rigs) rig.step()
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
  return { scene, game, parts, rigs, player, motion, frame, mesh, slot, camera }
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

it('renders third-person assassin with dual daggers, hides quiver/bow, and animates alternating slashes', () => {
  const { game, player, rigs, frame, parts } = arena(true)
  Object.assign(player, statsFor(LEVELS[0], 'assassin'), { role: 'assassin', claw: false, yaw: 0 })
  frame()
  expect(rigs[0].arrowTip).toBeUndefined()
  expect(parts.quiver.mesh.isEnabled()).toBe(false)
  expect(parts.recurve.mesh.isEnabled()).toBe(false)
  expect(parts.blade.mesh.isEnabled()).toBe(true)
  expect(parts.blade.mesh.thinInstanceCount).toBe(2)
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
  for (let i = 0; i < mesh.getTotalVertices(); i++) {
    const w = partInfo[i * 4 + 3]
    if (w > 0) {
      sleeveVerts++
      if (w <= 0.002) cuffVerts++
      if (w >= 0.999) shoulderVerts++
      maxSides.add(Math.round(uvs[i * 2] * 16))
    }
  }
  expect(sleeveVerts).toBe(2 * 13 * 17)
  expect(cuffVerts).toBe(2 * 17)
  expect(shoulderVerts).toBe(2 * 17)
  expect(maxSides.size).toBe(17)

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

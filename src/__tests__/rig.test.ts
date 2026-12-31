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
import { airborne, jumpSpeed, stepCooldown, stepTicks, strideAt } from '../core/Footing'
import { moveCircle, muzzle, sweep } from '../core/collision'
import { advanceTimers, die, respawn } from '../core/combat'
import { cell, center } from '../core/maze'
import { statsFor } from '../core/progression'
import { atelier } from '../scene/Atelier'
import { bladeStroke } from '../scene/BladeStroke'
import { bowContact } from '../scene/Bow'
import { Coattails } from '../scene/Coattails'
import { displayArrow } from '../scene/Effects'
import { gateContact } from '../scene/Gate'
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

function arena(onlyPlayer = false, seed = 227) {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const game = new GameSimulation(seed)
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

  function frame(alpha = 1, alert = false, cast?: Lighting['castJoint']) {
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
        cast ? { reflectNeck() {}, reflectStep() {}, castJoint: cast } : undefined,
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
  return { scene, game, parts, rigs, player, motion, frame, mesh, slot, camera, coat, weapon }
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

it('keeps the leather grain at a finite scale across the shoulder crown and joins both UV charts', () => {
  const { parts } = arena(true)
  const mesh = parts.pauldron.mesh
  const p = mesh.getVerticesData('position')!, n = mesh.getVerticesData('normal')!
  const uv = mesh.getVerticesData('uv')!, indices = mesh.getIndices()!
  // Compare UV distance with the projected length of every edge on
  // the dome. A polar map stretches the last few millimetres into an
  // entire repeat of the hide and makes a bright wheel around the pole.
  let minimum = Infinity, maximum = 0, checked = 0
  for (let k = 0; k < indices.length; k += 3) {
    for (let j = 0; j < 3; j++) {
      const a = indices[k + j], b = indices[k + (j + 1) % 3]
      if (Math.min(p[3*a+1], p[3*b+1]) < .069) continue
      const d = Math.hypot(p[3*a]-p[3*b], p[3*a+2]-p[3*b+2])
      const ratio = Math.hypot(uv[2*a]-uv[2*b], uv[2*a+1]-uv[2*b+1]) / d
      minimum = Math.min(minimum, ratio)
      maximum = Math.max(maximum, ratio)
      checked++
    }
  }
  expect(checked).toBeGreaterThan(800)
  expect(minimum).toBeGreaterThan(2.8)
  expect(maximum).toBeLessThan(3.5)
  const side = new Map<string, number>()
  let pairs = 0
  for (let k = 0; k < p.length / 3; k++) {
    const key = Vector3.FromArray(p, 3 * k).asArray().map(v => v.toFixed(6)).join(' ')
    const other = side.get(key)
    if (other !== undefined && Math.abs(uv[2*k+1] - uv[2*other+1]) > .2) {
      const gap = Vector3.Distance(Vector3.FromArray(n, 3*k), Vector3.FromArray(n, 3*other))
      expect(gap).toBeLessThan(.0001)
      pairs++
    }
    side.set(key, k)
  }
  expect(pairs).toBeGreaterThan(35)
  expect(mesh.subMeshes).toHaveLength(1)
})

it.each(['archer','assassin'] as const)('keeps the %s mantle below the diagonal strap through the shoulder', role => {
  const { player, game, frame, coat } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, { x: 34, z: 34, yaw: 0, role })
  const strap = vi.spyOn(Limbs.prototype, 'baldric')
  const indices = coat.doublet.mesh.getIndices()!
  const p = new Vector3(), q = new Vector3(), r = new Vector3()
  let targets = 0
  for (const tick of [0, 42, 87, 127]) {
    game.tick = tick
    strap.mockClear()
    frame()
    const shirt = coat.doublet.mesh.getVerticesData('position')!
    const band = strap.mock.results[0].value
    const spine = strap.mock.calls[0][2]
    const direction = new Vector3(Math.sin(spine.thorax), 0, Math.cos(spine.thorax))
    for (const row of [11,12,13,14,15]) for (const col of [1,4,7]) {
      const from = band.socket(row, col) as Vector3
      const ray = new Ray(from, direction, .125)
      for (let i = 0; i < indices.length / 8; i += 3) {
        Vector3.FromArrayToRef(shirt, 3*indices[i], p)
        Vector3.FromArrayToRef(shirt, 3*indices[i+1], q)
        Vector3.FromArrayToRef(shirt, 3*indices[i+2], r)
        const hit = ray.intersectsTriangle(p,q,r)
        if (hit && hit.distance > .0001 && hit.distance < ray.length)
          throw Error('Shoulder strap covered at row ' + row + ', column ' + col + ' on tick ' + tick)
      }
      targets++
    }
  }
  expect(targets).toBe(60)
})

it('keeps eight fully dressed near-detail archers within a single 16-bit leather stream', () => {
  const { game, frame, mesh } = arena()
  const p = center(game.maze.plazas[0])
  for (const a of game.actors) Object.assign(a, p, { x: p.x + a.id * .56, yaw: Math.PI })
  const leather = mesh('archer leather')
  const upload = vi.spyOn(leather.geometry!, 'updateVerticesDataDirectly')
  const geometry = vi.spyOn(leather, 'updateIndices')
  frame()
  const position = upload.mock.calls.find(([name]) => name === 'position')![1] as Float32Array
  const indices = geometry.mock.calls[0][0]!
  expect(position.length / 3).toBe(leather.getTotalVertices())
  expect(leather.getTotalVertices()).toBeLessThanOrEqual(65535)
  expect(leather.subMeshes[0].indexCount).toBe(indices.length)
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] >= position.length / 3) throw Error('Garment index out of bounds')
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

it.each(['archer', 'assassin'] as const)('never reveals the inside of a defeated %s at a wall', role => {
  const { game, player, camera, frame, mesh, slot } = arena()
  Object.assign(player, statsFor(10, role), { role, yaw: 0, x: CELL * 1.5, z: CELL + player.radius })
  frame()
  expect(camera.distance).toBeLessThan(.6)
  die(player, game.time)
  for (let tick = 0; tick < 26; tick++) {
    if (tick === 3) Object.assign(player, center(game.maze.plazas[0]))
    game.tick++
    advanceTimers(player)
    frame()
    expect(mesh('first person recurve').isEnabled()).toBe(false)
    for (const name of ['scarf tails', 'riding coat']) {
      expect(slot(name, 0).some(v => v !== 0)).toBe(false)
      expect(slot(name, 1).some(v => v !== 0)).toBe(true)
    }
  }
  expect(camera.distance).toBeGreaterThan(2)
  respawn(player, center(game.maze.plazas[0]), 0)
  frame()
  expect(slot('riding coat', 0).some(v => v !== 0)).toBe(true)
})

it.each(['archer', 'assassin'] as const)('carries a %s through a full step with a low centre and constant leg lengths', role => {
  const { game, player, frame, rigs, motion } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(10, role), { x: 30, z: 30, yaw: 0, pitch: 0, role })
  const legs = vi.spyOn(Limbs.prototype, 'leg')
  frame()
  const upright = legs.mock.calls[0][2].y
  let low = upright
  for (let tick = 0; tick < stepTicks + 28; tick++) {
    motion.save()
    const d = strideAt(tick)
    player.stepYaw = Math.PI / 2
    player.stepCooldown = stepCooldown - tick * STEP
    player.vx = d / STEP
    player.x += d
    game.tick++
    legs.mockClear()
    frame(tick % 2 ? .5 : 1)
    if (tick === 5) expect(rigs[0].carry.evade).toBeGreaterThan(.91)
    for (const [, , hip, knee, ankle] of legs.mock.calls) {
      low = Math.min(low, hip.y)
      expect(Vector3.Distance(hip, knee)).toBeCloseTo(.445, 4)
      expect(Vector3.Distance(knee, ankle)).toBeCloseTo(.429, 4)
      expect(ankle.y).toBeGreaterThan(.102)
    }
  }
  expect(low).toBeLessThan(upright - .145)
  expect(low).toBeGreaterThan(.46)
  expect(rigs[0].carry.evade).toBe(0)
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
  expect(idle[1] - idle[2]).toBeGreaterThan(0.1)
  for (let tick = 0; tick < 18; tick++) {
    game.tick++
    frame(1, true)
  }
  const guard = rigs.map(r => r.arrowTip!.y)
  expect(guard[1]).toBeGreaterThan(idle[1])
  expect(guard[1] - guard[2]).toBeGreaterThan(0.1)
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

it.each(['archer', 'assassin'] as const)('sends the final %s joints to the lamp after wrist and elbow IK', role => {
  const { game, rigs, player, parts, frame } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(10, role), { x: 28, z: 28, role, yaw: -.34 })
  const legs = vi.spyOn(Limbs.prototype, 'leg')
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  const hood = vi.spyOn(parts.hood, 'add')
  if (role === 'archer') Object.assign(player, { charging: true, charge: MAX_CHARGE })
  else rigs[0].slash(game.time, 1)
  game.tick += 4
  const posed = new Map<number, Vector3>()
  frame(1, false, (id, slot, p) => {
    expect(id).toBe(0)
    expect(posed.has(slot)).toBe(false)
    posed.set(slot, new Vector3(p.x, p.y, p.z))
  })
  expect(posed.size).toBe(15)
  expect(posed.get(0)).toEqual(hood.mock.calls[0][0])
  expect(posed.get(1)!.y).toBeGreaterThan(posed.get(2)!.y + .31)
  for (let i = 0; i < 2; i++) {
    for (const j of [0, 1, 2] as const) {
      expect(posed.get(3 + 2 * j + i)).toEqual(legs.mock.calls[i][2 + j])
      expect(posed.get(9 + 2 * j + i)).toEqual(arms.mock.calls[i][2 + j])
    }
  }
})

it.each([
  { role: 'archer', xp: 10, yaw: 0, jump: 8 },
  { role: 'archer', xp: 110, yaw: Math.PI / 4, jump: 1 },
  { role: 'assassin', xp: 10, yaw: 0, jump: 20 },
  { role: 'assassin', xp: 110, yaw: -Math.PI / 2, jump: 8 },
] as const)('plants a real $role boot on stone from jump $jump at $xp XP, without a floor step', ({role,xp,yaw,jump}) => {
  const { game, rigs, player, motion, frame, mesh, camera } = arena(true)
  // The rear-heel case is viewed in third person on film. A live player
  // pressed against the door would see only the near weapon.
  vi.spyOn(camera, 'weaponMix', 'get').mockReturnValue(0)
  const wall = CELL * 16
  game.maze.walls.fill(0)
  for (let row = 0; row < SIZE; row++) game.maze.walls[row * SIZE + 16] = 1
  for (const rival of game.actors.slice(1)) die(rival, 0)
  game.crystals.length = game.orbs.length = 0
  Object.assign(player, statsFor(xp, role), {role, yaw, pitch: -.12, invulnerable: 3})
  Object.assign(player, {x: wall - 1.83 - player.radius, z: 33.75})
  const rig = rigs[0] = new StickmanRig(player, game.maze)
  const legs = vi.spyOn(Limbs.prototype, 'leg'), arms = vi.spyOn(Limbs.prototype, 'arm')
  const boots = vi.spyOn(mesh('archer leather').geometry!, 'updateVerticesDataDirectly')
  const s = player.scale
  let contacts = 0, hem = 0, flight = 0
  for (let tick = 0; tick <= jump + 13; tick++) {
    motion.save()
    game.step({
      yaw, pitch: -.12, draw: false, release: false, jump: tick === jump, evade: tick === 0,
      move: {x: Number(tick < jump), z: Number(tick === jump)},
    })
    const saved = {...player}
    const event = game.events.find(e => e.type === 'kick' && e.actor === 0)
    const depth = event?.hit && yaw === 0 ? gateContact(0, event.hit.y)!.depth : 0
    if (event) {
      if (yaw === 0) expect(depth).toBeGreaterThan(.09)
      rig.wallKick(event, game.time, depth)
      contacts++
    }
    legs.mockClear()
    arms.mockClear()
    boots.mockClear()
    frame()
    expect(player).toEqual(saved)
    if (!contacts) continue
    expect(rig.boots.every(b => !b.grounded && !b.landed)).toBe(true)
    for (const [, , hip, knee, ankle] of legs.mock.calls) {
      expect(Vector3.Distance(hip, knee) / s).toBeCloseTo(.445, 5)
      expect(Vector3.Distance(knee, ankle) / s).toBeCloseTo(.429, 5)
      expect(knee.x).toBeLessThan(wall - .097 * s)
    }
    for (const [, , shoulder, elbow, , , , , , wrist] of arms.mock.calls) {
      expect(Vector3.Distance(shoulder, elbow) / s).toBeCloseTo(.328, 5)
      expect(Vector3.Distance(elbow, wrist!) / s).toBeCloseTo(.342, 5)
    }
    if (event) {
      const p = boots.mock.calls.find(([key]) => key === 'position')![1] as Float32Array
      let gap = Infinity, offset = Infinity
      for (let i = 0; i < p.length; i += 3) {
        const local = Math.hypot(p[i+1]-event.hit!.y, p[i+2]-event.hit!.z) / s
        if (local > .23) continue
        gap = Math.min(gap, (wall-depth-p[i]) / s)
        offset = Math.min(offset, Math.hypot((wall-depth-p[i]) / s, local))
      }
      expect(gap).toBeGreaterThan(-.00001)
      expect(gap).toBeLessThan(.009)
      expect(offset).toBeLessThan(.032)
      expect(player.y).toBeGreaterThan(.1)
      if (jump === 1) expect(event.y!).toBeGreaterThan(.5)
      if (yaw === 0) {
        const rear = legs.mock.calls[1]
        expect(Vector3.Up().applyRotationQuaternion(rear[5]).x).toBeLessThan(-.98)
        expect(legs.mock.calls[0][4].z - rear[4].z).toBeGreaterThan(.19 * s)
      }
    }
    if (yaw !== 0 || tick > jump + 9) continue
    // The two strips of golden braid used to cut across the front
    // thigh when the free knee folded up. Check the uploaded vertices.
    const cloth = mesh('riding coat').getVerticesData('position')!
    for (let i = 0; i < 2; i++) {
      const [, , hip, knee] = legs.mock.calls[i]
      const axis = knee.subtract(hip)
      for (let col = 0; col < 25; col++) {
        const point = Vector3.FromArray(cloth, 3 * (i * 375 + 13 * 25 + col)).subtract(hip)
        const f = Vector3.Dot(point, axis) / axis.lengthSquared()
        if (f < .15 || f > 1 || point.y > -.05 * s) continue
        expect(point.subtract(axis.scale(f)).length() / s).toBeGreaterThan(.091)
        hem++
      }
    }
    flight++
  }
  expect(contacts).toBe(1)
  if (yaw === 0) {
    expect(hem).toBeGreaterThan(12)
    expect(flight).toBeGreaterThan(7)
  }
})

it.each([false, true])('keeps the lower horn and string off the folded knee during a wall turn (loaded %s)', draw => {
  const { game, rigs, player, motion, frame, parts } = arena(true)
  const wall = CELL * 16
  game.maze.walls.fill(0)
  for (let row = 0; row < SIZE; row++) game.maze.walls[row * SIZE + 16] = 1
  for (const rival of game.actors.slice(1)) die(rival, 0)
  game.crystals.length = game.orbs.length = 0
  Object.assign(player, { x: 69.75, z: 33.75, yaw: 0, pitch: -.12 })
  const rig = rigs[0] = new StickmanRig(player, game.maze)
  const legs = vi.spyOn(Limbs.prototype, 'leg')
  const strings = vi.spyOn(parts.fletching, 'link')
  const limbs = vi.spyOn(parts.recurve, 'add')
  const wood = parts.recurve.mesh.getVerticesData('position')!
  let since = -1
  let tested = 0, closest = Infinity
  const check = (p: Vector3) => {
    for (const [, , hip, knee, ankle] of legs.mock.calls) {
      for (const [a, b] of [[hip,knee], [knee,ankle]]) {
        const axis = b.subtract(a), offset = p.subtract(a)
        const f = Math.max(0, Math.min(1, Vector3.Dot(offset, axis) / axis.lengthSquared()))
        closest = Math.min(closest, offset.subtract(axis.scale(f)).length())
      }
    }
  }
  for (let t = -42; t < 20; t++) {
    motion.save()
    game.step({
      yaw: 0, pitch: -.12, draw, release: false, evade: t === 0, jump: t === 8,
      move: { x: Number(t >= 0 && t < 8), z: Number(t === 8) },
    })
    const e = game.events.find(e => e.type === 'kick' && e.actor === 0)
    if (e) {
      since = game.tick
      rig.wallKick(e, game.time, gateContact(0, e.hit!.y)!.depth)
    }
    limbs.mockClear()
    legs.mockClear()
    strings.mockClear()
    frame()
    if (since < 0) continue
    expect(legs.mock.calls).toHaveLength(2)
    expect(limbs.mock.calls).toHaveLength(2)
    expect(Vector3.Distance(rig.arrowTip!, rig.arrowNock!)).toBeCloseTo(.95, 6)
    // Check the submitted recurve skin, independent of the physical
    // clearance estimate used by the pose solver.
    const [root, x, y, z, , q] = limbs.mock.calls[0]
    for (let i = 0; i < wood.length; i += 3) {
      const p = new Vector3(x * wood[i], y * wood[i+1], z * wood[i+2])
        .applyRotationQuaternionInPlace(q!).addInPlaceFromFloats(root.x, root.y, root.z)
      expect(p.x).toBeLessThan(wall)
      check(p)
    }
    for (const [a,b] of strings.mock.calls) {
      const p = new Vector3(a.x,a.y,a.z), q = new Vector3(b.x,b.y,b.z)
      if (Vector3.Distance(p,q) < .3) continue
      for (let i = 0; i <= 32; i++) check(Vector3.Lerp(p,q,i/32))
      tested++
    }
  }
  expect(tested).toBeGreaterThan(16)
  expect(closest).toBeGreaterThan(.09)
})

it('keeps the scarf behind the cheek, string and arrow through a loaded wall jump and release', () => {
  const { game, player, rigs, parts, motion, slot, frame } = arena(true, 42)
  const rig = rigs[0] = new StickmanRig(player, game.maze)
  const neck = vi.spyOn(parts.neck, 'add')
  const hood = vi.spyOn(parts.hood, 'add')
  const yarn = vi.spyOn(parts.fletching, 'link')
  let clear = Infinity, inset = Infinity, fired = 0
  for (let tick = 1; tick <= 124; tick++) {
    motion.save()
    game.step({
      move: { x: Number(tick >= 90 && tick < 98), z: Number(tick === 98) },
      yaw: 0, pitch: -.15, draw: tick >= 30 && tick <= 105, release: tick === 105,
      jump: tick === 98, evade: tick === 90,
    })
    for (const e of game.events) if (e.actor === 0) {
      if (e.type === 'kick') rig.wallKick(e, game.time, gateContact(0, e.hit!.y)!.depth)
      if (e.type === 'shot') { rig.shot = game.time; fired = tick }
    }
    yarn.mockClear()
    neck.mockClear()
    hood.mockClear()
    frame()
    if (tick < 89) continue
    const cloth = slot('scarf tails',0)
    const head = hood.mock.calls[0][0]
    const [p, x, y, z, , turn] = neck.mock.calls.at(-1)!
    const inverse = turn!.conjugate()
    let anchored = 0
    // Project from the same side as the slow-motion tracking shot.
    // The loose ends used to cross the hood and sail over the eyes.
    for (let k = 0; k < cloth.length; k += 3) {
      if (cloth[k] < head.x - .06)
        clear = Math.min(clear, Math.hypot(cloth[k+1] - head.y - .012, cloth[k+2] - head.z - .061))
      if (k < 90) {
        const at = new Vector3(cloth[k]-p.x, cloth[k+1]-p.y, cloth[k+2]-p.z).applyRotationQuaternionInPlace(inverse)
        if (Math.hypot(at.x/x, at.z/z) < .15 && Math.abs(at.y/y) < .051) anchored++
      }
    }
    expect(anchored).toBeGreaterThan(5)
    if (fired) continue
    const distance = (a: Vector3, b: Vector3) => {
      const axis = b.subtract(a), length = axis.lengthSquared()
      if (length < .25 ** 2) return
      for (let k = 0; k < cloth.length; k += 3) {
        const x = cloth[k]-a.x, y = cloth[k+1]-a.y, z = cloth[k+2]-a.z
        const t = Math.min(1, Math.max(0, (x*axis.x + y*axis.y + z*axis.z) / length))
        inset = Math.min(inset, (x - t*axis.x) ** 2 + (y - t*axis.y) ** 2 + (z - t*axis.z) ** 2)
      }
    }
    distance(rig.arrowNock!, rig.arrowTip!)
    for (const [p,q] of yarn.mock.calls)
      distance(new Vector3(p.x,p.y,p.z), new Vector3(q.x,q.y,q.z))
  }
  expect(fired).toBe(105)
  expect(clear).toBeGreaterThan(.12)
  expect(Math.sqrt(inset)).toBeGreaterThan(.035)
})

it('changes the next cut after a resisted strike while keeping the same contact clock', () => {
  const { game, rigs, player, frame } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(10, 'assassin'), { x: 28, z: 28, role: 'assassin', yaw: 0 })
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  const trace = (resistance: number) => {
    const rig = rigs[0] = new StickmanRig(player, game.maze)
    game.tick = 0
    rig.slash(0, -1, resistance)
    const points: Vector3[] = []
    for (; game.tick < 31; game.tick++) {
      if (game.tick === 15) rig.slash(game.time, 1)
      arms.mockClear()
      frame()
      const [, , , , hand, direction] = arms.mock.calls[1]
      points.push(hand.add(direction.scale(.45)))
    }
    return points
  }
  const free = trace(0), resisted = trace(1)
  expect(Vector3.Distance(free[15], resisted[15])).toBeLessThan(.001)
  expect(Vector3.Distance(free[20], resisted[20])).toBeGreaterThan(.032)
  expect(Vector3.Distance(free[30], resisted[30])).toBeLessThan(.001)
  expect(trace(1)).toEqual(resisted)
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
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  const blades = parts.blade.mesh.getVertexBuffer('world0')!.getData() as Float32Array
  const glints = parts.glints.mesh.getVertexBuffer('world0')!.getData() as Float32Array
  for (const side of [-1, 1] as const) {
    player.z = wall - (side === 1 ? player.radius : 3)
    rigs[0].slash(game.time, side, 1)
    for (let i = 0; i < 18; i++) {
      player.cooldown = Math.max(0, ASSASSIN_COOLDOWN - i * STEP)
      grip.mockClear()
      arms.mockClear()
      frame()
      expect(grip).toHaveBeenCalledTimes(2)
      for (const [, , shoulder, elbow, , , , , , wrist] of arms.mock.calls) {
        expect(Vector3.Distance(shoulder, elbow)).toBeCloseTo(.328, 5)
        expect(Vector3.Distance(elbow, wrist!)).toBeCloseTo(.342, 5)
      }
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

it.each(['face', 'inside', 'outside'] as const)('cradles a loaded arrow against a stone %s without a snap or a short shaft', shape => {
  const { game, player, rigs, frame, motion, parts } = arena(true)
  const walls = game.maze.walls
  walls.fill(0)
  const tile = 4, wall = tile * CELL
  if (shape === 'outside') walls[tile * SIZE + tile] = 1
  else for (let i = 0; i < SIZE; i++) {
    walls[tile * SIZE + i] = 1
    if (shape === 'inside') walls[tile + i * SIZE] = 1
  }
  const links = vi.spyOn(parts.fletching, 'link')
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  let samples = 0
  for (const xp of [10, 110]) for (const pull of [0, MAX_CHARGE]) {
    Object.assign(player, statsFor(xp), { charging: !!pull, charge: pull, invulnerable: 3,
      yaw: 0, pitch: pull ? .37 : -.15 })
    player.x = shape === 'face' ? 24 : wall - player.radius - .002
    player.z = wall - player.radius - .002
    rigs[0] = new StickmanRig(player, game.maze)
    const s = player.scale
    const depth = (p: { x:number; z:number }) => {
      const axis = shape === 'face' ? p.z : shape === 'inside' ? Math.max(p.x, p.z) : Math.min(p.x, p.z)
      return (wall - axis) / s
    }
    let last: Vector3 | undefined
    for (let i = -18; i < 39; i++) {
      motion.save()
      player.yaw = Math.max(i, 0) * .046
      game.tick++
      links.mockClear()
      arms.mockClear()
      frame()
      if (i < 0 || !arms.mock.calls.length) continue
      const nock = arms.mock.calls[1][4]
      const tip = rigs[0].arrowTip!
      expect(depth(tip)).toBeGreaterThan(.01)
      expect(Vector3.Distance(nock, tip)).toBeCloseTo(.95 * s, 5)
      for (const [, , , elbow, hand] of arms.mock.calls) {
        expect(depth(elbow)).toBeGreaterThan(.065)
        expect(depth(hand)).toBeGreaterThan(.042)
      }
      for (const [p,q] of links.mock.calls) expect(Math.min(depth(p), depth(q))).toBeGreaterThan(.01)
      const axis = tip.subtract(nock).normalize()
      if (last) expect(Vector3.Dot(last, axis)).toBeGreaterThan(.75)
      last = axis
      samples++
    }
  }
  expect(samples).toBeGreaterThan(64)
})

it('blends windup into contact continuously and checks the striking wrist on impact only', () => {
  let prev = bladeStroke(0, 1)
  for (let ms = 1; ms <= 280; ms++) {
    const sample = bladeStroke(ms / 1000, 1)
    for (const key of ['wind', 'arc', 'recoil', 'brace', 'lift', 'recover'] as const) {
      expect(Math.abs(sample[key] - prev[key])).toBeLessThan(0.061)
    }
    prev = sample
  }
  expect(bladeStroke(0.069).cut).toBeCloseTo(0.5)
  expect(bladeStroke(0.084).recoil).toBe(0)
  expect(bladeStroke(0.084, 0.58).recoil).toBeCloseTo(0.58)
  expect(bladeStroke(0.084, 1).recoil).toBe(1)
  expect(bladeStroke(0.15, 1).recoil).toBe(0)
  for (const contact of [0.025, 0.069, 0.113]) {
    expect(bladeStroke(contact - 0.001, 1, contact).recoil).toBe(0)
    expect(bladeStroke(contact + 0.026, 1, contact).recoil).toBeCloseTo(1)
    expect(bladeStroke(contact + 0.09, 1, contact).recoil).toBe(0)
  }
  expect(bladeStroke(0.11).recover).toBe(0)
  expect(bladeStroke(0.163).recover).toBe(1)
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

it('lowers the pelvis instead of stretching a planted shin during a sideways stop', () => {
  const { game, player, frame, motion } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(110), { x: 30, z: 30, yaw: 0, invulnerable: 3 })
  const legs = vi.spyOn(Limbs.prototype, 'leg')
  for (let i = 0; i < 180; i++) {
    motion.save()
    game.tick++
    const angle = Math.floor(i / 24) * Math.PI / 4
    const speed = i % 41 > 31 ? 0 : player.speed * BOOST
    player.yaw = Math.floor(i / 15) * 2
    player.vx = Math.sin(angle) * speed
    player.vz = Math.cos(angle) * speed
    player.x += player.vx * STEP
    player.z += player.vz * STEP
    legs.mockClear()
    frame((i % 4 + 1) / 4)
    for (const [, , hip, knee, ankle] of legs.mock.calls) {
      expect(Vector3.Distance(hip, knee)).toBeCloseTo(0.445 * player.scale, 4)
      expect(Vector3.Distance(knee, ankle)).toBeCloseTo(0.429 * player.scale, 4)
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
  const gather: number[] = []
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
      if (w > .13 && w < .15) gather.push(Math.hypot(positions[3*i], positions[3*i+1]))
      if (w <= 0.002) cuffVerts++
      if (w >= 0.999) shoulderVerts++
      maxSides.add(Math.round(uvs[i * 2] * 26))
    }
  }
  expect(sleeveVerts).toBe(2 * 27 * 27)
  expect(cuffVerts).toBe(2 * 27)
  expect(shoulderVerts).toBe(2 * 27)
  expect(maxSides.size).toBe(27)
  expect(Math.max(...gather) - Math.min(...gather)).toBeGreaterThan(.009)
  expect(gloves[0]).toBeGreaterThan(10000)
  expect(gloves[0]).toBe(gloves[1])
  expect(minClearance).toBeGreaterThan(.019)
  expect(minClearance).toBeLessThan(.025)
  expect(mesh.getIndices()!.every(index => index < mesh.getTotalVertices())).toBe(true)

  Object.assign(player, statsFor(LEVELS[0], 'assassin'), { role: 'assassin', claw: true })
  daggers.render(player, game.time, 1)
  const rest = mesh.material!.serialize().vectors3
  expect(rest.gripL[2] - rest.gripR[2]).toBeGreaterThan(.14)
  expect(rest.gripR[1] - rest.gripL[1]).toBeGreaterThan(.05)
  daggers.slash(game.time, 1)
  daggers.render(player, game.time + 0.08, 1)
  const { matrices, vectors3, floats } = mesh.material!.serialize()
  expect(matrices.poseL.every(Number.isFinite)).toBe(true)
  expect(matrices.poseR.every(Number.isFinite)).toBe(true)
  expect(vectors3.gripL.every(Number.isFinite)).toBe(true)
  expect(vectors3.gripR.every(Number.isFinite)).toBe(true)
  expect(floats.claw).toBe(1)
  expect(floats.slashGlow).toBeGreaterThan(0)
  expect(vectors3.gripL[2]).toBeLessThan(rest.gripL[2] - .08)
  daggers.render(player, game.time + ASSASSIN_COOLDOWN, 1)
  expect(mesh.material!.serialize().vectors3.gripL[2]).toBeCloseTo(rest.gripL[2])
  daggers.dispose()
})

it('keeps dagger bevels sharp and prevents the UV seam from crossing a facet', () => {
  const { scene } = arena(true)
  const daggers = new ViewDaggers(scene, { moon: Vector3.Up() } as Lighting)
  const mesh = scene.getMeshByName('first person daggers')!
  const part = mesh.getVerticesData('partInfo')!
  const uv = mesh.getVerticesData('uv')!
  const vertices = mesh.getVerticesData('position')!
  const normals = mesh.getVerticesData('normal')!
  const indices = mesh.getIndices()!
  const edges = new Map<string, Vector3>()
  let facets = 0, sharp = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    if (part[a * 4] !== 3) continue
    const u = [uv[2 * a], uv[2 * b], uv[2 * c]]
    expect(Math.max(...u) - Math.min(...u)).toBeLessThanOrEqual(0.25)
    facets++
  }
  for (let i = 0; i < mesh.getTotalVertices(); i++) {
    if (part[i * 4] !== 3 || uv[i * 2] % 1 !== 0) continue
    const key = part[i * 4 + 1] + '/' + vertices.slice(i * 3, i * 3 + 3).join()
    const n = Vector3.FromArray(normals, i * 3)
    const other = edges.get(key)
    if (other) {
      expect(Vector3.Dot(n, other)).toBeLessThan(-0.5)
      sharp++
    } else edges.set(key, n)
  }
  expect(facets).toBeGreaterThan(0)
  expect(sharp).toBeGreaterThan(0)
  expect(sharp).toBe(edges.size)
  daggers.dispose()
})

it('transfers a grazing arrow along its flight and carries the reaction through a second hit', () => {
  const { game, player, rigs, frame } = arena(true)
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0, pitch: .1 })
  const { x, z } = player
  const before = { ...player }
  const rig = rigs[0]
  const hurt = {
    type: 'hurt' as const, actor: 0, x, z, value: 2, charged: true,
    hit: { x: x + .36, y: 1.52, z: z - .16 }, incoming: { x: 0, y: -1, z: 38 },
  }
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  rig.impact(game.time, hurt)
  game.tick += 3
  frame()
  expect(rig.carry.depth).toBeGreaterThan(1.15)
  expect(rig.carry.lateral).toBeCloseTo(0)
  // A right-shoulder hit pushes that shoulder farther forward than the left.
  expect(arms.mock.calls[1][2].z - arms.mock.calls[0][2].z).toBeGreaterThan(.08)
  const last = rig.carry.depth
  rig.impact(game.time, { ...hurt, incoming: { x: 22, y: 0, z: 0 } })
  frame()
  expect(rig.carry.depth).toBeCloseTo(last)
  game.tick += 3
  frame()
  expect(rig.carry.lateral).toBeGreaterThan(1.15)
  game.tick += 10
  frame()
  expect(rig.carry.lateral).toBeLessThan(0)
  game.tick += 6
  frame()
  expect(rig.carry.lateral).toBe(0)
  expect(player).toEqual(before)
})

it.each([-1, 1])('catches a fatal hit on the falling side (%i) before dissolving', side => {
  const { game, player, rigs, frame, parts } = arena(true)
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0, pitch: 0 })
  const { x, z } = player
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  const legs = vi.spyOn(Limbs.prototype, 'leg')
  frame()
  const bow = parts.recurve.mesh.getVertexBuffer('world0')!.getData() as Float32Array
  die(player, game.time)
  rigs[0].impact(game.time, {
    type: 'hurt', actor: 0, x, z, value: 1, lethal: true,
    hit: { x: x - side * .4, y: 1.2, z }, incoming: { x: side * 33, y: 0, z: 0 },
  })
  const lead = side > 0 ? 1 : 0
  const heights: number[] = []
  for (let i = 1; i <= 34; i++) {
    game.tick++
    advanceTimers(player)
    arms.mockClear()
    legs.mockClear()
    frame()
    const hand = arms.mock.calls[lead][4]
    expect(rigs[0].arrowTip).toBeUndefined()
    if (i <= 32) {
      expect(parts.recurve.mesh.thinInstanceCount).toBe(2)
      for (const offset of [0, 16]) {
        expect(bow[offset + 13] + bow[offset + 5]).toBeGreaterThan(.02)
        if (i >= 24) expect(bow[offset + 13]).toBeLessThan(.07)
      }
    }
    heights.push(legs.mock.calls[lead][2].y)
    expect(hand.y).toBeGreaterThan(.06)
    if (i === 24) expect(parts.shadows.mesh.thinInstanceCount).toBeGreaterThan(5)
    if (i === 25) {
      expect(hand.y).toBeLessThan(.15)
      expect(arms.mock.calls[1 - lead][4].y).toBeGreaterThan(hand.y + .12)
      expect(legs.mock.calls[lead][4].z).toBeGreaterThan(z + .2)
    }
  }
  expect(parts.recurve.mesh.isEnabled()).toBe(false)
  expect(heights[0]).toBeGreaterThan(.84)
  expect(heights[24]).toBeLessThan(.31)
  expect(heights[33]).toBeGreaterThan(heights[24] + .015)
})

it('snaps a full draw more firmly than a tap and restores the near bow on cooldown', () => {
  const { player, mesh, weapon: bow } = arena(true)
  const weapon = mesh('first person recurve')
  const sample = (charge: number, t: number) => {
    Object.assign(player, { charging: true, charge, cooldown: 0 })
    bow.render(player, t, 1)
    Object.assign(player, { charging: false, charge: 0, cooldown: COOLDOWN })
    bow.render(player, t + STEP, 1)
    player.cooldown = COOLDOWN - .096
    bow.render(player, t + STEP + .096, 1)
    const peak = weapon.material!.serialize().floats.recoil
    player.cooldown = 0
    bow.render(player, t + STEP + COOLDOWN, 1)
    const { floats } = weapon.material!.serialize()
    expect(floats.recoil).toBe(0)
    expect(floats.loaded).toBe(1)
    expect(floats.pull).toBe(0)
    return peak
  }
  const tap = sample(.05, 1)
  expect(tap).toBeGreaterThan(.5)
  expect(sample(MAX_CHARGE, 2)).toBeGreaterThan(tap + .25)
  bow.dispose()
})

it('projects the fallen recurve on clear stone, clips the full strip at a wall and leaves no residue', () => {
  const { game, parts } = arena(true)
  const shadows = vi.spyOn(parts.shadows, 'add')
  const wall = CELL * 4
  game.maze.walls.fill(0)
  for (let x = 0; x < SIZE; x++) game.maze.walls[4 * SIZE + x] = 1
  const along = new Vector3(.6, 0, .8)
  const facing = new Vector3(-.8, 0, .6)
  const grip = new Vector3(12, .036, wall - 2)
  const sample = (height: number, age: number) => {
    shadows.mockClear()
    grip.y = height
    bowContact(parts, grip, along, facing, 1, age, game.maze)
    return shadows.mock.calls
  }
  expect(sample(.6, .23)).toHaveLength(0)
  const flat = sample(.036, .395)
  expect(flat).toHaveLength(5)
  const area = flat.reduce((sum, [, w, , l]) => sum + w*l, 0)
  expect(sample(.068, .43).reduce((sum, [, w, , l]) => sum + w*l, 0)).toBeLessThan(area)
  expect(sample(.036, .48)).toHaveLength(0)
  grip.z = wall - .49
  const clipped = sample(.036, .395)
  expect(clipped.length).toBeGreaterThanOrEqual(3)
  expect(clipped.reduce((sum, [, w, , l]) => sum + w*l, 0)).toBeLessThan(area)
  for (const [center, width, , length, , rotation] of clipped) {
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const corner = new Vector3(x * width / 2, 0, z * length / 2)
      corner.applyRotationQuaternionInPlace(rotation!)
      expect(center.z + corner.z).toBeLessThanOrEqual(wall + 1e-6)
    }
  }
})

it('keeps four individual glove pads around each dagger after tightening the grip', () => {
  const { scene } = arena(true)
  const daggers = new ViewDaggers(scene, { moon: Vector3.Up() } as Lighting)
  const mesh = scene.getMeshByName('first person daggers')!
  const p = mesh.getVerticesData('position')!
  const info = mesh.getVerticesData('partInfo')!
  const idx = mesh.getIndices()!
  const points = Array.from({ length: mesh.getTotalVertices() }, (_, i) => Vector3.FromArray(p, i * 3))
  for (const side of [-1, 1]) {
    const ray = new Ray(new Vector3(-side * .031, -.12, .004), Vector3.Up())
    const depths: number[] = []
    for (let i = 0; i < idx.length; i += 3) {
      const first = idx[i] * 4
      if (Math.abs(info[first] - 1.22) > .001 || info[first + 1] !== side) continue
      const hit = ray.intersectsTriangle(points[idx[i]], points[idx[i+1]], points[idx[i+2]])
      if (hit) depths.push(hit.distance)
    }
    depths.sort((a,b) => a - b)
    expect(depths).toHaveLength(8)
    for (let n = 0; n < 8; n += 2) expect(depths[n+1] - depths[n]).toBeGreaterThan(.008)
    for (let n = 1; n < 7; n += 2) {
      const gap = depths[n+1] - depths[n]
      expect(gap).toBeGreaterThan(.0005)
      expect(gap).toBeLessThan(.0035)
    }
    expect(depths[4] - depths[3]).toBeLessThan(depths[2] - depths[1])
  }
  daggers.dispose()
})

it('does not rebuild all three limb streams for a chase oscillating across eight metres', () => {
  const { game, frame, mesh } = arena()
  const [player, other] = game.actors
  game.maze.walls.fill(0)
  Object.assign(player, { x: 30, z: 30, yaw: 0 })
  Object.assign(other, { x: 30, z: 37.9 })
  frame()
  const streams = ['archer brass', 'archer leather', 'archer cloth'].map(name => mesh(name))
  const updates = streams.map(m => vi.spyOn(m, 'updateIndices'))
  const near = streams.map(m => m.subMeshes[0].indexCount)
  for (const z of [38.1, 37.9, 38.15, 37.8, 38.5]) {
    other.z = z
    frame()
    expect(streams.map(m => m.subMeshes[0].indexCount)).toEqual(near)
  }
  for (const update of updates) expect(update).not.toHaveBeenCalled()
  other.z = 38.7
  frame()
  for (const [i, m] of streams.entries()) expect(m.subMeshes[0].indexCount).toBeLessThan(near[i])
  other.z = 38.1
  frame()
  for (const update of updates) expect(update).toHaveBeenCalledTimes(1)
  other.z = 37.9
  frame()
  for (const update of updates) expect(update).toHaveBeenCalledTimes(2)
  expect(streams.map(m => m.subMeshes[0].indexCount)).toEqual(near)
})

it('seats each arrow beyond the leather winding through different carries and draw pitches', () => {
  const { game, parts, frame } = arena()
  game.maze.walls.fill(0)
  const wood = vi.spyOn(parts.timber, 'link')
  const leather = vi.spyOn(parts.hide, 'link')
  for (const pull of [0, .5, 1]) {
    for (const a of game.actors) {
      Object.assign(a, { x: 14 + a.id * 3, z: 24, yaw: .8 * a.id, pitch: (a.id - 3) * .05,
        charging: pull > 0, charge: MAX_CHARGE * pull })
    }
    wood.mockClear()
    leather.mockClear()
    game.tick++
    frame()
    const shafts = wood.mock.calls.filter(([p,q]) => Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z) > .8)
    const grips = leather.mock.calls.filter(([, , , color]) => color === 0x391d16)
    expect(grips).toHaveLength(8)
    expect(shafts).toHaveLength(8)
    for (const [i, [a, b]] of shafts.entries()) {
      const [from, to] = grips[i]
      const direction = new Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize()
      const up = new Vector3(to.x - from.x, to.y - from.y, to.z - from.z).normalize()
      const delta = new Vector3(a.x - (from.x + to.x) / 2, a.y - (from.y + to.y) / 2, a.z - (from.z + to.z) / 2)
      const clearance = Vector3.Dot(delta, Vector3.Cross(up, direction))
      expect(clearance).toBeGreaterThan(.024 + .007)
      expect(clearance).toBeLessThan(.035)
      expect(Vector3.Dot(direction, up)).toBeCloseTo(0, 5)
      expect(Vector3.Dot(delta, up)).toBeCloseTo(.067, 5)
    }
  }
})

// Use the actual submitted hood, veil and boot surfaces, not the hidden
// lining sphere or the simulation height, to measure the neutral figure.
it.each(['archer', 'assassin'] as const)('keeps adult proportions on the standing %s', role => {
  const { game, parts, player, frame, mesh } = arena(true)
  Object.assign(player, center(game.maze.plazas[0]), statsFor(10, role), {
    role, yaw: 0, pitch: 0, invulnerable: 3,
  })
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  const legs = vi.spyOn(Limbs.prototype, 'leg')
  const gear = vi.spyOn(mesh('archer leather').geometry!, 'updateVerticesDataDirectly')
  frame()
  let low = Infinity, high = -Infinity, floor = Infinity
  const leather = gear.mock.calls.find(([name]) => name === 'position')![1] as Float32Array
  for (let j = 1; j < leather.length; j += 3) floor = Math.min(floor, leather[j])
  for (const batch of [parts.hood, parts.veil]) {
    const frame = batch.mesh.thinInstanceGetWorldMatrices()[0]
    const points = batch.mesh.getVerticesData('position')!
    for (let i = 0; i < points.length; i += 3) {
      const p = Vector3.TransformCoordinates(Vector3.FromArray(points, i), frame)
      low = Math.min(low, p.y)
      high = Math.max(high, p.y)
    }
  }
  const eye = Vector3.TransformCoordinates(new Vector3(.035, .0066, .105),
    parts.gaze.mesh.thinInstanceGetWorldMatrices()[0])
  const heads = (high - floor) / (high - low)
  expect(heads).toBeGreaterThanOrEqual(7.5)
  expect(heads).toBeLessThanOrEqual(8)
  expect(high).toBeLessThanOrEqual(player.height)
  expect(high).toBeGreaterThan(player.height - .03)
  expect(eye.y).toBeGreaterThan(1.68)
  expect(eye.y).toBeLessThan(1.74)
  expect(arms.mock.calls[0][2].y).toBeCloseTo(1.5, 1)
  expect(legs.mock.calls[0][2].y).toBeCloseTo(.94, 1)
})

it('clears the scarf, face and hood throughout steep and level draws', () => {
  const { game, parts, player, frame, motion } = arena(true)
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0, pitch: 0, invulnerable: 3 })
  const shafts = vi.spyOn(parts.timber, 'link')
  const strings = vi.spyOn(parts.fletching, 'link')
  frame()
  const layers = [parts.veil, parts.neck, parts.hood, parts.gaze].map(({ mesh }) => {
    const matrix = mesh.getVertexBuffer('world0')!.getData() as Float32Array
    const vertices = mesh.getVerticesData('position')!
    const points = Array.from({ length: vertices.length / 3 }, (_, i) => Vector3.FromArray(vertices, i * 3))
    return { mesh, matrix, points, indices: mesh.getIndices()! }
  })
  for (const xp of [10, 110]) for (const deg of [-40, -6, 10, 25]) {
    Object.assign(player, statsFor(xp), { pitch: deg * Math.PI / 180, charging: true })
    for (let tick = 1; tick <= 42; tick++) {
      player.charge = Math.min(MAX_CHARGE, tick * STEP)
      motion.save()
      game.tick++
      shafts.mockClear()
      strings.mockClear()
      frame()
      if (tick % 7) continue
      // Ignore the tiny serving and wrapped sections around the horns.
      const exposed = [
        ...shafts.mock.calls.filter(([p, q]) => Math.hypot(q.x-p.x, q.y-p.y, q.z-p.z) > .8 * player.scale),
        ...strings.mock.calls.filter(([p, q]) => Math.hypot(q.x-p.x, q.y-p.y, q.z-p.z) > .29 * player.scale),
      ]
      expect(exposed).toHaveLength(3)
      for (const [p, q] of exposed) {
        const origin = new Vector3(p.x, p.y, p.z)
        const dir = new Vector3(q.x, q.y, q.z).subtract(origin)
        const length = dir.length()
        const axis = new Ray(origin, dir.normalize(), length)
        for (const { mesh, matrix, points, indices } of layers) {
          const local = Ray.Transform(axis, Matrix.FromArray(matrix).invert())
          for (let i = 0; i < indices.length; i += 3) {
            const c = local.intersectsTriangle(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]])
            if (c && c.distance >= 0 && c.distance <= local.length)
              throw Error('Bow contact with ' + mesh.name + ' at ' + deg + ' degrees and tick ' + tick)
          }
        }
      }
    }
  }
})

it.each([10, 110])('keeps the hook on the actual string through a jumping step and release at %i XP', xp => {
  const { game, player, parts, frame, motion, rigs, mesh } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(xp), { x: 43, z: 43, yaw: 0, pitch: -.15, invulnerable: 3 })
  const shaft = vi.spyOn(parts.timber, 'link')
  const serving = vi.spyOn(parts.fletching, 'link')
  const arms = vi.spyOn(Limbs.prototype, 'arm')
  const plates = vi.spyOn(parts.pauldron, 'add')
  const upload = vi.spyOn(mesh('archer leather').geometry!, 'updateVerticesDataDirectly')
  const s = player.scale
  let previous: Vector3 | undefined
  for (let i = -3; i < 90; i++) {
    motion.save()
    if (i === 4) player.vy = jumpSpeed
    airborne(player)
    player.stepYaw = -Math.PI / 2
    player.stepCooldown = i < 16 ? 0 : stepCooldown - (i - 16) * STEP
    player.vx = -strideAt(i - 16) / STEP
    player.x += player.vx * STEP
    player.charging = i >= 4 && i < 67
    player.charge = player.charging ? Math.min(MAX_CHARGE, (i - 3) * STEP) : 0
    player.cooldown = i < 67 ? 0 : Math.max(0, COOLDOWN - (i - 67) * STEP)
    game.tick++
    if (i === 67) rigs[0].shot = game.time
    shaft.mockClear()
    serving.mockClear()
    arms.mockClear()
    plates.mockClear()
    upload.mockClear()
    frame()
    expect(arms.mock.calls).toHaveLength(2)
    for (const [, side, shoulder, elbow, , , , , , wrist] of arms.mock.calls) {
      expect(Vector3.Distance(shoulder, elbow) / s).toBeCloseTo(.328, 5)
      expect(Vector3.Distance(elbow, wrist!) / s).toBeCloseTo(.342, 5)
      const cap = plates.mock.calls[side === -1 ? 0 : 1]
      const opening = Vector3.Down().applyRotationQuaternion(cap[5]!)
      expect(Vector3.Dot(opening, elbow.subtract(shoulder).normalize())).toBeGreaterThan(.98)
    }
    const [, , , , hand, up] = arms.mock.calls[1]
    const relative = hand.subtract(arms.mock.calls[0][4])
    if (i === 67) expect(Vector3.Distance(previous!, relative)).toBeLessThan(.004 * s)
    previous = relative
    if (player.cooldown > 0) continue
    const arrow = shaft.mock.calls.find(([p,q]) => Math.hypot(q.x-p.x, q.y-p.y, q.z-p.z) > .86 * s)!
    const nock = new Vector3(arrow[0].x, arrow[0].y, arrow[0].z)
    expect(Vector3.Distance(hand, nock)).toBeLessThan(.0001)
    if (![0, 20, 34, 49, 59].includes(i)) continue
    // Compare the uploaded gloves with the actual two free sections of
    // serving. The three loaded pads lie at different heights and depths.
    const fingers = [Infinity, Infinity, Infinity]
    const data = upload.mock.calls.find(([name]) => name === 'position')![1] as Float32Array
    for (const [p, q] of serving.mock.calls) {
      const axis = new Vector3(q.x - p.x, q.y - p.y, q.z - p.z)
      if (axis.length() < .3 * s) continue
      axis.normalize()
      for (let k = 0; k < data.length; k += 3) {
        const x = data[k] - nock.x, y = data[k+1] - nock.y, z = data[k+2] - nock.z
        const square = x*x + y*y + z*z
        if (square > (.08*s) ** 2) continue
        const h = (x*up.x + y*up.y + z*up.z) / s
        const d = x*axis.x + y*axis.y + z*axis.z
        if (d < 0 || Math.abs(h) < .011 || h > .027 || h < -.044) continue
        const digit = h > 0 ? 0 : h > -.026 ? 1 : 2
        fingers[digit] = Math.min(fingers[digit], Math.sqrt(Math.max(0, square - d*d)) / s)
      }
    }
    expect(Math.max(...fingers)).toBeLessThan(.004)
  }
})

it('keeps an arrow nocked when a charged impact interrupts the draw without a shot', () => {
  const { game, player, frame, rigs, motion } = arena(true)
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0, pitch: -.08 })
  for (let i = 0; i < 45; i++) {
    motion.save()
    player.charging = true
    player.charge = Math.min(MAX_CHARGE, player.charge + STEP)
    game.tick++
    frame()
  }
  Object.assign(player, { charging: false, charge: 0, cooldown: .19, stagger: STEP * 11 })
  for (let i = 0; i < 14; i++) {
    motion.save()
    game.tick++
    const untouched = { ...player }
    frame()
    expect(player).toEqual(untouched)
    expect(rigs[0].carry.shotTime).toBe(-1)
    expect(rigs[0].arrowTip).toBeDefined()
    advanceTimers(player)
  }
})

it.each([55, 80, 110])('transfers a high release from the visible tip without a backwards frame at %i XP', xp => {
  const { game, player, frame, rigs, motion, camera } = arena(true)
  game.maze.walls.fill(0)
  Object.assign(player, statsFor(xp), { x: 42, z: 42, yaw: 0, pitch: -.15, invulnerable: 3,
    charging: true, charge: MAX_CHARGE })
  for (let i = -25; i < 25; i++) {
    motion.save()
    if (i === 0) player.vy = jumpSpeed
    airborne(player)
    game.tick++
    frame()
  }
  const tip = rigs[0].arrowTip!
  const start = muzzle(player)
  expect(Math.abs(tip.y - start.y)).toBeLessThan(.072)
  const shot = game.sight(player, MAX_CHARGE, camera.camera.position)
  const { velocity: v } = shot
  const axis = new Vector3(v.x, v.y, v.z).normalize()
  let last = -Infinity
  for (let tick = 1; tick <= 6; tick++) {
    const t = tick * STEP
    const arrow = {
      x: start.x + t * v.x, z: start.z + t * v.z,
      y: start.y + t * v.y - GRAVITY * t * t / 2,
      velocity: { ...v, y: v.y - GRAVITY * t }, age: t, damage: 2, owner: 0, id: 17,
    }
    for (let n = 0; n < 8; n++) {
      const p = displayArrow(arrow, n / 8, game.maze, tip)
      const shown = new Vector3(p.x, p.y, p.z)
      if (tick === 1 && !n) expect(Vector3.Distance(shown, tip)).toBeLessThan(.0001)
      const projected = Vector3.Dot(shown, axis)
      expect(projected).toBeGreaterThan(last)
      last = projected
    }
    if (tick === 6) expect(displayArrow(arrow, 1, game.maze, tip)).toEqual(arrow)
  }
})

it('keeps the loose scarf out of the quiver and spare shafts through a moving draw', () => {
  const { game, parts, player, frame, motion, slot } = arena(true)
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0, pitch: -.09, invulnerable: 3 })
  const shafts = vi.spyOn(parts.timber, 'link')
  const tube = vi.spyOn(parts.quiver, 'link')
  frame()
  for (const pace of [0, 1]) for (let tick = 1; tick <= 80; tick++) {
    motion.save()
    player.charging = tick < 47
    player.charge = player.charging ? Math.min(MAX_CHARGE, Math.max(0, tick - 5) * STEP) : 0
    player.vz = player.speed * pace
    game.tick++
    shafts.mockClear()
    tube.mockClear()
    frame()
    if (tick % 4) continue
    const cloth = slot('scarf tails', 0)
    const clearance = ([p, q]: Parameters<typeof parts.timber.link>) => {
      const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z
      const inv = 1 / (dx * dx + dy * dy + dz * dz)
      let closest = Infinity
      for (let i = 0; i < cloth.length; i += 3) {
        const x = cloth[i] - p.x, y = cloth[i + 1] - p.y, z = cloth[i + 2] - p.z
        const f = Math.max(0, Math.min(1, (dx * x + dy * y + dz * z) * inv))
        closest = Math.min(closest, (x - dx * f) ** 2 + (y - dy * f) ** 2 + (z - dz * f) ** 2)
      }
      return Math.sqrt(closest) / player.scale
    }
    expect(clearance(tube.mock.calls[0])).toBeGreaterThan(.09)
    const bundle = shafts.mock.calls.filter(([p, q]) => {
      const length = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) / player.scale
      return length > .12 && length < .6
    })
    expect(bundle).toHaveLength(5)
    for (const segment of bundle) expect(clearance(segment)).toBeGreaterThan(.022)
  }
})

it.each([false, true])('streams the scarf behind a lateral burst without snaring the shafts or the sight (draw %s)', draw => {
  const { game, player, parts, frame, motion, slot, camera } = arena(true)
  const shafts = vi.spyOn(parts.timber, 'link')
  const tube = vi.spyOn(parts.quiver, 'link')
  game.maze.walls.fill(0)
  Object.assign(player, { x: 43, z: 43, yaw: 0, pitch: -.15, charging: draw, charge: draw ? MAX_CHARGE : 0 })
  const minimum = (cloth: ArrayLike<number>, [p,q]: Parameters<typeof parts.timber.link>) => {
    const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z
    const inv = 1 / (dx * dx + dy * dy + dz * dz)
    let gap = Infinity
    for (let i = 0; i < cloth.length; i += 3) {
      const x = cloth[i] - p.x, y = cloth[i+1] - p.y, z = cloth[i+2] - p.z
      const f = Math.max(0, Math.min(1, (x*dx + y*dy + z*dz) * inv))
      gap = Math.min(gap, (x-dx*f) ** 2 + (y-dy*f) ** 2 + (z-dz*f) ** 2)
    }
    return Math.sqrt(gap)
  }
  for (const side of [-1,1]) for (let i = -24; i < stepTicks + 30; i++) {
    motion.save()
    player.stepYaw = side * Math.PI / 2
    player.stepCooldown = i < 0 ? 0 : stepCooldown - STEP * i
    player.vx = side * strideAt(i) / STEP
    player.x += player.vx * STEP
    game.tick++
    shafts.mockClear()
    tube.mockClear()
    frame()
    if (i < 0) continue
    const cloth = slot('scarf tails', 0)
    if (i === stepTicks - 3) {
      // Mid-column on the broad panel, just above the split end.
      const trail = cloth[3 * (24 * 30 + 7)] - cloth[3 * 7]
      expect(trail * side).toBeLessThan(-.11)
    }
    expect(minimum(cloth, tube.mock.calls[0])).toBeGreaterThan(.09)
    for (const segment of shafts.mock.calls) {
      const [p,q] = segment
      if (Math.hypot(p.x-q.x, p.y-q.y, p.z-q.z) > .12)
        expect(minimum(cloth, segment)).toBeGreaterThan(.022)
    }
    const eye = camera.camera.position
    const ray = eye.add(new Vector3(0, Math.sin(player.pitch), Math.cos(player.pitch)).scale(10))
    expect(minimum(cloth, [eye, ray, 0, 0])).toBeGreaterThan(.06)
  }
})

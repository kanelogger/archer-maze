import { afterEach, expect, it, vi } from 'vitest'
import { Ray } from '@babylonjs/core/Culling/ray'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Matrix, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { CELL, MAX_CHARGE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { statsFor } from '../core/progression'
import { atelier } from '../scene/Atelier'
import { Coattails } from '../scene/Coattails'
import { Spine } from '../scene/Doublet'
import type { Lighting } from '../scene/Lighting'
import { Limbs } from '../scene/Limbs'
import { Scarf } from '../scene/Scarf'
import { StickmanRig } from '../scene/StickmanRig'

let engine: NullEngine
afterEach(() => {
  vi.restoreAllMocks()
  engine.dispose()
})

function wardrobe() {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const game = new GameSimulation(933)
  const material = new StandardMaterial('unlit', scene)
  const light = { surface: () => material, cast() {} } as unknown as Lighting
  const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
  const coat = new Coattails(scene, light, glow)
  return { scene, game, light, glow, coat }
}

it('preserves moving hems through a slow frame without rescanning garment bounds', () => {
  const { scene, game, coat, light } = wardrobe()
  const scarf = new Scarf(scene, light, game)
  const garments = ['riding coat', 'tailored torso', 'scarf tails'].map((name) => scene.getMeshByName(name)!)
  const uploads = garments.map((mesh) => vi.spyOn(mesh, 'updateVerticesData'))
  const steps = [0, STEP, 1 / 120, 1 / 48, 1 / 30, 0.097]
  let time = 0
  for (const [frame, dt] of steps.entries()) {
    coat.begin()
    time += dt
    for (const a of game.actors) {
      const s = 1 + (a.id % 3) * 0.25
      a.yaw = frame * 0.19 + a.id
      a.vx = Math.sin(a.yaw) * a.speed
      a.vz = Math.cos(a.yaw) * a.speed
      const { x, z } = a
      const pose = new Spine(new V(x, s, z), new V(x, 1.48 * s, z), s, a.yaw, a.yaw + 0.13, 0.08)
      const knees = [new V(x - 0.1 * s, 0.55 * s, z), new V(x + 0.1 * s, 0.55 * s, z)]
      scarf.update(a, pose.at(0, 0.55, -0.04), 0xc32148, dt, true, s)
      coat.doublet.skin(a.id, pose, 0.02, 0.19, 0.02)
      coat.drape(a, pose.at(0, 0.072, 0.01), knees, s, 0.14, time, dt, game.maze)
    }
    scarf.flush()
    coat.flush()
  }
  for (const [i, mesh] of garments.entries()) {
    expect(mesh.alwaysSelectAsActiveMesh && mesh.doNotSyncBoundingInfo && !mesh.isPickable).toBe(true)
    const positions = uploads[i].mock.calls.filter(([kind]) => kind === 'position')
    expect(positions).toHaveLength(steps.length)
    expect(positions.some(([, , updateExtents]) => updateExtents)).toBe(false)
  }
  // Free corner of the right panel for the player, hunter and scout,
  // sampled from the unbatched spring calculation.
  const positions = garments[0].getVerticesData('position')!
  const stride = positions.length / game.actors.length
  for (const [id, height] of [[0, 0.63950932], [1, 1.06194437], [6, 0.54971039]]) {
    expect(positions[(id + 1) * stride - 2]).toBeCloseTo(height, 6)
  }
})

it('changes the actual shoulder span and coat hem by role while keeping combat capsules identical', () => {
  const { scene, game, coat } = wardrobe()
  const pose = new Spine(new V(0, 1, 0), new V(0, 1.48, 0), 1, 0, 0, 0)
  const belt = pose.at(0, 0.072, 0.01)
  const knees = [new V(-0.1, 0.55, 0), new V(0.1, 0.55, 0)]
  coat.begin()
  for (const a of game.actors) {
    a.yaw = 0
    coat.doublet.skin(a.id, pose, 0, 0, 0)
    coat.drape(a, belt, knees, 1, 0, 0, 0)
  }
  coat.flush()
  function span(name: string, axis: number, id: number) {
    const pos = scene.getMeshByName(name)!.getVerticesData('position')!
    const n = pos.length / game.actors.length
    const projected = pos.slice(id * n, (id + 1) * n).filter((_, i) => i % 3 === axis)
    return Math.max(...projected) - Math.min(...projected)
  }
  for (const hunter of [1, 2])
    for (const scout of [6, 7]) {
      expect(span('tailored torso', 0, hunter) - span('tailored torso', 0, scout)).toBeGreaterThan(0.078)
      expect(span('riding coat', 1, scout) - span('riding coat', 1, hunter)).toBeGreaterThan(0.11)
      expect(game.actors[hunter].radius).toBe(game.actors[scout].radius)
      expect(game.actors[hunter].height).toBe(game.actors[scout].height)
    }
})

it('pinches the sleeve under the second guard and folds only the inside of a bending arm', () => {
  const { scene, game, light, glow } = wardrobe()
  const limbs = new Limbs(scene, light, glow, game)
  const mesh = scene.getMeshByName('archer cloth')!
  const count = scene.meshes.length
  const sample = (id: number, angle: number, guarded: boolean) => {
    const a = game.actors[id]
    Object.assign(a, { x: game.actors[0].x, z: game.actors[0].z, yaw: 0 })
    const hand = new V(0.041, -0.342 * Math.cos(angle), 0.342 * Math.sin(angle) + 0.025)
    limbs.begin()
    limbs.arm(a, -1, new V(0, 0.328, 0), V.Zero(), hand, V.Up(), 1, guarded)
    limbs.flush()
    return {
      points: mesh.getVerticesData('position')!.slice(),
      dye: mesh.getVerticesData('color')!.slice(),
      triangles: mesh.subMeshes[0].indexCount,
    }
  }
  const free = sample(1, 0, false)
  const rest = sample(1, 0, true)
  const flex = sample(1, 1.95, true)
  const blue = sample(2, 0, true)
  expect(scene.meshes).toHaveLength(count)
  expect(free.triangles).toBe(rest.triangles)
  expect(flex.triangles).toBe(rest.triangles)
  expect(blue.dye[1]).toBeGreaterThan(rest.dye[1])
  expect(sample(1, 0, true).dye).toEqual(rest.dye)
  let compressed = 0, inner = 0, outer = 0
  for (let i = 0; i < rest.points.length; i += 3) {
    const x = rest.points[i], y = rest.points[i + 1], z = rest.points[i + 2]
    if (y > 0.18 && y < 0.21) {
      const loose = Math.hypot(free.points[i], free.points[i + 2])
      if (loose - Math.hypot(x, z) > 0.005) compressed++
    }
    // Above the elbow blend only cloth displacement moves these points.
    if (y < 0.114 || y > 0.16) continue
    const movement = Math.hypot(flex.points[i] - x, flex.points[i + 2] - z)
    if (z > 0.04) inner = Math.max(inner, movement)
    if (z < -0.04) outer = Math.max(outer, movement)
  }
  expect(compressed).toBeGreaterThan(10)
  expect(inner).toBeGreaterThan(0.002)
  expect(outer).toBeLessThan(0.0005)
})

it('keeps a continuous leather cinch against the quiver through full draws and turns at a corner', () => {
  const { scene, game, coat, light, glow } = wardrobe()
  vi.spyOn(engine, 'createCanvas').mockReturnValue({
    getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
  } as unknown as ReturnType<NullEngine['createCanvas']>)
  const parts = atelier(scene, light, glow)
  const scarf = new Scarf(scene, light, game)
  const meshCount = scene.meshes.length
  const limbs = new Limbs(scene, light, glow, game)
  expect(scene.meshes.length - meshCount).toBe(3)
  const harness = vi.spyOn(limbs, 'harness')
  const plates = vi.spyOn(parts.pauldron, 'add')
  const buffers = vi.spyOn(parts.quiver.mesh, 'thinInstanceSetBuffer')
  const leather = scene.getMeshByName('archer leather')!
  const coatMesh = scene.getMeshByName('riding coat')!
  for (const [id, xp] of [
    [0, 0],
    [1, 55],
    [6, 110],
  ]) {
    const a = game.actors[id]
    Object.assign(a, statsFor(xp), { invulnerable: 3 })
    a.x = a.z = CELL + a.radius
    const rig = new StickmanRig(a, game.maze)
    for (let tick = 0; tick < 36; tick++) {
      a.yaw = (Math.PI * tick) / 18
      a.vx = Math.sin(2 * a.yaw) * a.speed
      a.vz = Math.cos(2 * a.yaw) * a.speed
      a.charging = tick >= 4 && tick < 29
      a.charge = a.charging ? Math.min(MAX_CHARGE, (tick - 4) * 0.05) : 0
      if (tick === 29) rig.shot = tick * STEP
      if (tick === 13) rig.hurt = tick * STEP
      rig.step()
      coat.begin()
      limbs.begin()
      plates.mockClear()
      rig.render(parts, tick * STEP, STEP, 2, scarf, limbs, coat, a, 1, 0)
      limbs.flush()
      coat.flush()
      for (const batch of Object.values(parts)) batch.flush()
      const tube = parts.quiver.mesh
      // The thinInstanceGetWorldMatrices cache is stale after directly
      // uploading instance buffers. Read the current transform stream.
      const matrices = buffers.mock.calls.find(([key]) => key === 'matrix')![1]!
      const frame = Matrix.FromArray(matrices, (tube.thinInstanceCount - 1) * 16)
      const center = frame.getTranslation()
      const { rivets, buckle } = harness.mock.results.at(-1)!.value
      const surface = V.Lerp(rivets[0], rivets[1], 0.5)
      expect(V.Distance(buckle[0], buckle[1]) / a.scale).toBeCloseTo(0.064, 2)
      expect(V.Distance(center, surface) / a.scale).toBeCloseTo(0.102, 2)
      // Verify the contact in the submitted vertex stream, including front
      // face orientation. Only the sling can cover this part of the barrel.
      const p = leather.getVerticesData('position')!
      const normal = leather.getVerticesData('normal')!
      const outer = surface.subtract(center).normalize()
      let covered = 0
      for (let k = 0; k < p.length; k += 3) {
        if (Math.abs(p[k] - surface.x) > 0.023 * a.scale) continue
        const point = V.FromArray(p, k)
        if (V.Distance(point, surface) > 0.023 * a.scale) continue
        if (V.Dot(outer, V.FromArray(normal, k)) > 0.8) covered++
      }
      expect(covered).toBeGreaterThan(2)
      if (tick === 0 || tick === 15 || tick === 29) {
        // Find the receiving shoulder by the last sling anchor. Test the
        // uploaded cut edge against the actual shell, not the actor capsule.
        const end = harness.mock.calls.at(-1)![1].at(-1)!
        const nearest = plates.mock.calls
          .map(([p, x, y, z, , q]) => Matrix.Compose(new V(x, y, z), q!, new V(p.x, p.y, p.z)))
          .sort((a, b) => V.Distance(a.getTranslation(), end) - V.Distance(b.getTranslation(), end))[0]
          .invert()
        const mesh = parts.pauldron.mesh
        const vertices = mesh.getVerticesData('position')!
        const indices = mesh.getIndices()!
        const uv = leather.getVerticesData('uv')!
        let edge = 0
        for (let i = 0; i < p.length / 3; i++) {
          if (uv[2 * i + 1] !== 2) continue
          const vertex = V.FromArray(p, 3 * i)
          if (V.Distance(vertex, end) > 0.035 * a.scale) continue
          const point = V.TransformCoordinates(vertex, nearest)
          const ray = new Ray(point, V.Up())
          let depth = Infinity
          for (let k = 0; k < indices.length; k += 3) {
            const hit = ray.intersectsTriangle(
              V.FromArray(vertices, indices[k] * 3),
              V.FromArray(vertices, indices[k + 1] * 3),
              V.FromArray(vertices, indices[k + 2] * 3),
            )
            if (hit && hit.distance >= 0) depth = Math.min(depth, hit.distance)
          }
          expect(depth).toBeGreaterThan(0.002)
          expect(depth).toBeLessThan(0.11)
          edge++
        }
        expect(edge).toBe(19)
      }
      for (let i = 0; i < tube.thinInstanceCount; i++) {
        const matrix = Matrix.FromArray(matrices, i * 16)
        const vertices = tube.getVerticesData('position')!
        for (let k = 0; k < vertices.length; k += 3) {
          const v = V.TransformCoordinates(V.FromArray(vertices, k), matrix)
          if (v.x < CELL || v.z < CELL) throw Error('Quiver through wall')
        }
      }
      const cloth = coatMesh.getVerticesData('position')!
      const n = cloth.length / game.actors.length
      for (let k = n * id; k < n * (id + 1); k += 3) {
        if (cloth[k] < CELL || cloth[k + 2] < CELL) throw Error('Coat through wall')
      }
    }
  }
  expect(scene.meshes.length - meshCount).toBe(3)
})

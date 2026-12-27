import { afterEach, expect, it, vi } from 'vitest'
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
  const buffers = vi.spyOn(parts.quiver.mesh, 'thinInstanceSetBuffer')
  const leather = scene.getMeshByName('archer leather')!
  const coatMesh = scene.getMeshByName('riding coat')!
  for (const [id, xp] of [
    [0, 0],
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

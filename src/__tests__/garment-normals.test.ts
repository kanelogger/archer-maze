import { expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Scene } from '@babylonjs/core/scene'
import { CELL, MAX_CHARGE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { statsFor } from '../core/progression'
import { atelier } from '../scene/Atelier'
import { Coattails } from '../scene/Coattails'
import * as cloth from '../scene/GarmentNormals'
import type { Lighting } from '../scene/Lighting'
import { Limbs } from '../scene/Limbs'
import { Scarf } from '../scene/Scarf'
import { StickmanRig } from '../scene/StickmanRig'

it('checks triangle boundaries before converting to 16-bit indices', () => {
  expect(cloth.garmentIndices(65535, [0, 1, 65534])[2]).toBe(65534)
  expect(() => cloth.garmentIndices(65536, [0, 1, 65535])).toThrow(RangeError)
  expect(() => cloth.garmentIndices(3, [1, 2])).toThrow(RangeError)
  for (const invalid of [-1, 1.25, 3, 65536, NaN]) {
    expect(() => cloth.garmentIndices(3, [0, 1, invalid])).toThrow(RangeError)
  }
})

it('preserves the exact normals and visible triangle order for all 256 garment masks', () => {
  const engine = new NullEngine()
  try {
    const mesh = new Mesh('eight patches', new Scene(engine))
    const active = new Uint8Array(8)
    const points = new Float32Array(8 * 4 * 3)
    const reference = new Float32Array(points.length)
    const normals = new Float32Array(points.length)
    const triangles = new Uint16Array(8 * 6)
    for (let i = 0; i < 8; i++) {
      const k = i * 4
      triangles.set([k, k + 1, k + 2, k + 2, k + 1, k + 3], i * 6)
    }
    const stream = new cloth.GarmentSlices(triangles, active.length)
    const data = Object.assign(new VertexData(), { positions: points, indices: stream.draw, normals })
    data.applyToMesh(mesh, true)
    const writes = vi.spyOn(mesh, 'updateIndices')
    for (let mask = 0; mask < 256; mask++) {
      points.fill(0)
      const visible: number[] = []
      for (let i = 0; i < active.length; i++) {
        active[i] = (mask >> i) & 1
        if (!active[i]) continue
        points.set([0, 1, i, 1, 1, i, 0, 0, i + .2, 1, 0, i - .1], i * 12)
        visible.push(...triangles.subarray(i * 6, i * 6 + 6))
      }
      cloth.garmentNormals(points, triangles, reference)
      cloth.garmentNormals(points, triangles, normals, active)
      stream.sync(mesh, active)
      stream.sync(mesh, active)
      expect(mesh.isEnabled()).toBe(!!mask)
      expect(mesh.subMeshes[0].indexCount).toBe(visible.length)
      expect(Array.from(mesh.getIndices()!).slice(0, visible.length)).toEqual(visible)
      expect(normals.every((value, i) => value === reference[i])).toBe(true)
    }
    // Empty and repeated sets need no upload. Every nonempty set changes once.
    expect(writes).toHaveBeenCalledTimes(255)
  } finally {
    vi.restoreAllMocks()
    engine.dispose()
  }
})

const compute = cloth.garmentNormals
function verify(positions: Float32Array, indices: Uint16Array, normals: Float32Array) {
  const reference = new Float32Array(positions.length)
  VertexData.ComputeNormals(positions, indices, reference)
  compute(positions, indices, normals)
  expect(normals.length).toBe(reference.length)
  for (let i = 0; i < reference.length; i++) {
    if (!Object.is(normals[i], reference[i])) {
      throw Error(`Normal component ${i}: ${normals[i]} differs from Babylon's ${reference[i]}`)
    }
  }
}

it('preserves equal face weighting and clears collapsed triangles inside a shared buffer', () => {
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 31])
  const indices = cloth.garmentIndices(4, [0, 1, 2, 2, 1, 3, 0, 2, 2])
  const output = new Float32Array(positions.length + 2).fill(5)
  const normals = output.subarray(1, -1)
  verify(positions, indices, normals)
  positions.fill(0)
  verify(positions, indices, normals)
  expect(output[0]).toBe(5)
  expect(output.at(-1)).toBe(5)
})

it('matches Babylon component for component across all four garments in motion', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    vi.spyOn(engine, 'createCanvas').mockReturnValue({
      getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
    } as unknown as ReturnType<NullEngine['createCanvas']>)
    const game = new GameSimulation(227)
    const material = new StandardMaterial('unlit', scene)
    const light = { surface: () => material, cast() {} } as unknown as Lighting
    const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
    const parts = atelier(scene, light, glow)
    const coat = new Coattails(scene, light, glow)
    const limbs = new Limbs(scene, light, glow, game)
    const scarf = new Scarf(scene, light, game)
    const rigs = game.actors.map((a) => {
      Object.assign(a, statsFor(a.id ? 55 : 110), { invulnerable: 3 })
      if (!a.id) a.x = a.z = CELL + a.radius
      return new StickmanRig(a, game.maze)
    })
    const checked = vi.spyOn(cloth, 'garmentNormals').mockImplementation(verify)
    const frames = 8
    for (let frame = 0; frame < frames; frame++) {
      game.tick++
      coat.begin()
      limbs.begin()
      for (const a of game.actors) {
        a.yaw += Math.PI / 4
        a.vx = a.speed * Math.sin(a.yaw)
        a.vz = a.speed * Math.cos(a.yaw)
        a.charging = frame < 6
        a.charge = a.charging ? (MAX_CHARGE * frame) / 5 : 0
        const rig = rigs[a.id]
        rig.step()
        rig.render(parts, game.time, STEP, 2, scarf, limbs, coat, a, 1, 0)
      }
      scarf.flush()
      coat.flush()
      limbs.flush()
      for (const batch of Object.values(parts)) batch.flush()
    }
    // One scarf and one sling per actor, plus the two shared coat meshes.
    expect(checked).toHaveBeenCalledTimes(frames * (game.actors.length * 2 + 2))
  } finally {
    vi.restoreAllMocks()
    engine.dispose()
  }
})

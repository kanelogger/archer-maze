import { afterEach, expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Matrix, Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Ray } from '@babylonjs/core/Culling/ray'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Scene } from '@babylonjs/core/scene'
import { CELL, MAX_CHARGE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { statsFor } from '../core/progression'
import { atelier } from '../scene/Atelier'
import { drawCowl } from '../scene/Cowl'
import { Coattails } from '../scene/Coattails'
import { Limbs } from '../scene/Limbs'
import type { Lighting } from '../scene/Lighting'
import { Scarf } from '../scene/Scarf'
import { StickmanRig } from '../scene/StickmanRig'

let engine: NullEngine
afterEach(() => {
  vi.restoreAllMocks()
  engine.dispose()
})

function setup() {
  engine = new NullEngine()
  vi.spyOn(engine, 'createCanvas').mockReturnValue({
    getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
  } as unknown as ReturnType<NullEngine['createCanvas']>)
  const scene = new Scene(engine)
  const material = new StandardMaterial('unlit', scene)
  const light = { surface: () => material, cast() {} } as unknown as Lighting
  const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
  const game = new GameSimulation(227)
  const parts = atelier(scene, light, glow)
  return { scene, light, glow, game, parts }
}

it('has a raised lip and real recessed lining below all five shaft sockets', () => {
  const { parts } = setup()
  const tube = parts.quiver.mesh
  const indices = tube.getIndices()!
  const p = tube.getVerticesData('position')!
  const vertices = Array.from({ length: tube.getTotalVertices() }, (_, i) => V.FromArray(p, i * 3))
  const depth = (r: number, a: number) => {
    const ray = new Ray(new V(r * Math.sin(a), 1, r * Math.cos(a)), V.Down())
    let closest = Infinity
    for (let i = 0; i < indices.length; i += 3) {
      const hit = ray.intersectsTriangle(
        vertices[indices[i]],
        vertices[indices[i + 1]],
        vertices[indices[i + 2]],
      )
      if (hit) closest = Math.min(closest, hit.distance)
    }
    return closest
  }
  for (let i = 0; i < 12; i++) {
    const angle = 0.105 + (Math.PI * i) / 6
    expect(depth(0.51, angle)).toBeCloseTo(0.5, 3)
    expect(depth(0.36, angle)).toBeCloseTo(0.62, 3)
  }
})

it('seats each feathered arrow independently inside the rim through a corner turn and a full draw', () => {
  const { scene, light, glow, game, parts } = setup()
  const coat = new Coattails(scene, light, glow),
    limbs = new Limbs(scene, light, glow, game)
  const scarf = new Scarf(scene, light, game)
  const tube = vi.spyOn(parts.quiver, 'link')
  const wood = vi.spyOn(parts.timber, 'link')
  const flights = vi.spyOn(parts.plumes, 'add')
  const a = game.actors[0]
  const rig = new StickmanRig(a, game.maze)
  for (const xp of [10, 110]) {
    Object.assign(a, statsFor(xp), { invulnerable: 3, charging: true })
    a.x = a.z = CELL + a.radius
    const s = a.scale
    for (let tick = 0; tick < 32; tick++) {
      a.yaw = (2 * Math.PI * tick) / 32
      a.pitch = 0.25 * Math.sin(a.yaw)
      a.vx = Math.sin(a.yaw) * a.speed
      a.vz = Math.cos(a.yaw) * a.speed
      a.charge = Math.min(MAX_CHARGE, tick * 0.064)
      if (tick === 13) rig.hurt = tick * STEP
      rig.step()
      coat.begin()
      limbs.begin()
      tube.mockClear()
      wood.mockClear()
      flights.mockClear()
      rig.render(parts, tick * STEP, STEP, 3, scarf, limbs, coat, a, 1, 0)
      const [from, to] = tube.mock.calls[0]
      const lip = new V(to.x, to.y, to.z)
      const axis = lip.subtract(new V(from.x, from.y, from.z)).normalize()
      // Exclude the short forked nocks and the full-length loaded arrow.
      const shafts = wood.mock.calls.filter(([a, b]) => {
        const span = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / s
        return span > 0.14 && span < 0.5
      })
      expect(shafts).toHaveLength(5)
      const exits: V[] = [],
        plumes: V[] = []
      for (const [i, [base, end]] of shafts.entries()) {
        const origin = new V(base.x, base.y, base.z),
          direction = new V(end.x, end.y, end.z).subtract(origin)
        const t = V.Dot(lip.subtract(origin), axis) / V.Dot(direction, axis)
        expect(t).toBeGreaterThan(0)
        expect(t).toBeLessThan(1)
        const anchor = origin.add(direction.scale(t))
        expect(V.Distance(anchor, lip) / s).toBeLessThan(0.065)
        for (const other of exits) expect(V.Distance(other, anchor) / s).toBeGreaterThan(0.03)
        exits.push(anchor)
        const [position, radius, length, , tint, rotation] = flights.mock.calls[i]
        const mid = new V(position.x, position.y, position.z)
        const local = V.Up().applyRotationQuaternionInPlace(rotation!)
        expect(V.Dot(local, direction.normalize())).toBeCloseTo(1, 5)
        expect(V.Cross(local, mid.subtract(origin)).length()).toBeLessThan(1e-5)
        expect(V.Dot(mid.subtract(anchor), local)).toBeGreaterThan(length / 2)
        expect(Math.min(mid.x, mid.z)).toBeGreaterThan(CELL + radius)
        expect(tint).not.toBe(0xffffff)
        for (const other of plumes) expect(V.Distance(other, mid) / s).toBeGreaterThan(0.036)
        plumes.push(mid)
      }
      for (const batch of Object.values(parts)) batch.flush()
    }
  }
})

it('distinguishes headwear silhouettes with the existing instanced meshes', () => {
  const { game, parts, scene } = setup()
  const profiles = new Set<string>()
  const inputs = Object.values(parts).map((b) => ({
    batch: b,
    buffers: vi.spyOn(b.mesh, 'thinInstanceSetBuffer'),
  }))
  for (const a of game.actors) {
    const bounds = [Infinity, -Infinity, -Infinity]
    drawCowl(parts, a, V.Zero(), Quaternion.Identity(), 1, 0xffffff, 0xf4deb3)
    for (const { batch, buffers } of inputs) {
      batch.flush()
      if (!batch.mesh.isEnabled()) continue
      const points = batch.mesh.getVerticesData('position')!
      // Read the uploaded stream as the same hardware batch changes owner.
      const data = buffers.mock.calls.find(([kind]) => kind === 'matrix')![1]!
      for (let j = 0; j < batch.mesh.thinInstanceCount; j++) {
        const m = Matrix.FromArray(data, j * 16)
        for (let i = 0; i < points.length; i += 3) {
          const { x, y } = V.TransformCoordinates(V.FromArray(points, i), m)
          bounds[0] = Math.min(bounds[0], x)
          bounds[1] = Math.max(bounds[1], x)
          bounds[2] = Math.max(bounds[2], y)
        }
      }
    }
    profiles.add(bounds.map((v) => Math.round(v / 0.025)).join('/'))
  }
  expect(profiles.size).toBeGreaterThanOrEqual(6)
  expect(scene.meshes.filter(m => m === parts.hat.mesh)).toHaveLength(1)
  expect(scene.meshes.filter(m=>m===parts.point.mesh)).toHaveLength(1)
  expect(scene.meshes).toHaveLength(22)
})

it('keeps vane roots inside the shafts and the fine cut edges facing consistently', () => {
  const { parts } = setup()
  const mesh = parts.plumes.mesh,
    vertices = mesh.getVerticesData('position')!,
    indices = mesh.getIndices()!
  const radius = (i: number) => Math.hypot(vertices[3 * i], vertices[3 * i + 2])
  const roots = [0, 0, 0]
  for (let i = 0; i < mesh.getTotalVertices(); i++) {
    if (radius(i) * 0.0172 > 0.0094 / 2) continue
    const angle = Math.atan2(vertices[3 * i], vertices[3 * i + 2])
    roots[(Math.round((angle * 1.5) / Math.PI) + 3) % 3]++
  }
  for (const n of roots) expect(n).toBeGreaterThan(16)
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2]
    const z = vertices[a * 3 + 1],
      r = radius(a)
    const area = (vertices[b * 3 + 1] - z) * (radius(c) - r) - (vertices[c * 3 + 1] - z) * (radius(b) - r)
    if (!(area > 0)) throw Error('Folded vane face ' + i / 3)
  }
})

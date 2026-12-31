import { afterEach, expect, it, vi } from 'vitest'
import { Ray } from '@babylonjs/core/Culling/ray'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Matrix, Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { CELL, MAX_CHARGE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { waveDelay, waveDuration, waveHeight, waveRadius } from '../core/BellWave'
import { bellPressure, bellWind } from '../scene/BellWind'
import { cell } from '../core/maze'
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

it('applies a passing pressure front at the height of each cloth fold, then releases it', () => {
  const { game } = wardrobe()
  const { chimes } = game
  chimes.last[0] = 120
  const centre = chimes.centres[0]
  const at = { x: centre.x + .5 * waveRadius, z: centre.z }
  const start = 120 * STEP + waveDelay
  expect(bellWind(game, at, start - STEP)).toBeUndefined()
  const first = bellWind(game, at, start + .5 * waveDuration + .04)!
  expect(bellPressure(first, at, 0)).toBeCloseTo(1)
  expect(bellPressure(first, at, .5 * waveHeight)).toBe(0)
  const next = bellWind(game, at, start + Math.SQRT1_2 * waveDuration + .04)!
  expect(bellPressure(next, at, .5 * waveHeight)).toBeCloseTo(1)
  expect(bellPressure(next, at, 0)).toBeLessThan(0)
  expect(bellPressure(next, at, waveHeight + .1)).toBe(0)
  expect(bellWind(game, at, start + waveDuration + .3)).toBeUndefined()
  game.maze.walls[cell(at)] = 1
  expect(bellWind(game, at, start + .5 * waveDuration + .04)).toBeUndefined()
})

it('lifts the free cloth as the bell passes while leaving the knot and the actor fixed', () => {
  const { scene, game, light } = wardrobe()
  const scarf = new Scarf(scene, light, game)
  const a = game.actors[0]
  const centre = game.chimes.centres[0]
  Object.assign(a, { x: centre.x + 2, z: centre.z, yaw: 0 })
  const state = { ...a }
  const root = new V(a.x - .1, 1.52, a.z - .1)
  const body = { hip: new V(a.x, .95, a.z), chest: new V(a.x, 1.45, a.z),
    head: new V(a.x, 1.68, a.z) }
  const simulate = (bell: boolean) => {
    game.chimes.last[0] = bell ? 0 : -100000
    scarf.resetFilm()
    const samples: number[][] = []
    for (let step = 32; step < 120; step++) {
      game.tick = step
      const wave = scarf.front(a, game.time)
      scarf.update(a, root, 0xc32148, STEP, true, 1, 0, { ...body, wave })
      scarf.flush()
      const p = scarf.mesh.getVerticesData('position')!
      samples.push([p[1], p[(24 * 30 + 7) * 3 + 1]])
    }
    return samples
  }
  const idle = simulate(false), wave = simulate(true)
  expect(wave.map(([height]) => height)).toEqual(idle.map(([height]) => height))
  expect(wave.slice(0, 18)).toEqual(idle.slice(0, 18))
  expect(Math.max(...wave.map((p, i) => p[1] - idle[i][1]))).toBeGreaterThan(.053)
  expect(a).toEqual(state)
})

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

it.each([1, 14])('eases the little finger first while keeping the bow grip clear at %i m', range => {
  const { scene, game, light, glow } = wardrobe()
  const limbs = new Limbs(scene, light, glow, game)
  const leather = scene.getMeshByName('archer leather')!
  const upload = vi.spyOn(leather.geometry!, 'updateVerticesDataDirectly')
  const a = game.actors[1]
  Object.assign(a, { x: game.actors[0].x + range, z: game.actors[0].z, yaw: 0 })
  const fingers = (amount: number) => {
    upload.mockClear()
    limbs.begin()
    limbs.arm(a, -1, new V(-.18, .25, -.46), new V(-.18, 0, -.32),
      V.Zero(), V.Up(), 1, false, V.Forward(), undefined, amount)
    limbs.flush()
    return (upload.mock.calls.find(([key]) => key === 'position')![1] as Float32Array).slice()
  }
  const rest = fingers(0)
  const updates = vi.spyOn(leather, 'updateIndices')
  for (const openness of [.5, 1]) {
    const held = fingers(openness)
    let index = 0, little = 0, gap = Infinity
    for (let i = 0; i < held.length; i += 3) {
      const step = Math.hypot(held[i] - rest[i], held[i+2] - rest[i+2])
      if (step < .00001) continue
      gap = Math.min(gap, Math.hypot(held[i], held[i+2]))
      if (held[i+1] > .016) index = Math.max(index, step)
      if (held[i+1] < -.034) little = Math.max(little, step)
    }
    expect(gap).toBeGreaterThan(.0218)
    expect(index).toBeGreaterThan(.0004)
    expect(little).toBeGreaterThan(.007 * openness)
    expect(little).toBeGreaterThan(3 * index)
  }
  expect(fingers(0)).toEqual(rest)
  expect(updates).not.toHaveBeenCalled()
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

it('lets wool settle under a horizontal arm while the shoulder seam remains pinned', () => {
  const { scene, game, light, glow } = wardrobe()
  const limbs = new Limbs(scene, light, glow, game)
  const mesh = scene.getMeshByName('archer cloth')!
  const upload = vi.spyOn(mesh.geometry!, 'updateVerticesDataDirectly')
  const a = game.actors[0]
  a.yaw = 0
  const sample = (level: boolean) => {
    upload.mockClear()
    limbs.begin()
    const up = level ? V.Forward() : V.Up()
    const palm = up.scale(-.342).addInPlaceFromFloats(.041, 0, .025)
    limbs.arm(a, -1, up.scale(.328), V.Zero(), palm, V.Up(), 1)
    limbs.flush()
    const points = upload.mock.calls.find(([name]) => name === 'position')![1] as Float32Array
    return points.slice()
  }
  const vertical = sample(false), level = sample(true)
  const slack: number[] = []
  for (let i = 0; i < vertical.length; i += 3) {
    const y = vertical[i + 1]
    const change = level[i + 1] + vertical[i + 2]
    if (y > .25) expect(Math.abs(change)).toBeLessThan(.0001)
    if (y > .115 && y < .14) slack.push(change)
  }
  expect(slack.length).toBeGreaterThan(28)
  expect(Math.max(...slack)).toBeLessThan(-.008)
  expect(Math.min(...slack)).toBeGreaterThan(-.014)
})

it('cuts the assassin coat and scarf shorter without moving their anchors or the actor capsule', () => {
  const { scene, game, light, coat } = wardrobe()
  const a = game.actors[0]
  Object.assign(a, { x: 30, z: 30, yaw: 0, vx: 0, vz: 0 })
  game.maze.walls.fill(0)
  const scarf = new Scarf(scene, light, game)
  const sample = (role: 'archer' | 'assassin') => {
    a.role = role
    const snapshot = { ...a }
    coat.resetFilm()
    scarf.resetFilm()
    coat.begin()
    coat.drape(a, new V(30, 1, 30), [new V(29.9, .5, 30.1), new V(30.1, .5, 30.1)], 1, 0, 0, 0)
    scarf.update(a, new V(29.9, 1.45, 29.9), 0xa72125, 0, true)
    coat.flush()
    scarf.flush()
    expect(a).toEqual(snapshot)
    const low = (name: string) => {
      const p = scene.getMeshByName(name)!.getVerticesData('position')!
      let bottom = Infinity
      for (let i = 1; i < p.length / 8; i += 3) bottom = Math.min(bottom, p[i])
      return bottom
    }
    return { coat: low('riding coat'), tail: low('scarf tails') }
  }
  const r = sample('archer'), k = sample('assassin')
  expect(k.coat).toBeGreaterThan(r.coat + .055)
  expect(k.tail).toBeGreaterThan(r.tail + .06)
  expect(sample('archer')).toEqual(r)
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

it('distinguishes all seven lapel openings and hems in the actual submitted silhouettes', () => {
  const { scene, game, coat } = wardrobe()
  const spine = new Spine(V.Zero(), new V(0, .48, 0), 1, 0, 0, 0)
  const knees = [new V(-.1, .56, 0), new V(.1, .56, 0)]
  coat.begin()
  for (const a of game.actors) {
    a.yaw = 0
    coat.doublet.skin(a.id, spine, 0, 0, 0)
    coat.drape(a, new V(0, 1, 0), knees, 1, 0, 0, 0)
  }
  coat.flush()
  const torso = coat.doublet.mesh.getVerticesData('position')!
  const tails = scene.getMeshByName('riding coat')!.getVerticesData('position')!
  const panel = tails.length / 8 / 2
  const edge = (id: number, right: number) => {
    // Follow the two front edges of the lapel at the upper chest.
    const row = torso.length / 8 * id + (24 + 9) * 45 * 3
    return V.FromArray(torso, row + right * 44 * 3)
  }
  for (let i = 1; i < 8; i++) for (let j = 1; j < i; j++) {
    const left = V.Distance(edge(i, 0), edge(j, 0))
    const right = V.Distance(edge(i, 1), edge(j, 1))
    expect(Math.max(left, right)).toBeGreaterThan(.017)
    let difference = 0
    for (const side of [0, 1]) {
      for (let k = 1; k <= 25; k++) {
        const y = (id: number) => tails[(2 * id + side + 1) * panel - 3 * k + 1]
        difference = Math.max(difference, Math.abs(y(i) - y(j)))
      }
    }
    expect(difference).toBeGreaterThan(.05)
  }
})

it('gathers the compressed waist and the lifted leg independently, leaving the collar and belt pinned', () => {
  const { scene, game, coat } = wardrobe()
  const actor = game.actors[0]
  actor.yaw = 0
  const spine = new Spine(new V(0, .93, 0), new V(0, 1.41, 0), 1, 0, 0, 0)
  const sample = (impact: number, kneeY: number) => {
    coat.begin()
    coat.doublet.skin(0, spine, 0, 0, impact)
    coat.drape(actor, new V(0, 1, 0), [new V(-.1, kneeY, .11), new V(.1, .5, 0)], 1, 0, 0, 0)
    coat.flush()
    const chest = coat.doublet.mesh.getVerticesData('position')!
    const skirt = scene.getMeshByName('riding coat')!.getVerticesData('position')!
    return [chest.slice(0, chest.length / 8), skirt.slice(0, skirt.length / 8)]
  }
  const [relaxed, rest] = sample(0, .5)
  const [braced, step] = sample(1, .81)
  let inward = 0, outward = 0
  for (let i = 0; i < relaxed.length; i += 3) {
    const h = relaxed[i+1] - .93
    const change = Math.abs(braced[i]) - Math.abs(relaxed[i])
    if (h > .54 || h < .08) expect(change).toBe(0)
    if (h < .15 || h > .26) continue
    inward = Math.min(inward, change)
    outward = Math.max(outward, change)
  }
  expect(inward).toBeLessThan(-.003)
  expect(outward).toBeGreaterThan(.003)
  expect(step.slice(rest.length / 2)).toEqual(rest.slice(rest.length / 2))
  let lifted = 0
  for (let i = 1; i < rest.length / 2; i += 3) {
    const rise = Math.abs(step[i] - rest[i])
    if (i < 3 * 25) expect(rise).toBe(0)
    lifted = Math.max(lifted, rise)
  }
  expect(lifted).toBeGreaterThan(.011)
})

it('fits three different lasts and boot cuffs on the same grounded ankle at both detail levels', () => {
  const { scene, game, light, glow } = wardrobe()
  const limbs = new Limbs(scene, light, glow, game)
  const count = scene.meshes.length
  const leather = scene.getMeshByName('archer leather')!
  const upload = vi.spyOn(leather.geometry!, 'updateVerticesDataDirectly')
  const sample = (id: number, range: number, side: number, pitch = 0) => {
    const actor = game.actors[id]
    Object.assign(actor, { yaw: 0, x: game.actors[0].x + range, z: game.actors[0].z })
    const ankle = new V(0, .103, 0)
    const knee = new V(0, .532, 0)
    const hip = new V(0, .977, 0)
    upload.mockClear()
    limbs.begin()
    limbs.leg(actor, side, hip, knee, ankle, Quaternion.RotationYawPitchRoll(0, pitch, 0), 1)
    limbs.flush()
    const p = upload.mock.calls.find(([name]) => name === 'position')![1] as Float32Array
    const colors = leather.getVerticesData('color')!
    let ground = Infinity, length = 0, toe = 0, cuff = 0, tint = 0, samples = 0
    for (let k = 0; k < p.length; k += 3) {
      const x = Math.abs(p[k]), y = p[k + 1], z = p[k + 2]
      ground = Math.min(ground, y)
      length = Math.max(length, z)
      if (y > .39) cuff = Math.max(cuff, x)
      if (z > .14) {
        toe = Math.max(toe, x)
        tint += colors[k / 3 * 4]
        samples++
      }
    }
    return { ground, length, toe, cuff, tint: tint / samples, indices: leather.subMeshes[0].indexCount }
  }
  for (const range of [2, 12]) for (const side of [-1, 1]) {
    const [hunter, ranger, scout] = [1, 3, 6].map(id => sample(id, range, side))
    expect(hunter.toe).toBeGreaterThan(ranger.toe + .008)
    expect(ranger.toe).toBeGreaterThan(scout.toe + .004)
    expect(hunter.cuff).toBeGreaterThan(ranger.cuff + .007)
    expect(ranger.cuff).toBeGreaterThan(scout.cuff + .002)
    expect(scout.tint).toBeGreaterThan(ranger.tint)
    for (const kit of [hunter, ranger, scout]) {
      expect(kit.ground).toBeGreaterThanOrEqual(0)
      expect(kit.ground).toBeLessThan(.007)
      expect(kit.length).toBeCloseTo(.214, 5)
      expect(kit.indices).toBe(ranger.indices)
    }
    for (const id of [1, 2, 3, 4, 5, 6, 7]) for (const angle of [-.45, -.12, .16, .53])
      expect(sample(id, range, side, angle).ground).toBeGreaterThanOrEqual(0)
  }
  expect(scene.meshes.length).toBe(count)
})

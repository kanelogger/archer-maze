import { afterEach, expect, it, vi } from 'vitest'
import { Ray } from '@babylonjs/core/Culling/ray'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { MAX_CHARGE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { atelier, rivetSeats } from '../scene/Atelier'
import { Coattails } from '../scene/Coattails'
import { blinkAt, drawCowl } from '../scene/Cowl'
import { Limbs } from '../scene/Limbs'
import { Scarf } from '../scene/Scarf'
import { StickmanRig } from '../scene/StickmanRig'
import type { Lighting } from '../scene/Lighting'

let engine: NullEngine
afterEach(() => {
  vi.restoreAllMocks()
  engine.dispose()
})

function clothes() {
  engine = new NullEngine()
  const scene = new Scene(engine)
  vi.spyOn(engine, 'createCanvas').mockReturnValue({
    getContext: () => ({ createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} }),
  } as unknown as ReturnType<NullEngine['createCanvas']>)
  const mat = new StandardMaterial('unlit', scene)
  const light = { surface: () => mat, cast() {} } as unknown as Lighting
  const glow = { addIncludedOnlyMesh() {} } as unknown as GlowLayer
  return { scene, light, glow, parts: atelier(scene, light, glow) }
}

function headRays(parts: ReturnType<typeof atelier>) {
  const faces = Object.values(parts).flatMap((batch) => {
    batch.flush()
    if (!batch.mesh.isEnabled()) return []
    const p = batch.mesh.getVerticesData('position')!
    const indices = batch.mesh.getIndices()!
    return batch.mesh.thinInstanceGetWorldMatrices().map((frame) => ({
      name: batch.mesh.name,
      indices,
      points: Array.from({ length: p.length / 3 }, (_, i) =>
        V.TransformCoordinates(V.FromArray(p, 3 * i), frame),
      ),
    }))
  })
  return (ray: Ray) => {
    let depth = Infinity,
      material = ''
    for (const { name, indices, points } of faces) {
      for (let i = 0; i < indices.length; i += 3) {
        const hit = ray.intersectsTriangle(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]])
        if (hit && hit.distance >= 0 && hit.distance < depth) {
          depth = hit.distance
          material = name
        }
      }
    }
    return material
  }
}

it.each([4, 6, 7])('keeps the hood inside the hat or wrap at the close portrait angle on outfit %i', (id) => {
  const { parts } = clothes()
  const actor = new GameSimulation(811).actors[id]
  // The viewer looks down +Z. The other archer stands a metre in front,
  // facing back at the 0.2 radian offset used for the portrait inspection.
  actor.yaw = Math.PI + 0.2
  actor.pitch = 0
  const look = Quaternion.RotationYawPitchRoll(actor.yaw, 0.092, 0)
  const head = new V(0, 1.625, 1)
  const eye = new V(0, 1.741, 0)
  drawCowl(parts, actor, head, look, 1, 0xffffff, 0xf39942)
  const first = headRays(parts)
  const expected = id === 6 ? [parts.neck] : [parts.hat, parts.cut, parts.rivet]
  for (let x = -0.07; x <= 0.07; x += 0.007) {
    for (let y = 0.082; y <= 0.121; y += 0.004) {
      const brow = new V(x, y, 0.19).applyRotationQuaternionInPlace(look).addInPlace(head)
      const front = first(new Ray(eye, brow.subtract(eye).normalize()))
      if (!expected.some((part) => front === part.mesh.name)) {
        throw Error(`Exposed ${front || 'gap'} at ${x}, ${y} on outfit ${id}`)
      }
    }
  }
})

it.each([0, 1, 2, 3, 4, 5, 6, 7])('keeps the near eye and the face covering visible on outfit %i', (id) => {
  const { parts } = clothes()
  const actor = new GameSimulation(811).actors[id]
  drawCowl(parts, actor, V.Zero(), Quaternion.Identity(), 1, 0xffffff, 0xe49556)
  const first = headRays(parts)
  function front(point: V, angle: number) {
    const axis = new V(Math.sin(angle), 0, Math.cos(angle))
    return first(new Ray(point.add(axis), axis.negate()))
  }
  const face = parts.gaze.mesh.thinInstanceGetWorldMatrices()[0]
  // The oblique crease below the nose is deeper than the cheek folds.
  // Inspect the centre separately, including the tip and both flanks.
  for (const x of [-.006, 0, .006]) {
    for (let y = -.014; y >= -.048; y -= .001) {
      for (const angle of [-.35, 0, .35]) {
        const surface = front(new V(x, y, .13), angle)
        if (surface !== parts.veil.mesh.name)
          throw Error(`Nose protrusion on ${id} at ${x}, ${y}, angle ${angle}: ${surface}`)
      }
    }
  }
  // Measure the two corneal openings *after* the outfit's independent
  // width and height scaling. A small difference in lid tension is fine,
  // but the centreline must not tilt or shift the apparent gaze.
  const mesh = parts.gaze.mesh
  const p = mesh.getVerticesData('position')!
  const uv = mesh.getVerticesData('uv')!
  const bounds = [-1, 1].map(side => {
    const heights: number[] = []
    for (let i = 0; i < p.length / 3; i++) {
      if (uv[2 * i] < 1.5 || uv[2 * i] > 3.5 || Math.abs(p[3 * i] - side * .035) > .0001) continue
      heights.push(V.TransformCoordinates(V.FromArray(p, i * 3), face).y)
    }
    const min = Math.min(...heights), max = Math.max(...heights)
    expect(max - min).toBeGreaterThan(.008)
    expect(max - min).toBeLessThan(.014)
    return { centre: (max + min) / 2, span: max - min }
  })
  expect(bounds[0].centre).toBeCloseTo(bounds[1].centre, 6)
  const difference = Math.abs(bounds[0].span - bounds[1].span)
  expect(difference).toBeGreaterThan(.0002)
  expect(difference).toBeLessThan(.0008)
  if (id === 1) {
    // The temple sash reaches around both the brow and raised rear seam.
    for (const angle of [0, Math.PI]) {
      for (const x of [-0.048, 0, 0.048]) {
        expect(front(new V(x, 0.094, 0), angle)).toBe(parts.neck.mesh.name)
      }
    }
  }
  for (const side of [-1, 1]) {
    // Check the actual first surface from straight ahead and 40° off-axis.
    const eye = V.TransformCoordinates(new V(side * 0.035, 0.0066, 0.105), face)
    expect(front(eye, 0)).toBe(parts.gaze.mesh.name)
    expect(front(eye, side * 0.7)).toBe(parts.gaze.mesh.name)
    expect(front(new V(side * 0.04, -0.052, 0.12), 0)).toBe(parts.veil.mesh.name)
    // Cross the cheek downwards in 2 mm steps. A raised veil must leave
    // the eye clear, with neither a hole nor exposed skin below the hem.
    for (const angle of [0, side * .54]) {
      let covered = false
      for (let y = eye.y; y >= -.046; y -= .002) {
        const surface = front(new V(eye.x, y, eye.z), angle)
        if (surface === parts.veil.mesh.name) covered = true
        else if (covered || surface !== parts.gaze.mesh.name)
          throw Error(`Broken veil seam on ${id}, angle ${angle}, y ${y}: ${surface}`)
      }
      expect(covered).toBe(true)
    }
  }
})

it('joins the nape and shoulder seams with continuous normals and whole fabric repeats', () => {
  const { neck, pauldron } = clothes().parts
  for (const { mesh } of [neck, pauldron]) {
    const positions = mesh.getVerticesData('position')!
    const normals = mesh.getVerticesData('normal')!
    const uv = mesh.getVerticesData('uv')!
    const repeats = mesh === neck.mesh ? 3 : 2
    let previous = -Infinity
    let seams = 0
    for (let i = 0; i < mesh.getTotalVertices(); i++) {
      if (uv[i * 2] !== uv[0]) continue
      let j = i + 1
      while (j < mesh.getTotalVertices() && uv[2 * j + 1] === uv[2 * i + 1]) j++
      j--
      expect(uv[2 * j] - uv[2 * i]).toBeCloseTo(repeats)
      expect(V.Distance(V.FromArray(positions, 3 * i), V.FromArray(positions, 3 * j))).toBeLessThan(1e-6)
      expect(V.Distance(V.FromArray(normals, 3 * i), V.FromArray(normals, 3 * j))).toBeLessThan(1e-6)
      expect(positions[3 * i + 1]).toBeGreaterThan(previous)
      previous = positions[3 * i + 1]
      seams++
    }
    expect(seams).toBeGreaterThan(15)
  }
})

it('seats both rows of side fasteners in the fluted shoulder without an extra draw', () => {
  const {
    pauldron: { mesh },
  } = clothes().parts
  const p = mesh.getVerticesData('position')!
  const normals = mesh.getVerticesData('normal')!
  expect(mesh.subMeshes).toHaveLength(1)
  for (let i = 0; i < normals.length; i += 3) {
    if (!(Math.hypot(normals[i], normals[i + 1], normals[i + 2]) > 0.45))
      throw Error('Invalid shoulder normal')
  }
  for (const sign of [-1, 1]) {
    for (const seat of rivetSeats) {
      let closest = Infinity
      for (let i = 0; i < p.length; i += 3) {
        closest = Math.min(closest, Math.hypot(p[i] - seat.x * sign, p[i + 1] - seat.y, p[i + 2] - seat.z))
      }
      expect(closest).toBeLessThan(0.0001)
    }
  }
})

it('articulates both lower guards with the sleeve through running, drawing and recoil', () => {
  const { scene, light, glow, parts } = clothes()
  const game = new GameSimulation(332)
  const a = game.actors[1]
  const rig = new StickmanRig(a, game.maze)
  const coat = new Coattails(scene, light, glow)
  const limbs = new Limbs(scene, light, glow, game)
  const scarf = new Scarf(scene, light, game)
  const plates = vi.spyOn(parts.pauldron, 'add')
  const arms = vi.spyOn(limbs, 'arm')
  for (let tick = 0; tick < 18; tick++) {
    a.charging = tick > 2 && tick < 14
    a.charge = a.charging ? (MAX_CHARGE * (tick - 2)) / 11 : 0
    a.pitch = Math.sin(tick * 0.31) * 0.32
    a.yaw = tick * 0.22
    a.vx = Math.cos(a.yaw) * a.speed
    if (tick === 14) rig.shot = tick * STEP
    rig.step()
    arms.mockClear()
    plates.mockClear()
    coat.begin()
    limbs.begin()
    rig.render(parts, tick * STEP, STEP, 1.6, scarf, limbs, coat, a, 1, 0)
    expect(arms.mock.calls).toHaveLength(2)
    for (const [, , upper, elbow] of arms.mock.calls) {
      const along = elbow.subtract(upper).normalize()
      const guard = plates.mock.calls.find(([p]) => {
        const offset = new V(p.x, p.y, p.z).subtractInPlace(upper)
        return V.Dot(offset, along) > 0.05 && V.Cross(offset, along).length() < 0.001
      })
      expect(guard).toBeDefined()
      const axis = V.Down().applyRotationQuaternionInPlace(guard![5]!)
      expect(V.Dot(axis, along)).toBeCloseTo(1, 5)
    }
    for (const part of Object.values(parts)) part.flush()
  }
})

it('staggers blinks on the simulation clock and reopens after a brief hold', () => {
  const first = new Set<number>()
  for (let id = 0; id < 8; id++) {
    const samples = Array.from({ length: 600 }, (_, frame) => blinkAt(id, frame * STEP))
    first.add(samples.findIndex((v) => v === 1))
    expect(samples.every((v) => v >= 0 && v <= 1)).toBe(true)
    expect(samples.filter((v) => v === 1).length).toBeGreaterThanOrEqual(3)
    expect(samples.filter((v) => v > 0).length).toBeLessThan(48)
  }
  expect(first.size).toBe(8)
  expect(blinkAt(1, 106 * STEP)).toBe(0)
  expect(blinkAt(1, 113 * STEP)).toBe(1)
  expect(blinkAt(1, 123 * STEP)).toBe(0)
})

it('blends both outer eyelid rows back into the cheek and brow pigmentation', () => {
  const { gaze } = clothes().parts
  const p = gaze.mesh.getVerticesData('position')!
  const c = gaze.mesh.getVerticesData('color')!
  const uv = gaze.mesh.getVerticesData('uv')!
  const skin: number[] = []
  let checked = 0
  for (let i = 0; i < p.length / 3; i++) {
    if (uv[i * 2] < 1.5 && c[i * 4 + 3] === 1) skin.push(i)
  }
  for (let i = 0; i < p.length / 3; i++) {
    if (uv[i * 2] < 3.5 || Math.abs(c[i * 4 + 3]) > 1e-7) continue
    let nearest = -1, distance = Infinity
    for (const j of skin) {
      const d = (p[i * 3] - p[j * 3]) ** 2 + (p[i * 3 + 1] - p[j * 3 + 1]) ** 2
      if (d < distance) {
        distance = d
        nearest = j
      }
    }
    expect(nearest).toBeGreaterThanOrEqual(0)
    for (let k = 0; k < 3; k++) expect(Math.abs(c[i * 4 + k] - c[nearest * 4 + k])).toBeLessThan(.05)
    checked++
  }
  expect(checked).toBeGreaterThan(100)
})

it('keeps the corneal waterline on the lower margin of both eyes', () => {
  const { gaze } = clothes().parts
  const positions = gaze.mesh.getVerticesData('position')!
  const uv = gaze.mesh.getVerticesData('uv')!
  // Reconstruct the same normalised height used by eyePigment. The
  // moving pupil must not pull the waterline along or flip one eye.
  for (const side of [-1, 1]) {
    const column = []
    for (let i = 0; i < positions.length / 3; i++) {
      if (uv[2 * i] < 1.5 || uv[2 * i] > 3.5) continue
      if (Math.abs(positions[3 * i] - side * .035) > .0001) continue
      const rise = (uv[2 * i + 1] - .545) / (.77 * .065) + .5
      column.push({ y: positions[3 * i + 1], rise })
    }
    column.sort((a, b) => a.y - b.y)
    expect(column.length).toBeGreaterThan(8)
    expect(column[0].rise).toBeCloseTo(0, 4)
    expect(column.at(-1)!.rise).toBeCloseTo(1, 4)
    for (let i = 1; i < column.length; i++) expect(column[i].rise).toBeGreaterThan(column[i - 1].rise)
    const wet = column.find((p) => Math.abs(p.rise - .125) < .04)!
    expect(wet.y).toBeGreaterThan(.001)
    expect(wet.y).toBeLessThan(.004)
  }
})

it('both front-facing lids cover the cornea at the closed frame', () => {
  const { parts } = clothes()
  const mesh = parts.gaze.mesh
  const p = mesh.getVerticesData('position')!,
    uv = mesh.getVerticesData('uv')!,
    colors = mesh.getVerticesData('color')!
  const indices = mesh.getIndices()!
  function exposed(tick: number) {
    const closed = blinkAt(1, tick * STEP)
    // NullEngine cannot execute the vertex shader. Reconstruct only its
    // linear travel using the actual uploaded eye and eyelid attributes.
    const points = Array.from({ length: mesh.getTotalVertices() }, (_, i) => {
      const v = V.FromArray(p, i * 3)
      if (uv[i * 2] > 3.5) {
        const travel = colors[i * 4 + 3]
        v.y += travel * closed
        v.z += Math.min(0.001, Math.abs(travel) * 0.3) * closed
      } else if (uv[i * 2] > 1.5) v.z -= 0.002 * closed
      return v
    })
    const skin: { a: V; b: V; c: V; left: number; right: number }[] = []
    const probes: V[] = []
    for (let i = 0; i < indices.length; i += 3) {
      const a = points[indices[i]],
        b = points[indices[i + 1]],
        c = points[indices[i + 2]]
      const band = uv[2 * indices[i]]
      if (band > 3.5) {
        // The skin material culls back faces. Reversed lower lids would
        // disappear on the GPU even though a two-sided ray sees them.
        if (V.Cross(c.subtract(a), b.subtract(a)).z <= 0) throw Error('Back-facing eyelid triangle')
        skin.push({ a, b, c, left: Math.min(a.x, b.x, c.x), right: Math.max(a.x, b.x, c.x) })
      } else if (band > 1.5) {
        probes.push(
          a
            .add(b)
            .addInPlace(c)
            .scaleInPlace(1 / 3),
        )
      }
    }
    const counts = [0, 0]
    for (const point of probes) {
      const ray = new Ray(point, V.Forward())
      const covered = skin.some(
        ({ a, b, c, left, right }) => left <= point.x && point.x <= right && ray.intersectsTriangle(a, b, c),
      )
      if (!covered) counts[Number(point.x > 0)]++
    }
    return counts
  }
  const open = exposed(106),
    closing = exposed(110),
    shut = exposed(113)
  for (let i = 0; i < 2; i++) {
    expect(open[i]).toBeGreaterThan(300)
    expect(closing[i]).toBeLessThan(open[i])
    expect(closing[i]).toBeGreaterThan(0)
    expect(shut[i]).toBe(0)
  }
  expect(exposed(123)).toEqual(open)
})

it('keeps the high edge of the shoulder mantle inside the neck wrap', () => {
  const { scene, light, glow, parts } = clothes()
  const game = new GameSimulation(332)
  const a = game.actors[1]
  Object.assign(a, { yaw: Math.PI / 2, pitch: 0, charging: false, vx: 0, vz: 0 })
  const rig = new StickmanRig(a, game.maze)
  const coat = new Coattails(scene, light, glow)
  const limbs = new Limbs(scene, light, glow, game)
  const scarf = new Scarf(scene, light, game)
  rig.step()
  coat.begin()
  limbs.begin()
  rig.render(parts, 1, STEP, 2, scarf, limbs, coat, a, 1, 0)
  coat.flush()
  parts.neck.flush()
  const neck = parts.neck.mesh
  const inverse = neck.thinInstanceGetWorldMatrices().at(-1)!.clone().invert()
  const p = neck.getVerticesData('position')!,
    idx = neck.getIndices()!
  const rings = Array.from({ length: p.length / 3 }, (_, i) => V.FromArray(p, i * 3))
  const torso = coat.doublet.mesh.getVerticesData('position')!
  // The opening below the wrap is deliberate. Probe the front at the
  // height of the second fold, where the broad hunter's mantle protruded.
  let checked = 0
  for (let i = 0; i < torso.length; i += 3) {
    const v = V.TransformCoordinates(V.FromArray(torso, i), inverse)
    if (v.y < -0.034 || v.y > 0.035 || v.z <= 0.03) continue
    const axis = new V(v.x, 0, v.z)
    const d = axis.length(),
      ray = new Ray(new V(0, v.y, 0), axis.normalize())
    let boundary = Infinity
    for (let j = 0; j < idx.length; j += 3) {
      const hit = ray.intersectsTriangle(rings[idx[j]], rings[idx[j + 1]], rings[idx[j + 2]])
      if (hit && hit.distance >= 0) boundary = Math.min(boundary, hit.distance)
    }
    expect(Number.isFinite(boundary)).toBe(true)
    expect(d).toBeLessThan(boundary)
    checked++
  }
  expect(checked).toBeGreaterThan(8)
})

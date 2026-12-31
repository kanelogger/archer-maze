import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Ray } from '@babylonjs/core/Culling/ray.core'
import { Scene } from '@babylonjs/core/scene'
import { Matrix, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { Lighting } from '../scene/Lighting'
import { ViewBow, closedGrip } from '../scene/ViewBow'
import { ViewDaggers } from '../scene/ViewDaggers'
import { COOLDOWN, MAX_CHARGE } from '../config/balance'
import { createActor } from '../core/combat'
import { HandPattern } from '../scene/ViewHands'
import { gloveInput, gloveSurface } from '../scene/GloveSurface'

it.each([false, true])(
  'preserves the glove through worker input cloning and output transfer (draw %s)',
  (draw) => {
    const origin = draw ? new V(0.031, 0.074, -0.234) : V.Zero()
    const input = gloveInput(new HandPattern(draw, origin, V.Zero()), origin)
    const direct = gloveSurface(input)
    const computed = gloveSurface(structuredClone(input))
    const transferred = structuredClone(computed, { transfer: Object.values(computed).map((v) => v.buffer) })
    for (const [key, output] of Object.entries(direct)) {
      const actual = transferred[key as keyof typeof transferred]
      expect(actual.length).toBe(output.length)
      expect(actual.every((v, i) => v === output[i])).toBe(true)
    }

    // A loaded glove remains a consistently oriented surface, even at the
    // fine triangles cut by the isosurface at the finger webs.
    const { positions: p, pressure: d, indices: idx, loadedNormals: n } = direct
    for (let i = 0; i < n.length; i += 3) {
      if (Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) > 0.0001) throw Error('Non-unit loaded normal')
    }
    const normal = (i: number, pull: number) => {
      const a = 3 * idx[i],
        b = 3 * idx[i + 1],
        c = 3 * idx[i + 2]
      const ab = new V(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2])
      const ac = new V(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2])
      ab.addInPlaceFromFloats(
        (d[b] - d[a]) * pull,
        (d[b + 1] - d[a + 1]) * pull,
        (d[b + 2] - d[a + 2]) * pull,
      )
      ac.addInPlaceFromFloats(
        (d[c] - d[a]) * pull,
        (d[c + 1] - d[a + 1]) * pull,
        (d[c + 2] - d[a + 2]) * pull,
      )
      return V.Cross(ab, ac)
    }
    for (let i = 0; i < idx.length; i += 3) {
      if (!(V.Dot(normal(i, 0), normal(i, 1)) > 0)) throw Error('Inverted glove face at ' + i)
    }
  },
)

it('keeps the thumb pad distinct from the index knuckle and shades both sides of the web', () => {
  const origin = new V(0.031, 0.074, -0.234)
  const hand = gloveSurface(gloveInput(new HandPattern(true, origin, V.Zero()), origin))
  const { positions, pressure, indices, traits } = hand
  // This line passes through the relaxed thumb, open air and the proximal
  // finger. Reconstruct the loaded mesh so a bridge cannot hide at full draw.
  const ray = new Ray(new V(0.046, 0.014, 0.03), new V(0, 0, -1))
  for (const pull of [0, 0.5, 1]) {
    const points = Array.from({ length: positions.length / 3 }, (_, i) =>
      V.FromArray(positions, 3 * i).addInPlace(V.FromArray(pressure, 3 * i).scale(pull)),
    )
    const hits: { depth: number; light: number }[] = []
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      const hit = ray.intersectsTriangle(points[a], points[b], points[c])
      if (!hit) continue
      const light = (traits[a * 3] + traits[b * 3] + traits[c * 3]) / 3
      hits.push({ depth: hit.distance, light })
    }
    hits.sort((a, b) => a.depth - b.depth)
    expect(hits).toHaveLength(4)
    const [pad, thumb, finger, knuckle] = hits
    expect(finger.depth - thumb.depth).toBeGreaterThan(0.01)
    expect(thumb.depth - pad.depth).toBeGreaterThan(0.014)
    expect(knuckle.depth - finger.depth).toBeGreaterThan(0.016)
    expect(thumb.light).toBeLessThan(pad.light - 0.15)
    expect(finger.light).toBeLessThan(knuckle.light - 0.15)
  }
})

it('contracts both hands under load with three distinct contact pads and a clear arrow channel', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const bow = new ViewBow(scene, { moon: V.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    const p = mesh.getVerticesData('position')!,
      flex = mesh.getVerticesData('flex')!,
      tags = mesh.getVerticesData('tailoring')!
    const strings = Array.from({ length: mesh.getTotalVertices() }, (_, i) => i).filter(
      (i) => flex[4 * i + 3] === 4,
    )
    expect(strings.length).toBe(28)
    function checkClearance(at: (i: number) => V, phase: string) {
      // Trace each vertex and edge midpoint of both real hexagonal strings.
      // Sample the indexed glove triangles too: a surface can cross the
      // string even if the three vertices of its triangle stay outside it.
      const idx = mesh.getIndices()!
      const surface = Array.from({ length: mesh.getTotalVertices() }, (_, i) =>
        tags[3 * i + 1] && flex[4 * i + 3] >= 20 ? at(i) : undefined,
      )
      const seam = (start: number, j: number) => {
        const k = start + Math.floor(j / 2)
        return V.Lerp(at(strings[k]), at(strings[k + 1]), (j % 2) * 0.5)
      }
      for (const part of [0, 14]) {
        for (let j = 0; j < 12; j++) {
          const begin = seam(part, j),
            axis = seam(part + 7, j).subtract(begin)
          const ray = new Ray(begin, axis.normalizeToNew(), axis.length())
          for (let k = 0; k < idx.length; k += 3) {
            const a = surface[idx[k]],
              b = surface[idx[k + 1]],
              c = surface[idx[k + 2]]
            if (a && b && c && ray.intersectsTriangle(a, b, c))
              throw Error('Glove intersects the bowstring at ' + phase)
          }
        }
      }
      expect(surface.some(Boolean)).toBe(true)
    }
    let previousWidth = Infinity,
      previousSpread = Infinity
    for (const pull of [0, 0.25, 0.5, 0.75, 1]) {
      const at = (i: number) => V.FromArray(p, i * 3).addInPlace(V.FromArray(flex, i * 4).scale(pull))
      // Read the two real bowstring segments from their opposing tube
      // vertices. The nock is where the two halves meet at every draw.
      const centre = (i: number) => V.Lerp(at(strings[i]), at(strings[i + 3]), 0.5)
      const nock = centre(7)
      const axes = [centre(0), centre(14)]
        .map((tip) => tip.subtract(nock).normalize())
        .sort((a, b) => a.y - b.y)
      checkClearance(at, 'pull ' + pull)
      let minGrip = Infinity,
        minShaft = Infinity,
        gripWidth = -Infinity,
        handSpread = -Infinity
      const pads = [Infinity, Infinity, Infinity]
      for (let i = 0; i < mesh.getTotalVertices(); i++) {
        if (!tags[3 * i + 1]) continue
        const v = at(i)
        if (flex[4 * i + 3] === 1) {
          minGrip = Math.min(minGrip, Math.hypot(v.x, v.z))
          gripWidth = Math.max(gripWidth, v.x)
          continue
        }
        v.subtractInPlace(nock)
        minShaft = Math.min(minShaft, Math.hypot(v.x, v.y))
        const axis = axes[v.y > 0 ? 1 : 0]
        const dist = V.Cross(v, axis).length()
        if (dist < 0.00121) throw Error('A finger entered the string at draw ' + pull)
        const pad = v.y > 0 ? 0 : v.y > -0.026 ? 1 : 2
        pads[pad] = Math.min(pads[pad], dist)
        if (v.x > 0.026 && v.x < 0.041) handSpread = Math.max(handSpread, -v.y)
      }
      expect(gripWidth).toBeLessThan(previousWidth)
      expect(handSpread).toBeLessThan(previousSpread)
      previousWidth = gripWidth
      previousSpread = handSpread
      expect(minGrip).toBeGreaterThan(0.021)
      expect(minGrip).toBeLessThan(0.025)
      expect(minShaft).toBeGreaterThan(0.0051)
      for (const gap of pads) expect(gap).toBeLessThan(0.0045)
    }
    // Sample the actual release uniforms. The string springs forward
    // independently of the arm, then the fingers return for a fresh arrow.
    const actor = createActor(0, 'Player', { x: 0, z: 0 }, 0)
    Object.assign(actor, { charging: true, charge: MAX_CHARGE })
    bow.render(actor, 1, 1)
    Object.assign(actor, { charging: false, charge: 0 })
    for (const age of [.002, .008, .016, .048, .096, .18, .22, .247]) {
      actor.cooldown = COOLDOWN - age
      bow.render(actor, 1 + age, 1)
      const { floats, matrices } = mesh.material!.serialize()
      const wrist = Matrix.FromArray(matrices.wrist)
      checkClearance(i => {
        const stringHand = flex[4*i+3] >= 20
        const pull = stringHand ? floats.handPull : floats.pull
        const point = V.FromArray(p, 3*i).addInPlace(V.FromArray(flex, 4*i).scale(pull))
        if (stringHand) {
          const hook = tags[3*i+2] * floats.uncurl
          point.addInPlace(new V(-.021, .002, .027).scale(floats.recoil * hook))
          V.TransformCoordinatesToRef(point, wrist, point)
        }
        return point
      }, 'release ' + age)
    }
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('lifts a rigid arrow from below the lens and passes it around the support thumb before nocking', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const bow = new ViewBow(scene, { moon: V.Up() } as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    const p = mesh.getVerticesData('position')!, d = mesh.getVerticesData('flex')!
    const tags = mesh.getVerticesData('tailoring')!
    const indices = Array.from({ length: mesh.getTotalVertices() }, (_, i) => i)
    const shaft = indices.filter(i => d[4 * i + 3] === 12)
    const arrow = indices.filter(i => d[4 * i + 3] >= 10 && d[4 * i + 3] < 20)
    const support = indices.filter(i => d[4 * i + 3] === 1 && tags[3 * i + 1])
    expect(shaft).toHaveLength(26)
    expect(support.length).toBeGreaterThan(100)
    const actor = createActor(0, 'Player', { x: 0, z: 0 }, 0)
    const q = new V()
    for (const fraction of [0, .5, 1]) {
      const time = 1 + 2 * fraction
      Object.assign(actor, { charging: true, charge: fraction * MAX_CHARGE, cooldown: 0 })
      for (let i = 8; i > 0; i--) bow.render(actor, time - i / 20, 1)
      Object.assign(actor, { charging: false, charge: 0 })
      let gap = Infinity, wasVisible = false
      for (let i = 0; i <= 125; i++) {
        actor.cooldown = COOLDOWN - i / 500
        bow.render(actor, time + i / 500, 1)
        if (i < 55) continue
        const { matrices, vectors3, floats } = mesh.material!.serialize()
        if (floats.loaded < .001) continue
        expect(floats.uncurl).toBe(0) // Fingers have closed around the nock.
        const wrist = Matrix.FromArray(matrices.wrist)
        const at = (k: number) => V.TransformCoordinates(
          V.FromArray(p, k * 3).addInPlace(V.FromArray(d, k * 4).scale(floats.handPull)), wrist,
        )
        if (!wasVisible) {
          const pose = Matrix.FromArray(matrices.pose)
          pose.setTranslation(V.FromArray(vectors3.grip))
          for (const k of arrow) {
            const v = V.TransformCoordinates(at(k), pose)
            if (v.z > .1 && v.y * (1.34 + .09 * floats.raised) > -v.z) throw Error('Visible arrow at pickup')
          }
          wasVisible = true
        }
        const base = V.Lerp(at(shaft[0]), at(shaft[6]), .5)
        const axis = V.Lerp(at(shaft[13]), at(shaft[19]), .5).subtractInPlace(base)
        expect(axis.length()).toBeCloseTo(.897, 5)
        axis.normalize()
        for (const k of support) {
          const j = k * 3, f = k * 4, pull = floats.gripPressure
          q.set(p[j] + pull * d[f], p[j + 1] + pull * d[f + 1], p[j + 2] + pull * d[f + 2]).subtractInPlace(base)
          const depth = V.Dot(q, axis)
          const along = Math.max(0, Math.min(.897, depth))
          gap = Math.min(gap, q.lengthSquared() - along * (2 * depth - along))
        }
      }
      expect(wasVisible).toBe(true)
      expect(Math.sqrt(gap)).toBeGreaterThan(.007)
    }
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('holds the grip cylinder fixed while the heel counters the four curling digits', () => {
  const { positions: p, pressure } = closedGrip()
  let anchors = 0, heel = 0
  const digits = [0, 0, 0, 0]
  for (let k = 0; k < p.length; k += 3) {
    const x = p[k], y = p[k+1], z = p[k+2]
    if (Math.hypot(x, z) < .024) {
      anchors++
      if (pressure[k] || pressure[k+1] || pressure[k+2]) throw Error('Grip contact moved')
    }
    if (x < -.03) heel = Math.max(heel, pressure[k])
    if (x <= .03 || y > .037) continue
    const finger = y > .018 ? 0 : y > -.002 ? 1 : y > -.021 ? 2 : 3
    digits[finger] = Math.max(digits[finger], -pressure[k+2])
  }
  expect(anchors).toBeGreaterThan(100)
  expect(heel).toBeGreaterThan(.0015)
  expect(digits.every(d => d > .0015)).toBe(true)
  expect(digits[3]).toBeGreaterThan(digits[0])
})

it('holds pressure past bowstring release and checks only the striking fingers against armour', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const light = { moon: V.Up() } as Lighting
    const actor = createActor(0, 'Player', { x: 0, z: 0 }, 0)
    const bow = new ViewBow(scene, light)
    const bowMesh = scene.getMeshByName('first person recurve')!
    Object.assign(actor, { charging: true, charge: MAX_CHARGE })
    bow.render(actor, 1, 1)
    Object.assign(actor, { charging: false, charge: 0 })
    const release = (age: number) => {
      actor.cooldown = COOLDOWN - age
      bow.render(actor, 1 + age, 1)
      return bowMesh.material!.serialize().floats
    }
    expect(release(0).gripPressure).toBe(1)
    const snap = release(.024)
    expect(snap.pull).toBeLessThan(.1)
    expect(snap.gripPressure).toBeCloseTo(1)
    expect(release(.084).gripPressure).toBeCloseTo(.5)
    expect(release(.16).gripPressure).toBe(0)
    const daggers = new ViewDaggers(scene, light)
    actor.role = 'assassin'
    const mesh = scene.getMeshByName('first person daggers')!
    const sample = (time: number) => {
      daggers.render(actor, time, 1)
      return mesh.material!.serialize().floats
    }
    const idle = sample(2)
    for (const side of [-1, 1] as const) {
      const active = side === 1 ? 'squeezeR' : 'squeezeL'
      const other = side === 1 ? 'squeezeL' : 'squeezeR'
      daggers.slash(2, side)
      const miss = sample(2.095)
      daggers.slash(3, side, 1, .069)
      expect(sample(3.025)[active]).toBeGreaterThan(idle[active])
      const contact = sample(3.095)
      expect(contact[active]).toBeGreaterThan(miss[active] + .24)
      expect(contact[other]).toBe(miss[other])
      expect(sample(3.23)[active]).toBe(idle[active])
    }
    // Reconstruct the view shader's motion at both endpoints. The fixed
    // inner pads remain seated while the glove curls around the handle.
    const positions = mesh.getVerticesData('position')!
    const flex = mesh.getVerticesData('color')!
    const tags = mesh.getVerticesData('partInfo')!
    let anchored = 0, travel = 0
    for (let i = 0; i < mesh.getTotalVertices(); i++) {
      const j = i*3, k = i*4
      if (Math.abs(tags[k] - 1.22) > .001) continue
      const radius = Math.hypot(positions[j], positions[j+2])
      const delta = Math.hypot(flex[k], flex[k+1], flex[k+2])
      if (radius < .0225) {
        anchored++
        if (delta > 1e-6) throw Error('Dagger contact moved')
      }
      travel = Math.max(travel, delta)
      if (tags[k+3] >= 0) throw Error('Missing relaxed normal')
    }
    expect(anchored).toBeGreaterThan(100)
    expect(travel).toBeGreaterThan(.004)
    expect(travel).toBeLessThan(.007)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('fans the hook fingers off the serving without dragging the thumb or opening the little finger', () => {
  const origin = V.Zero()
  const { positions: p, pressure, traits } = gloveSurface(
    gloveInput(new HandPattern(true, origin, origin), origin),
  )
  const opening = [0, 0, 0, 0]
  let thumb = 0, contacts = 0
  for (let k = 0; k < p.length; k += 3) {
    const x = p[k], y = p[k + 1], z = p[k + 2]
    const lift = traits[k + 2]
    if (x > .042 && y > .008 && z > -.024) thumb = Math.max(thumb, lift)
    if (x > .025 || z < -.009) continue
    const finger = y > 0 ? 0 : y > -.0265 ? 1 : y > -.0465 ? 2 : 3
    opening[finger] = Math.max(opening[finger], lift)
    if (x < .006 && Math.abs(z) < .004) {
      contacts++
      if (pressure[k] || pressure[k + 1] || pressure[k + 2]) throw Error('A hook shifted at the serving')
    }
  }
  expect(contacts).toBeGreaterThan(50)
  expect(thumb).toBeLessThan(.01)
  expect(opening[0]).toBeGreaterThan(.95)
  expect(opening[1]).toBeLessThan(opening[0] - .1)
  expect(opening[2]).toBeLessThan(opening[1] - .1)
  expect(opening[3]).toBeLessThan(.45)
})

it('keeps the middle knuckle proud of the little finger on both hands', () => {
  for (const draw of [false, true]) {
    const hand = new HandPattern(draw, V.Zero(), V.Zero())
    const fingers = hand.pieces.filter(piece => piece.profile === 'finger').slice(0, 4)
    const reach = fingers.map(f => f.rings.reduce((sum, r, i) =>
      i ? sum + V.Distance(r.p, f.rings[i-1].p) : 0, 0))
    expect(reach[1]).toBeGreaterThan(reach[0])
    expect(reach[1]).toBeGreaterThan(reach[3] + .012)
    const roots = fingers.map(f => f.rings[0].p.x)
    expect(Math.max(...roots) - Math.min(...roots)).toBeGreaterThan(.008)
  }
})

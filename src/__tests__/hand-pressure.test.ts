import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Ray } from '@babylonjs/core/Culling/ray.core'
import { Scene } from '@babylonjs/core/scene'
import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { Lighting } from '../scene/Lighting'
import { ViewBow } from '../scene/ViewBow'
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
    new ViewBow(scene, { moon: V.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    const p = mesh.getVerticesData('position')!,
      flex = mesh.getVerticesData('flex')!,
      tags = mesh.getVerticesData('tailoring')!
    const strings = Array.from({ length: mesh.getTotalVertices() }, (_, i) => i).filter(
      (i) => flex[4 * i + 3] === 4,
    )
    expect(strings.length).toBe(28)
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
              throw Error('Glove intersects the bowstring at ' + pull)
          }
        }
      }
      expect(surface.some(Boolean)).toBe(true)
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
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import type { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE } from '../config/balance'
import { weatherAt, windAt } from '../core/Weather'
import { createTreeline, pineRidges } from '../scene/Treeline'

it('keeps all parallax layers beyond the maze and inside the far plane with a single 16-bit mesh', () => {
  const { positions, indices, shades, crowns } = pineRidges()
  const center = (SIZE * CELL) / 2
  let near = 0,
    middle = 0,
    far = 0,
    minRadius = Infinity,
    maxRadius = 0,
    maxRange = 0
  const cuts = new Set<number>()
  for (let i = 0; i < positions.length; i += 3) {
    const radius = Math.hypot(positions[i] - center, positions[i + 2] - center)
    minRadius = Math.min(minRadius, radius)
    maxRadius = Math.max(maxRadius, radius)
    maxRange = Math.max(maxRange, Math.hypot(radius + center * Math.SQRT2, Math.abs(positions[i + 1]) + 6))
    const slot = (i / 3) * 4
    if (crowns[slot + 3] < 0) continue
    if (radius < 94) near++
    else if (radius > 124) far++
    else middle++
    if (crowns[slot + 3] === 0 && crowns[slot + 2] === 0) {
      cuts.add(Math.floor(8 * crowns[slot]) + 8 * Math.floor(2 * crowns[slot + 1]))
    }
  }
  expect(minRadius).toBeGreaterThan(center * Math.SQRT2)
  expect(maxRadius + center * Math.SQRT2).toBeLessThan(220)
  expect(maxRange).toBeLessThan(220)
  expect(Math.min(near, middle, far)).toBeGreaterThan(1000)
  expect(cuts.size).toBe(16)
  expect(crowns.length).toBe(4 * shades.length)
  expect(shades.length * 3).toBe(positions.length)
  expect(shades.length).toBeLessThan(65536)
  expect(indices.every((i) => i >= 0 && i < shades.length)).toBe(true)
  expect(indices.length % 3).toBe(0)
  expect(indices.length / 3).toBeLessThan(50000)
})

it('samples the wind and the lightning clock on direct and reverse seeks without allocating another mesh', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    let t = 0
    createTreeline(scene, 0, () => t)
    const mat = scene.getMeshByName('pine ridges')!.material! as ShaderMaterial
    for (const stamp of [5.1, 18.68, 128.18, 1.3, 18.68]) {
      t = stamp
      scene.onBeforeRenderObservable.notifyObservers(scene)
      const { weather, wind } = mat.serialize().vectors4Arrays
      const sky = weatherAt(t),
        gale = windAt(t)
      expect(weather).toEqual([sky.moon, sky.rain, sky.flash, t])
      expect(wind.slice(0, 2)).toEqual([gale.x, gale.z])
    }
    expect(scene.meshes).toHaveLength(1)
    expect(
      mat
        .getActiveTextures()
        .map((t) => t.name)
        .some((n) => n.endsWith('/spruce.webp')),
    ).toBe(true)
  } finally {
    engine.dispose()
  }
})

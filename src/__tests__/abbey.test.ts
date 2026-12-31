import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import type { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE } from '../config/balance'
import { weatherAt, windAt } from '../core/Weather'
import { GameSimulation } from '../core/GameSimulation'
import { abbeyGeometry, createAbbey } from '../scene/Abbey'
import { eclipseAt, lunarShadow, midEclipse } from '../scene/Eclipse'
import { createSky, moonDirection } from '../scene/Sky'
import { createTreeline } from '../scene/Treeline'
import { Ravens } from '../scene/Ravens'

it('keeps the cliff, flying buttresses and tower outside the map and inside the far plane', () => {
  const center = (CELL * SIZE) / 2
  for (const yaw of [0, Math.PI / 2, Math.PI, 1.5 * Math.PI, -0.055]) {
    const { positions, normals, surface, uvs, indices } = abbeyGeometry(yaw)
    const count = positions.length / 3
    expect(count).toBeLessThan(65536)
    expect(indices.length / 3).toBeLessThan(25000)
    expect(indices.every((i) => i < count)).toBe(true)
    expect(normals.length).toBe(positions.length)
    expect(uvs.length).toBe(2 * count)
    expect(surface.length).toBe(positions.length)
    let nearest = Infinity,
      farthest = 0,
      highest = -Infinity
    let lit = 0,
      spill = 0,
      pines = 0,
      exposure = 0
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i] - center,
        y = positions[i + 1],
        z = positions[i + 2] - center
      nearest = Math.min(nearest, Math.max(Math.abs(x), Math.abs(z)))
      farthest = Math.max(farthest, Math.hypot(Math.abs(x) + center, Math.abs(y) + 6, Math.abs(z) + center))
      highest = Math.max(highest, y)
      exposure = Math.max(exposure, Math.abs(1 - Math.hypot(normals[i], normals[i + 1], normals[i + 2])))
      if (surface[i + 1] > 0) lit++
      if (surface[i + 1] === 0 && surface[i + 2] > 0) spill++
      if (surface[i + 1] === -2) pines++
    }
    expect(nearest).toBeGreaterThan(center + 3)
    expect(farthest).toBeLessThan(220)
    expect(highest).toBeGreaterThan(35)
    expect(exposure).toBeLessThan(0.00001)
    expect(lit).toBeGreaterThan(100)
    expect(spill).toBeGreaterThan(100)
    expect(pines).toBeGreaterThan(0)
  }
})

it('shares the original stone survey and reacts to the same replay clock with one opaque draw', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    let time = 0
    createAbbey(scene, Math.PI, () => time)
    expect(scene.meshes).toHaveLength(1)
    const mesh = scene.meshes[0]
    expect(mesh.isPickable).toBe(false)
    expect(mesh.subMeshes).toHaveLength(1)
    const material = mesh.material as ShaderMaterial
    expect(material.needAlphaBlending()).toBe(false)
    const maps = material.getActiveTextures()
    for (const image of ['quarry-stone', 'cliff', 'spruce'])
      expect(maps.some((texture) => texture.name.endsWith('/' + image + '.webp'))).toBe(true)
    for (time of [2, 18.68, 128.18, 2]) {
      scene.onBeforeRenderObservable.notifyObservers(scene)
      const { vectors4Arrays, vectors2Arrays, floats } = material.serialize()
      const sky = weatherAt(time)
      const breeze = windAt(time)
      expect(floats.seconds).toBe(time)
      expect(vectors4Arrays.storm[3]).toBe(sky.flash)
      expect(vectors2Arrays.climate).toEqual([sky.moon, sky.rain])
      expect(vectors2Arrays.wind).toEqual([breeze.x, breeze.z])
    }
  } finally {
    engine.dispose()
  }
})

it('follows one live sky through totality, egress and reverse seeks without mutating a parallel replay', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine),
      replay = new Scene(engine)
    const game = new GameSimulation(74)
    const yaw = game.entrance.yaw
    let time = 0
    const clock = () => time
    createSky(scene, yaw, clock)
    createTreeline(scene, yaw, clock)
    createAbbey(scene, yaw, clock)
    new Ravens(scene, game, moonDirection(yaw))
    const materials = ['sky', 'pine ridges', 'abbey over the pass', 'ravens'].map(
      (name) => scene.getMeshByName(name)!.material as ShaderMaterial,
    )
    const observers = scene.onBeforeRenderObservable.observers.length
    for (time of [199, 217, midEclipse, 281, 298, midEclipse, 199]) {
      scene.onBeforeRenderObservable.notifyObservers(scene)
      const phase = eclipseAt(time).asArray()
      for (const material of materials) expect(material.serialize().vectors4.lunarShadow).toEqual(phase)
      expect(lunarShadow(replay).z).toBe(0)
    }
    expect(scene.onBeforeRenderObservable.observers.length).toBe(observers)
  } finally {
    engine.dispose()
  }
})

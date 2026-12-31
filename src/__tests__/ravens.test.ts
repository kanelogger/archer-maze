import { expect, it } from 'vitest'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { GameSimulation } from '../core/GameSimulation'
import { cell } from '../core/maze'
import { windAt } from '../core/Weather'
import { corvid, flightAt, Ravens } from '../scene/Ravens'
import { moonDirection } from '../scene/Sky'

it('models a continuous leading edge, separated flight feathers and a long wedge tail in one mesh', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine),
      mesh = corvid(scene)
    const v = mesh.getVerticesData('position')!,
      n = mesh.getVerticesData('normal')!
    const plumes = mesh.getVerticesData('plumes')!,
      indices = mesh.getIndices()!
    expect(mesh.subMeshes).toHaveLength(1)
    expect(indices.length / 3).toBeLessThan(850)
    expect(indices.every((i) => i < mesh.getTotalVertices())).toBe(true)
    let width = 0,
      fore = 0,
      aft = 0,
      normals = 0
    const wing = [0, 0]
    for (let i = 0; i < v.length / 3; i++) {
      width = Math.max(width, Math.abs(v[3 * i]))
      fore = Math.max(fore, v[3 * i + 2])
      aft = Math.min(aft, v[3 * i + 2])
      normals = Math.max(normals, Math.abs(1 - Math.hypot(n[3 * i], n[3 * i + 1], n[3 * i + 2])))
      if (plumes[4 * i + 1] === 1 && plumes[4 * i] !== 0) wing[Number(plumes[4 * i] > 0)]++
    }
    expect(wing).toEqual([20, 20])
    expect(width * 2).toBeGreaterThan(1.1)
    expect(width * 2).toBeLessThan(1.3)
    expect(fore - aft).toBeGreaterThan(0.56)
    expect(fore - aft).toBeLessThan(0.7)
    expect(normals).toBeLessThan(0.0001)
  } finally {
    engine.dispose()
  }
})

it('aligns the bird with the tangent of the turn, retaining its crosswind drift in world space', () => {
  const flight = {
    start: { x: 17, y: 4.2, z: 34 },
    angle: 2.5,
    phase: 3.1,
    speed: 8.14,
    lift: 4.07,
    bend: -1.71,
    size: 1.1,
    born: 9.74,
  }
  const wind = windAt(flight.born)
  for (const age of [0.04, 0.21, 0.49, 0.93, 1.51, 2.88, 4.77, 6.3]) {
    const t = flight.born + age
    const a = flightAt(flight, t - 0.0001),
      b = flightAt(flight, t + 0.0001),
      p = flightAt(flight, t)
    const drift = 0.42 * (1 - (1 - age / 0.78) * Math.exp(-age / 0.78))
    const dx = (b.x - a.x) / 0.0002 - drift * wind.x,
      dz = (b.z - a.z) / 0.0002 - drift * wind.z
    const error = Math.atan2(dx, dz) - p.heading
    expect(Math.cos(error)).toBeGreaterThan(0.99999)
    expect(Math.abs(p.bank)).toBeLessThan(Math.PI / 2)
    expect(p.effort).toBeGreaterThan(0)
    expect(p.effort).toBeLessThanOrEqual(1)
  }
})

it.each([
  [1, 1, Math.PI / 2, 620],
  [574, 0, -Math.PI / 2, 174],
  [42, 1, Math.PI, 164],
])('lifts from real parapets and separates the two flight paths at the turn on seed %i', (seed, plaza, yaw, tick) => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine),
      game = new GameSimulation(seed)
    const gong = game.chimes.plates.find((p) => p.plaza === plaza && p.yaw === yaw)!
    expect(gong).toBeDefined()
    const flock = new Ravens(scene, game, moonDirection(game.entrance.yaw))
    game.tick = tick
    const event = { type: 'chime', actor: 0, ...gong } as const
    flock.event(event)
    const memory = flock.capture()
    expect(memory.paths.length).toBeLessThanOrEqual(18)
    expect(memory.paths.length).toBeGreaterThan(6)
    for (const f of memory.paths) expect(game.maze.walls[cell(f.start)]).toBe(1)
    let nearest = Infinity
    for (let k = 0; k < 432; k++) {
      const samples = memory.paths.map((p) => flightAt(p, game.time + k / 60)).filter((p) => p.size > 0.1)
      for (let i = 0; i < samples.length; i++)
        for (let j = 0; j < i; j++) {
          const a = samples[i],
            b = samples[j]
          nearest = Math.min(nearest, (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2)
        }
    }
    expect(Math.sqrt(nearest)).toBeGreaterThan(0.55)
    flock.resetFilm()
    flock.event({ ...event, actor: 7 })
    expect(flock.capture()).toEqual(memory)
    // A low display rate can present an earlier impact two steps late.
    // It must not replace the recorded flock with a different launch.
    flock.resetFilm()
    game.chimes.hear(event, tick)
    game.tick += 2
    flock.event(event)
    expect(flock.capture()).toEqual(memory)
  } finally {
    engine.dispose()
  }
})

it('reuses one bounded instance buffer across chimes and restores the same visible flight after a seek', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine),
      g = new GameSimulation(574)
    const plate = g.chimes.plates[0]
    new FreeCamera('eye', new Vector3(plate.x, 1.52, plate.z), scene)
    const flock = new Ravens(scene, g, moonDirection(g.entrance.yaw))
    const mesh = scene.getMeshByName('ravens') as Mesh
    const chime = { type: 'chime', actor: 0, ...plate } as const
    g.tick = 174
    const record = flock.capture()
    flock.event({ ...chime, type: 'impact' })
    expect(flock.capture()).toEqual(record)
    flock.event(chime)
    const initial = flock.capture()
    flock.event(chime)
    expect(flock.capture()).toEqual(initial)
    const sample = () => {
      flock.render(3.76, false)
      // Babylon can release its CPU copy after a direct upload. Read
      // the live batch that supplied that upload, not the driver cache.
      const { matrices, colors } = flock['flock'].staticInstances()
      return [matrices.slice(0, mesh.thinInstanceCount * 16), colors.slice(0, mesh.thinInstanceCount * 4)]
    }
    const start = sample()
    const buffer = mesh.getVertexBuffer('world0')
    expect(mesh.thinInstanceCount).toBeGreaterThan(8)
    for (let i = 0; i < 12; i++) {
      g.tick += 60
      flock.event(chime)
      flock.render(g.time, false)
      expect(mesh.thinInstanceCount).toBeLessThanOrEqual(54)
      expect(flock.capture().paths.length).toBeLessThanOrEqual(54)
    }
    expect(scene.meshes).toHaveLength(1)
    expect(mesh.getVertexBuffer('world0')).toBe(buffer)
    flock.render(g.time + 8.5, false)
    expect(mesh.isEnabled()).toBe(false)
    expect(flock.capture().paths).toHaveLength(0)
    flock.render(g.time + 9, false)
    expect(mesh.isEnabled()).toBe(false)
    flock.resetFilm(initial)
    expect(sample()).toEqual(start)
    flock.resetFilm()
    expect(flock.capture()).toEqual(record)
  } finally {
    engine.dispose()
  }
})

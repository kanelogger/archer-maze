import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { GRAVITY, MAX_CHARGE, RESPAWN, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import type { Arrow } from '../core/types'
import { Effects, arrowScale, contactNormal, displayArrow, trailPoint } from '../scene/Effects'

it('hands the arrow off at the animated tip without moving the collision body or crossing stone', () => {
  const maze = { walls: new Uint8Array(SIZE * SIZE), plazas: [], open: [] }
  const a: Arrow = {
    id: 52,
    owner: 0,
    damage: 1,
    x: 8.7,
    z: 7 + STEP * 20,
    y: 1.32,
    velocity: { x: 0, y: 0, z: 20 },
    age: STEP,
  }
  const before = structuredClone(a)
  const hand = { x: 9.2, y: 1.48, z: 7.4 }
  expect(displayArrow(a, 0, maze, hand)).toMatchObject(hand)
  expect(displayArrow(a, 0.5, maze).z).toBeCloseTo(7 + STEP * 10)
  maze.walls[SIZE + 2] = 1
  expect(displayArrow(a, 0, maze, hand).x).toBe(8.7)
  expect(a).toEqual(before)
  expect(displayArrow({ ...a, age: 0.21 }, 1, maze, hand)).toEqual({ ...a, age: 0.21 })
})

it('attenuates both the shaft and its wake using the entire segment near the camera', () => {
  const eye = { x: 0, y: 1.4, z: 0 }
  const a = { x: -0.45, y: 1.4, z: 0.1 }
  const b = { x: 0.45, y: 1.4, z: 0.1 }
  expect(arrowScale(eye, a, b)).toBe(0)
  expect(arrowScale(eye, a, a)).toBeGreaterThan(0)
  expect(arrowScale(eye, b, b)).toBeGreaterThan(0)
  expect(arrowScale(eye, eye, eye)).toBe(0)
  let previous = 0
  for (let i = 1; i <= 300; i++) {
    const z = i / 100
    const scale = arrowScale(eye, { ...a, z }, { ...b, z })
    expect(scale).toBeGreaterThanOrEqual(previous)
    expect(scale).toBeLessThanOrEqual(z / 2.8 + 1e-8)
    previous = scale
  }
  expect(previous).toBe(1)
  expect(arrowScale(undefined, a, b)).toBe(1)
})

it('ejects debris away from the contact surface, including diagonal corner contacts', () => {
  const maze = { walls: new Uint8Array(SIZE * SIZE), open: [], plazas: [] }
  maze.walls[SIZE * 2 + 2] = 1
  expect(contactNormal(maze, { x: 8.84, y: 2, z: 10 })).toEqual({ x: -1, y: 0, z: 0 })
  expect(contactNormal(maze, { x: 10, y: 1, z: 13.66 })).toEqual({ x: 0, y: 0, z: 1 })
  expect(contactNormal(maze, { x: 8.84, y: 0, z: 10 })).toEqual({ x: 0, y: 1, z: 0 })
  const corner = contactNormal(maze, { x: 8.84, y: 2, z: 8.84 })
  expect(corner.x).toBeCloseTo(-Math.SQRT1_2)
  expect(corner.z).toBeCloseTo(-Math.SQRT1_2)
})

it('reconstructs a ballistic wake without extending behind the release point', () => {
  const t = 0.2
  const arrow: Arrow = {
    x: 2 + 40 * t,
    y: 1 + 2 * t - (GRAVITY * t * t) / 2,
    z: 4 - 5 * t,
    velocity: { x: 40, y: 2 - GRAVITY * t, z: -5 },
    age: t,
    id: 42,
    damage: 1,
    owner: 0,
  }
  expect(trailPoint(arrow, 0.5).x).toBeCloseTo(2)
  expect(trailPoint(arrow, 0.5).y).toBeCloseTo(1)
  expect(trailPoint(arrow, 0.5).z).toBeCloseTo(4)
  expect(trailPoint(arrow, 0.1).y).toBeCloseTo(1.2 - 0.005 * GRAVITY)
})

it.each([1, 1.5])('lifts a sparse dust band from knee to chest during the dissolve at scale %s', (scale) => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(1)
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const player = game.actors[0]
    player.scale = scale
    effects.render(STEP)
    player.hp = 0
    player.scale = 1 // the score resets on death but the rig retains the old size
    const gold = scene.getMeshByName('fx-gold') as Mesh
    let matrices: Float32Array
    function sample(seconds: number) {
      player.respawn = RESPAWN - seconds
      effects.render(STEP)
      if (!gold.isEnabled()) return []
      // Batch streams into the original array after the first submission.
      matrices ??= gold.getVertexBuffer('world0')!.getData() as Float32Array
      return Array.from({ length: gold.thinInstanceCount }, (_, i) => matrices[16 * i + 13] / scale)
    }
    expect(sample(.42)).toEqual([])
    const knees = sample(.53)
    const chest = sample(.73)
    expect(knees.length).toBeGreaterThan(0)
    expect(chest.length).toBeGreaterThan(0)
    expect(Math.max(...knees)).toBeLessThan(.36)
    expect(Math.min(...chest)).toBeGreaterThan(.53)
    expect(Math.max(...chest)).toBeLessThan(.95)
    for (let frame = 26; frame < 50; frame++) expect(sample(frame * STEP).length).toBeLessThanOrEqual(12)
    expect(sample(.83)).toEqual([])
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('layers impact, armor, pickup, charge and release effects with a fixed set of scene resources', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(1)
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const resources = () => [scene.meshes.length, scene.materials.length, scene.textures.length]
    const baseline = resources()
    const player = game.actors[0]
    const { x, z } = player
    const active = (name: string) => {
      const mesh = scene.getMeshByName('fx-' + name) as Mesh
      return mesh.isEnabled() ? mesh.thinInstanceCount : 0
    }
    effects.event({ actor: 0, type: 'hurt', x, z, value: 1, armorLost: 1, armorBroken: true })
    effects.render(STEP)
    expect(active('ice')).toBeGreaterThan(0)
    expect(active('shards')).toBeGreaterThan(0)
    expect(active('red')).toBe(0)
    const cracked = active('ice')
    game.tick += 15
    effects.render(STEP)
    expect(active('ice')).toBeLessThan(cracked)
    effects.event({ actor: 0, type: 'hurt', x, z, value: 2, armorLost: 1, armorBroken: true })
    effects.event({ actor: 0, type: 'impact', x, y: 0, z })
    effects.render(STEP)
    expect(active('red')).toBeGreaterThan(0)
    expect(active('gold')).toBeGreaterThan(0)
    for (let i = 0; i < 30; i++) {
      for (const type of ['xp', 'kill', 'power', 'level'] as const) {
        effects.event({ actor: 0, type, x, z, power: 'growth' })
      }
      game.tick++
      effects.render(STEP)
    }
    game.tick += 60
    effects.render(STEP)
    expect(scene.meshes.every((mesh) => !mesh.isEnabled())).toBe(true)
    player.hp = 0
    effects.event({ actor: 0, type: 'hurt', x, z, value: 1, hit: { x: x + 0.42, y: 1.38, z } })
    effects.render(STEP)
    expect(active('gold')).toBe(4)
    game.tick += 12
    effects.render(STEP)
    expect(active('gold')).toBe(0)
    player.hp = player.maxHp
    player.charge = MAX_CHARGE
    effects.render(STEP, { x, y: 1.3, z })
    expect(active('gold')).toBeGreaterThan(0)
    game.tick += 60 // previous red hit fragments must not contaminate the arrow palette
    game.arrows.push({ x, y: 1, z, age: 0.2, id: 1, owner: 0, damage: 2, velocity: { x: 0, y: 0.2, z: 45 } })
    effects.render(STEP)
    expect(active('shaft')).toBe(1)
    expect(active('red')).toBeGreaterThan(1)
    // A segment across the camera must not grow into a screen-wide rod.
    // Moving the camera alone reveals it again without moving the arrow.
    const eye = new FreeCamera('eye', new Vector3(x, 1, z - 0.495), scene)
    scene.activeCamera = eye
    const savedArrow = JSON.stringify(game.arrows[0])
    effects.render(STEP)
    expect(active('shaft')).toBe(0)
    const glowTint = () => {
      const mesh = scene.getMeshByName('fx-red') as Mesh
      return (mesh.getVertexBuffer('instanceColor')!.getData() as Float32Array)[0]
    }
    eye.position.z = z - 1.7
    effects.render(STEP)
    const closeTint = glowTint()
    expect(closeTint).toBeGreaterThan(.2)
    eye.position.z = z - 5
    effects.render(STEP)
    expect(glowTint()).toBeGreaterThan(closeTint)
    expect(active('shaft')).toBe(1)
    expect(JSON.stringify(game.arrows[0])).toBe(savedArrow)
    expect(resources()).toEqual(baseline)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('renders alternating 3D glowing slash arcs that tint crimson with claw and fade within 0.18s', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(1, false, 'assassin')
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const resources = () => [scene.meshes.length, scene.materials.length, scene.textures.length]
    const baseline = resources()
    const p = game.actors[0]
    const active = (name: string) => {
      const mesh = scene.getMeshByName('fx-' + name) as Mesh
      return mesh.isEnabled() ? mesh.thinInstanceCount : 0
    }
    effects.event({ type: 'slash', actor: 0, x: p.x, z: p.z, y: 1.24, yaw: 0, side: 1 })
    game.tick += 4
    effects.render(STEP)
    const iceRight = active('ice')
    expect(iceRight).toBeGreaterThan(10)
    expect(active('red')).toBe(0)
    const iceMesh = scene.getMeshByName('fx-ice') as Mesh
    const iceMatrices = iceMesh.getVertexBuffer('world0')!.getData() as Float32Array
    const rightX = iceMatrices[12]
    const rightY = iceMatrices[13]

    // Fade cleanly past 0.18s.
    game.tick += 10
    effects.render(STEP)
    expect(active('ice')).toBe(0)

    // Opposite side mirrors horizontally while matching vertical height (true X-slash).
    effects.event({ type: 'slash', actor: 0, x: p.x, z: p.z, y: 1.24, yaw: 0, side: -1 })
    game.tick += 4
    effects.render(STEP)
    expect(iceMatrices[12] - p.x).toBeCloseTo(-(rightX - p.x), 3)
    expect(iceMatrices[13]).toBeCloseTo(rightY, 3)

    // Claw shifts the slash crescent to crimson (red batch).
    game.tick += 10
    p.claw = true
    effects.event({ type: 'slash', actor: 0, x: p.x, z: p.z, y: 1.24, yaw: 0, side: 1 })
    game.tick += 4
    effects.render(STEP)
    expect(active('red')).toBeGreaterThan(10)
    expect(active('ice')).toBe(0)
    expect(resources()).toEqual(baseline)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('tracks living attacker horizontal sprint on slash arcs, stops following after death, and steepens tilt in 1P close view', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(1, false, 'assassin')
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const p = game.actors[0]
    const originX = p.x
    const originZ = p.z
    const iceMesh = scene.getMeshByName('fx-ice') as Mesh
    let data: Float32Array
    const sampleArc = () => {
      const count = iceMesh.isEnabled() ? iceMesh.thinInstanceCount : 0
      data ??= iceMesh.getVertexBuffer('world0')!.getData() as Float32Array
      let minY = Infinity,
        maxY = -Infinity,
        sumX = 0,
        maxWidth = 0
      for (let i = 0; i < count; i++) {
        const m = data.subarray(i * 16, i * 16 + 16)
        const x = m[12]
        const y = m[13]
        const sx = Math.hypot(m[0], m[1], m[2])
        const sy = Math.hypot(m[4], m[5], m[6])
        sumX += x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
        maxWidth = Math.max(maxWidth, sx, sy)
      }
      return { count, avgX: sumX / count, spanY: maxY - minY, maxWidth }
    }

    // 3rd-person slash at spawn origin.
    effects.event({ type: 'slash', actor: 0, x: originX, z: originZ, y: 1.24, yaw: 0, side: 1 })
    game.tick += 4
    effects.render(STEP, undefined, 1, 0)
    const base = sampleArc()
    expect(base.count).toBeGreaterThan(10)

    // Sprint 1.0 m along +X while alive: arc follows ~90% horizontally.
    p.x = originX + 1.0
    effects.render(STEP, undefined, 1, 0)
    const sprinting = sampleArc()
    expect(sprinting.avgX - base.avgX).toBeCloseTo(0.9, 2)

    // 1P close view (closeMix > 0.5) steepens diagonal pitch & thickens bands.
    effects.render(STEP, undefined, 1, 1)
    const closeView = sampleArc()
    expect(closeView.spanY).toBeGreaterThan(sprinting.spanY * 1.4)
    expect(closeView.maxWidth).toBeGreaterThan(sprinting.maxWidth)

    // Dead actor teleporting to respawn must NOT drag the slash arc across the map.
    p.hp = 0
    p.x = originX + 20
    effects.render(STEP, undefined, 1, 0)
    const afterDeath = sampleArc()
    expect(afterDeath.avgX).toBeCloseTo(base.avgX, 2)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { ASSASSIN_RANGE, GRAVITY, MAX_CHARGE, RADIUS, RESPAWN, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import type { Arrow } from '../core/types'
import { bladeStroke, contactDelay, contactLight, strokeContacts } from '../scene/BladeStroke'
import { Effects, arrowScale, contactNormal, displayArrow, drawGlint, stoneStrike, trailPoint } from '../scene/Effects'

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
    // The longer reach now clips the wall at this seed's spawn point.
    // A plaza isolates translation of the wrist from wall clipping below.
    Object.assign(p, center(game.maze.plazas[0]))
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

    // 3rd-person slash in the plaza.
    effects.event({ type: 'slash', actor: 0, x: originX, z: originZ, y: 1.24, yaw: 0, side: 1 })
    game.tick += 4
    effects.render(STEP, undefined, 1, 0)
    const base = sampleArc()
    expect(base.count).toBeGreaterThan(10)
    const leadingEdge = Math.max(...Array.from({ length: base.count }, (_, i) =>
      Math.hypot(data[16 * i + 12] - originX, data[16 * i + 14] - originZ)))
    expect(leadingEdge).toBeCloseTo(ASSASSIN_RANGE - RADIUS, 1)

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

it('sweeps the blade trail on the interpolated wrist clock and clips every band before a wall', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(1, false, 'assassin')
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const p = game.actors[0]
    const wall = 18
    game.maze.walls.fill(0)
    for (let x = 0; x < SIZE; x++) game.maze.walls[4 * SIZE + x] = 1
    Object.assign(p, { x: 13.5, z: wall - p.radius })
    effects.event({ type: 'slash', actor: p.id, x: p.x, z: p.z, yaw: 0, side: 1 })
    game.tick += 2
    effects.render(STEP, undefined, 0)
    expect(scene.getMeshByName('fx-ice')!.isEnabled()).toBe(false)
    game.tick += 5
    effects.render(STEP)
    for (const name of ['fx-ice', 'fx-gold']) {
      const mesh = scene.getMeshByName(name) as Mesh
      expect(mesh.isEnabled()).toBe(true)
      const data = mesh.getVertexBuffer('world0')!.getData() as Float32Array
      for (let i = 0; i < mesh.thinInstanceCount * 16; i += 16) {
        const depth = (Math.abs(data[i + 2]) + Math.abs(data[i + 6]) + Math.abs(data[i + 10])) * 0.5
        expect(data[i + 14] + depth).toBeLessThan(wall)
      }
    }
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('sends collected crystal glints from their last position to a moving player, then retires them', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(19, false, 'assassin')
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const p = game.actors[0]
    Object.assign(p, center(game.maze.plazas[0]))
    game.orbs.length = game.crystals.length = 0
    const crystal = { x: p.x - .64, z: p.z, value: 25, age: 2, natural: false, id: 444 }
    game.crystals.push(crystal)
    game.step()
    const gain = game.events.find(e => !e.actor && e.type === 'xp')!
    expect(gain.crystal).toEqual(crystal)
    effects.event(gain)
    const mesh = scene.getMeshByName('fx-gold') as Mesh
    let data: Float32Array
    const sample = () => {
      effects.render(STEP)
      expect(mesh.isEnabled()).toBe(true)
      data ??= mesh.getVertexBuffer('world0')!.getData() as Float32Array
      return data[12]
    }
    game.tick += 2
    expect(Math.abs(sample() - crystal.x)).toBeLessThan(.4)
    p.x += 1.1
    game.tick += 8
    expect(sample()).toBeGreaterThan(p.x - .75)
    game.tick += 4
    effects.render(STEP)
    expect(mesh.isEnabled()).toBe(false)
  } finally {
    engine.dispose()
  }
})

it('times sparks to the passing edge across both blades, even through a yaw wrap', () => {
  for (const yaw of [-3.1, 1.2, 3.06]) {
    for (const side of [1, -1]) {
      const origin = { x: 12, z: 18 }
      for (let j = 0; j <= 20; j++) {
        const t = j / 20
        const angle = yaw + side * (.5 - t) * Math.PI / 2
        const p = { x: 12 + Math.sin(angle) * 3.6, z: 18 + Math.cos(angle) * 3.6 }
        const delay = contactDelay(origin, yaw, side, p)
        expect(bladeStroke(delay).cut).toBeCloseTo(t, 8)
      }
    }
  }
})

it('concentrates a cleave on the impacted sector without shortening the swing on a miss', () => {
  const slash = { actor: 0, type: 'slash', x: 0, z: 0, side: 1 } as const
  const miss = strokeContacts(slash, 0, [])
  expect(miss).toEqual({ first: 0, last: 1, radius: ASSASSIN_RANGE - RADIUS })
  const hurt = { type: 'hurt', actor: 1, source: 0, x: 0, z: 2, hit: { x: 0, y: 1, z: 1.58 } } as const
  const hit = strokeContacts(slash, 0, [hurt, { ...hurt, source: 2, x: 2 }])
  expect(hit.radius).toBeCloseTo(1.62)
  expect(contactLight(.5, hit.first, hit.last)).toBe(1)
  expect(contactLight(.15, hit.first, hit.last)).toBe(0)
  const pair = strokeContacts(slash, 0, [hurt, { ...hurt, actor: 2, x: -2 }])
  expect(contactLight(.98, pair.first, pair.last)).toBe(1)
  expect(contactLight(.15, pair.first, pair.last)).toBe(0)
})

it('shows one finishing flash if an arrow kills a target before the delayed blade breaks its armor', () => {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(1, false, 'assassin')
    game.actors.length = 3
    const [player, target, archer] = game.actors
    Object.assign(player, center(game.maze.plazas[0]), { yaw: 0 })
    Object.assign(target, { x: player.x, z: player.z + 2, hp: 1, armor: 2, armorTime: 7 })
    Object.assign(archer, { x: player.x, z: player.z + 5 })
    game.orbs.length = game.crystals.length = 0
    game.step({ move: { x: 0, z: 0 }, yaw: 0, pitch: 0, pressed: true, draw: false, release: false })
    const blade = game.events.find((e) => e.type === 'hurt')!
    expect(blade).toMatchObject({ actor: target.id, source: player.id, armorBroken: true })
    expect(target.hp).toBe(1)
    game.arrows.push({
      id: 901, owner: archer.id, age: 0.1, damage: 1, x: target.x, y: 1.3, z: target.z + 1,
      velocity: { x: 0, y: 0, z: -48 },
    })
    game.step()
    const arrow = game.events.find((e) => e.type === 'hurt')!
    expect(target.hp).toBe(0)
    const scene = new Scene(engine)
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const gold = scene.getMeshByName('fx-gold') as Mesh
    // Isolate the two contact flashes from the kill's separate death pulse.
    effects.event(arrow)
    effects.render(STEP)
    expect(gold.thinInstanceCount).toBe(4)
    game.tick += 4
    effects.event(blade)
    effects.render(STEP)
    expect(gold.thinInstanceCount).toBe(4)
    expect(scene.getMeshByName('fx-ice')!.isEnabled()).toBe(true)
    expect(arrow).toMatchObject({ lethal: true })
    expect(blade).toMatchObject({ lethal: false })
  } finally {
    engine.dispose()
  }
})

it('renders distinct arrow tiers (ice/gold/red) and adds extra gold sparks on charged hurt events', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const game = new GameSimulation(1)
    const effects = new Effects(scene, game, new GlowLayer('test', scene))
    const player = game.actors[0]
    const { x, z } = player
    const count = (name: string) => {
      const mesh = scene.getMeshByName(`fx-${name}`) as Mesh
      return mesh.isEnabled() ? mesh.thinInstanceCount : 0
    }

    // Normal arrow -> ice trail + 1 brass arrowhead collar in gold
    game.arrows.push({ id: 1, owner: 0, damage: 1, claw: false, charged: false, x, y: 1, z, age: 0.2, velocity: { x: 0, y: 0, z: 30 } })
    effects.render(STEP)
    expect(count('ice')).toBeGreaterThan(0)
    expect(count('gold')).toBe(1)
    expect(count('red')).toBe(0)

    // Full-charge arrow without claw -> gold trail + brass collar (> 1 gold)
    game.arrows.length = 0
    game.arrows.push({ id: 2, owner: 0, damage: 2, claw: false, charged: true, x, y: 1, z, age: 0.2, velocity: { x: 0, y: 0, z: 48 } })
    effects.render(STEP)
    expect(count('gold')).toBeGreaterThan(1)
    expect(count('ice')).toBe(0)
    expect(count('red')).toBe(0)

    // Claw arrow (full-charge) -> red trail + gold ember accents
    game.arrows.length = 0
    game.arrows.push({ id: 3, owner: 0, damage: 3, claw: true, charged: true, x, y: 1, z, age: 0.2, velocity: { x: 0, y: 0, z: 48 } })
    effects.render(STEP)
    expect(count('red')).toBeGreaterThan(0)
    expect(count('gold')).toBeGreaterThan(0)
    expect(count('ice')).toBe(0)

    // Extra gold hit sparks on charged non-lethal hurt vs normal non-lethal hurt
    game.arrows.length = 0
    effects.event({ type: 'hurt', actor: 0, x, z, value: 1, hit: { x: x + 0.4, y: 1.2, z } })
    effects.render(STEP)
    const normalGold = count('gold')

    game.tick += 60
    effects.render(STEP)
    effects.event({ type: 'hurt', actor: 0, x, z, value: 2, charged: true, hit: { x: x + 0.4, y: 1.2, z } })
    effects.render(STEP)
    const chargedGold = count('gold')
    expect(chargedGold).toBeGreaterThan(normalGold)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('sheds fewer stone chips on a glancing shot and carries sparks along the impact plane', () => {
  const n = { x: -1, y: 0, z: 0 }
  const scrape = stoneStrike(n, { x: 4, y: -1, z: 44 })
  const direct = stoneStrike(n, { x: 44, y: 0, z: 0 })
  expect(scrape.force).toBeLessThan(direct.force)
  expect(scrape.drift!.x).toBe(0)
  expect(scrape.drift!.z).toBeGreaterThan(5)
  expect(direct.drift!.z).toBe(0)
})

it('shows a glint only on visible drawn arrows facing the player, including around corners', () => {
  const g = new GameSimulation(4)
  const [viewer, bot] = g.actors
  g.maze.walls.fill(0)
  Object.assign(viewer, center(SIZE * 6 + 5))
  Object.assign(bot, center(SIZE * 3 + 5), { yaw: 0, charge: .4, charging: true })
  const tip = { x: bot.x, z: bot.z + .95, y: 1.5 }
  expect(drawGlint(g.maze, viewer, bot, tip)).toBeGreaterThan(0)
  bot.yaw = Math.PI / 2
  expect(drawGlint(g.maze, viewer, bot, tip)).toBe(0)
  bot.yaw = 0
  bot.charging = false
  expect(drawGlint(g.maze, viewer, bot, tip)).toBe(0)
  bot.charging = true
  g.maze.walls[SIZE * 4 + 5] = 1
  expect(drawGlint(g.maze, viewer, bot, tip)).toBe(0)
  expect(drawGlint(g.maze, viewer, bot, { ...tip, z: viewer.z - 1 })).toBe(0)
})

it('reflects the closest unoccluded lantern and keeps the glyph in the low bits of a float32', async () => {
  const { relicProbe } = await import('../scene/Relics')
  const g = new GameSimulation(8)
  g.maze.walls.fill(0)
  const p = { x: 8, y: .7, z: 7 }
  const concealed = { x: 9.4, y: 2.36, z: 7 }
  const lamp = { x: 5, y: 2.54, z: 8 }
  const lamps = [lamp, concealed]
  expect(relicProbe(g.maze, lamps, p)).toBe(relicProbe(g.maze, [concealed], p))
  g.maze.walls[SIZE + 2] = 1
  expect(relicProbe(g.maze, [concealed], p)).toBe(0)
  const packed = Math.fround(relicProbe(g.maze, lamps, p) * 8 + 5)
  const code = Math.floor(packed / 8)
  expect(packed % 8).toBe(5)
  expect(code % 256).toBe(128 - 75)
  expect(Math.floor(code / 256) % 256).toBe(128 + 25)
  expect(Math.floor(code / 65536)).toBe(12)
})

it('reconstructs the same bow shelf from later frames and cloned arrow rows without retaining source objects',async()=>{
  const { flightSample, mountShot, shotMount }=await import('../scene/Effects')
  const g=new GameSimulation(574)
  const p=g.actors[0]
  const fx={type:'shot' as const,actor:0,x:p.x,z:p.z,y:1.32}
  const nock={x:p.x-.12,y:1.52,z:p.z+.035}
  const tip={x:nock.x+.95,y:1.49,z:nock.z}
  mountShot(fx,tip,nock)
  const anchor=shotMount(fx)!
  expect(anchor.tip).toEqual(tip)
  expect(anchor.tip).not.toBe(tip)
  expect(anchor.nock).not.toBe(nock)
  for(const t of [1,2,3,4,7]){
    const a=t*STEP
    const row={id:230,owner:0,damage:2,x:p.x+.4+48*a,z:p.z,y:1.32-.5*GRAVITY*a*a,
      velocity:{x:48,y:-GRAVITY*a,z:0},age:a}
    const back=flightSample(row,a,g.maze,anchor.tip,anchor.nock)
    expect(back.x).toBeCloseTo(tip.x,7)
    expect(back.y).toBeCloseTo(tip.y,7)
    expect(back.velocity.y/back.velocity.x).toBeCloseTo((tip.y-nock.y)/.95,6)
    if(t>=4)expect(displayArrow(row,1,g.maze,tip,nock)).toEqual(row)
  }
})

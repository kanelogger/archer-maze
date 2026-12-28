import { afterEach, expect, it, vi } from 'vitest'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Scene } from '@babylonjs/core/scene'
import { CELL, CRYSTALS, DROP_DELAY, SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { crystalPose, orbPose } from '../scene/Crystal'
import { Lighting } from '../scene/Lighting'

let engine: NullEngine
afterEach(() => {
  engine.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup() {
  engine = new NullEngine()
  vi.stubGlobal('Path2D', class { rect() {} })
  vi.spyOn(engine, 'createCanvas').mockReturnValue({
    getContext: () => ({ fillRect() {}, fill() {} }),
  } as unknown as ReturnType<NullEngine['createCanvas']>)
  const scene = new Scene(engine)
  const game = new GameSimulation(3172742380)
  game.orbs.length = game.crystals.length = 0
  const light = new Lighting(scene, game, new Texture(null, scene))
  return { light, game, scene }
}

it('keeps the quiver contact shadow on the correct cloak through role changes and crossings', () => {
  const { light, game } = setup()
  const coat = light.surface('cloak')
  const [player, rival] = game.actors
  const masks = () => {
    light.update(game.actors)
    return coat.serialize().floatsArrays.quivers
  }
  expect(masks()).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
  game.setPlayerRole('assassin')
  Object.assign(rival, { x: player.x, z: player.z })
  expect(masks()).toEqual([0, 1, 1, 1, 1, 1, 1, 1])
  rival.hp = 0
  expect(masks()).toEqual([0, 0, 1, 1, 1, 1, 1, 1])
})

it('keeps first-person hands out of direct moonlight behind a parapet and rejects hidden lamps', () => {
  const { light, game } = setup()
  const player = game.actors[0]
  const centre = 9.5 * CELL
  Object.assign(player, { x: centre, z: centre })
  game.maze.walls.fill(0)
  const { x, z } = light.moon
  const dx = Math.sign(x) * Number(Math.abs(x) > Math.abs(z))
  const dz = Math.sign(z) * Number(Math.abs(z) > Math.abs(x))
  const wall = (9 + dz) * SIZE + 9 + dx
  light.update(game.actors)
  expect(light.handSun).toBeCloseTo(1)
  game.maze.walls[wall] = 1
  light.update(game.actors)
  expect(light.handSun).toBe(0)
  // A nearby lamp on the opposite face of the wall still illuminates the
  // world. Its light must not bleed through the bow or either dagger.
  player.x += 1.85 * dx
  player.z += 1.85 * dz
  const hidden = { x: centre + 7 * dx, y: 2, z: centre + 7 * dz }
  const visible = { x: centre - dx, y: 2, z: centre - dz }
  light.lamps.push(hidden, visible)
  light.update(game.actors)
  expect(light.handLamps.slice(0, 3)).toEqual([visible.x, visible.y, visible.z])
  expect(light.handLamps[3]).toBeGreaterThan(0)
  expect(light.handLamps[7]).toBe(0)
  game.maze.walls[wall] = 0
  light.update(game.actors)
  expect(light.handLamps[7]).toBeGreaterThan(0)
  light.lamps.length = 0
  light.update(game.actors)
  expect(light.handLamps.every(value => value === 0)).toBe(true)
})

it('projects the green and violet drops at the rendered height and fades them out with their glass', () => {
  const { light, game } = setup()
  const paving = light.surface('paving')
  const calls = vi.spyOn(paving, 'setArray3')
  const { x, z } = game.actors[0]
  game.maze.walls.fill(0)
  game.orbs.push({ id: 8, kind: 'armor', x, z })
  const green = { id: 1, natural: false, age: DROP_DELAY / 2, value: 5, x: x + 1, z }
  const violet = { ...green, id: 2, value: 10, age: DROP_DELAY, x: x + 2 }
  game.crystals.push(green, violet)
  game.tick = 32
  const sample = () => {
    light.update(game.actors)
    const [name, values] = calls.mock.calls.at(-1)!
    expect(name).toBe('radiance')
    return { rgb: [...values], positions: paving.serialize().vectors4Arrays.emitters }
  }
  const { rgb, positions } = sample()
  expect(positions[1]).toBeCloseTo(orbPose(game.orbs[0], game.time).y)
  expect(positions[5]).toBeCloseTo(crystalPose(green, game.time).y)
  expect(positions[5]).toBeGreaterThan(1.7)
  expect(positions[9]).toBeCloseTo(crystalPose(violet, game.time).y)
  expect(rgb[4]).toBeGreaterThan(Math.max(rgb[3], rgb[5]))
  expect(rgb[8]).toBeGreaterThan(rgb[6])
  expect(rgb[6]).toBeGreaterThan(rgb[7])
  expect(light.handColors.slice(0, 9)).toEqual(rgb.slice(0, 9))
  violet.age = CRYSTALS.ttl - 0.5
  expect(sample().rgb[8]).toBeCloseTo(rgb[8] * 0.5)
  violet.age = CRYSTALS.ttl
  expect(sample().rgb.slice(6).every(v => v === 0)).toBe(true)
})

it('instinctively closes the eyes on a hit to the body, keeping a shielded glance steady', () => {
  const { light, game } = setup()
  const skin = light.surface('skin')
  const a = game.actors[1]
  Object.assign(a, { x: game.actors[0].x + 1, z: game.actors[0].z })
  const blink = (tick: number) => {
    game.tick = tick
    light.update(game.actors)
    return skin.serialize().floatsArrays.blink[a.id]
  }
  const hit = { type: 'hurt', actor: a.id, x: a.x, z: a.z, value: 2 } as const
  light.event({ ...hit, armorLost: 2 })
  expect(blink(3)).toBe(0)
  light.event({ ...hit, armorLost: 1 })
  expect(blink(6)).toBeGreaterThan(.9)
  expect(blink(12)).toBeLessThan(.12)
  expect(blink(16)).toBe(0)
})

it('separates newly dropped shards before opening them to full size at the pickup boundary', () => {
  setup()
  const c = { id: 1, x: 13, z: 19, natural: false, value: 1, age: 0 }
  const size = (age: number) => crystalPose({ ...c, age }, 10 + age).scale
  expect(size(0)).toBeLessThan(.25)
  expect(size(DROP_DELAY / 2)).toBeLessThan(.65)
  expect(size(DROP_DELAY)).toBe(1)
  expect(crystalPose({ ...c, natural: true }, 10).scale).toBe(1)
  const apex = (id: number) => crystalPose({ ...c, id, age: DROP_DELAY / 2 }, 10).y
  expect(Math.abs(apex(1) - apex(2))).toBeGreaterThan(.25)
})

it('never sends a hidden rival to the wet stone reflection shader', () => {
  const { light, game, scene } = setup()
  const [player, rival] = game.actors
  const mid = 9.5 * CELL
  game.maze.walls.fill(0)
  Object.assign(player, { x: mid, z: mid })
  Object.assign(rival, { x: mid, z: mid + 2 * CELL })
  const camera = new FreeCamera('reflection', new Vector3(mid, 2, mid), scene)
  const paving = light.surface('paving')
  const calls = vi.spyOn(paving, 'setArray3')
  const showsRival = () => {
    calls.mockClear()
    light.update(game.actors)
    const colors = calls.mock.calls.find(([name]) => name === 'reflectedDyes')![1]
    return colors[3] > 0
  }
  expect(showsRival()).toBe(true)
  game.maze.walls[10 * SIZE + 9] = 1
  expect(showsRival()).toBe(false)
  camera.position.z = rival.z
  expect(showsRival()).toBe(false)
  game.maze.walls.fill(0)
  expect(showsRival()).toBe(true)
  rival.hp = 0
  expect(showsRival()).toBe(false)
})

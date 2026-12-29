import { afterEach, expect, it, vi } from 'vitest'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Scene } from '@babylonjs/core/scene'
import { CELL, CRYSTALS, DROP_DELAY, RESPAWN, SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { crystalPose, orbPose } from '../scene/Crystal'
import { Lighting } from '../scene/Lighting'
import { ViewBow } from '../scene/ViewBow'
import { ViewDaggers } from '../scene/ViewDaggers'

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
  const horizon = new Texture(null, scene)
  const light = new Lighting(scene, game, horizon)
  return { light, game, scene, horizon }
}

it('shares the sky and occlusion probes with either weapon without transferring ownership', () => {
  const { light, scene, horizon } = setup()
  const paving = light.surface('paving')
  const ambient = scene.getTextureByName('baked ambient occlusion')!
  expect(ambient).toBeTruthy()
  for (const Weapon of [ViewBow, ViewDaggers]) {
    const weapon = new Weapon(scene, light)
    const material = scene.meshes[0].material!
    for (const map of [ambient, horizon]) {
      expect(paving.hasTexture(map)).toBe(true)
      expect(material.hasTexture(map)).toBe(true)
    }
    weapon.dispose()
    expect(scene.textures).toContain(ambient)
    expect(scene.textures).toContain(horizon)
  }
})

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

it('widens the finishing flash once and preserves the shield colour on a lethal break', () => {
  const { light, game } = setup()
  game.maze.walls.fill(0)
  const { x, z } = game.actors[0]
  const hit = { type: 'hurt', actor: 1, x, z, value: 2 } as const
  const sample = (lethal: boolean, armorLost = 0) => {
    light.event({ ...hit, lethal, armorLost, armorBroken: !!armorLost })
    if (lethal) light.event({ ...hit, type: 'kill' })
    game.tick += 6
    light.update(game.actors)
    expect(light.handLamps[7]).toBe(0)
    const [red, green] = light.handColors
    const inverseArea = light.handLamps[3]
    game.tick += 10
    light.update(game.actors)
    expect(light.handLamps[3]).toBe(0)
    return { red, green, inverseArea }
  }
  const ordinary = sample(false)
  const finishing = sample(true)
  expect(finishing.red).toBeGreaterThan(ordinary.red)
  expect(finishing.inverseArea).toBeLessThan(ordinary.inverseArea)
  const shield = sample(true, 1)
  expect(shield.green).toBeGreaterThan(shield.red)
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
  const showsRival = (present = true) => {
    calls.mockClear()
    if (present) {
      light.reflectStep(rival.id, -1, { x: mid - .14, y: .1, z: rival.z })
      light.reflectStep(rival.id, 1, { x: mid + .14, y: .29, z: rival.z + .22 })
      light.reflectNeck(rival.id, { x: mid, y: 1.43, z: rival.z + .09 }, 1)
    }
    light.update(game.actors)
    const colors = calls.mock.calls.find(([name]) => name === 'reflectedDyes')![1]
    const pose = paving.serialize().vectors4Arrays.reflectedPose.slice(12, 24)
    if (colors[3] > 0) {
      expect(pose.slice(0, 4)).toEqual([mid, 1.43, rival.z + .09, 1])
      expect(pose.slice(4, 7)).toEqual([mid - .14, .1, rival.z])
      expect(pose.slice(8, 11)).toEqual([mid + .14, .29, rival.z + .22])
    } else expect(pose).toEqual(new Array(12).fill(0))
    return colors[3] > 0
  }
  expect(showsRival()).toBe(true)
  expect(showsRival(false)).toBe(false)
  light.reflectNeck(rival.id, { x: mid, y: 1.43, z: rival.z }, 1)
  expect(showsRival(false)).toBe(false)
  game.maze.walls[10 * SIZE + 9] = 1
  expect(showsRival()).toBe(false)
  camera.position.z = rival.z
  expect(showsRival()).toBe(false)
  player.z = rival.z
  camera.position.z = mid
  expect(showsRival()).toBe(false)
  player.z = mid
  game.maze.walls.fill(0)
  expect(showsRival()).toBe(true)
  rival.hp = 0
  expect(showsRival()).toBe(false)
})

it('follows a visible collapse and never acquires a fallen rival through a corner', () => {
  const { light, game, scene } = setup()
  const [player, rival] = game.actors
  const mid = 9.5 * CELL
  game.maze.walls.fill(0)
  Object.assign(player, { x: mid, z: mid })
  Object.assign(rival, { x: mid, z: mid + 2 * CELL })
  new FreeCamera('fall', new Vector3(mid, 2, mid), scene)
  const paving = light.surface('paving')
  const sample = (height: number, age?: number) => {
    rival.hp = age === undefined ? 5 : 0
    rival.respawn = age === undefined ? 0 : RESPAWN - age
    light.reflectNeck(rival.id, { x: mid, y: height, z: rival.z + .12 }, 1)
    light.reflectStep(rival.id, -1, { x: mid - .15, y: .11, z: rival.z })
    light.reflectStep(rival.id, 1, { x: mid + .15, y: .15, z: rival.z + .19 })
    light.update(game.actors)
    const material = paving.serialize()
    return { neck: material.vectors4Arrays.reflectedPose[13], cut: material.floatsArrays.cutHeight[1] }
  }
  expect(sample(1.31, .06).neck).toBe(0)
  expect(sample(1.44).neck).toBe(1.44)
  expect(sample(.81, .31)).toEqual({ neck: .81, cut: -1 })
  const sinking = sample(.72, .57)
  expect(sinking.neck).toBe(.72)
  expect(sinking.cut).toBeGreaterThan(0)
  game.maze.walls[10 * SIZE + 9] = 1
  expect(sample(.7, .59).neck).toBe(0)
  game.maze.walls.fill(0)
  expect(sample(.7, .61).neck).toBe(0)
  expect(sample(1.44).neck).toBe(1.44)
  expect(sample(.65, .83).neck).toBe(0)
})

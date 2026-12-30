import { afterEach, expect, it, vi } from 'vitest'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Scene } from '@babylonjs/core/scene'
import { CELL, CRYSTALS, DROP_DELAY, RESPAWN, SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { crystalPose, orbPose } from '../scene/Crystal'
import { Lighting, surfaceImages } from '../scene/Lighting'
import { QUALITY_PROFILES } from '../scene/Quality'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture'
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

it('eases both contenders down before changing the last active lamp', () => {
  const { light, game } = setup()
  const mid = 9.5 * CELL
  const floor = light.surface('paving')
  const read = vi.spyOn(floor, 'setArray3')
  const player = game.actors[0]
  game.maze.walls.fill(0)
  for (const z of [-4, -2, 2, 4]) light.lamps.push({ x: mid, y: 2.5, z: mid + z })
  for (const dx of [-7, 7]) light.lamps.push({ x: mid + dx, y: 2.5, z: mid })
  const sample = (x: number) => {
    Object.assign(player, { x: mid + x, z: mid })
    light.update(game.actors)
    const sources: number[] = floor.serialize().vectors4Arrays.emitters
    const values = read.mock.calls.at(-1)![1]
    return { x: sources[16], red: values[12], other: values[0] }
  }
  const west = sample(-.01)
  const here = sample(0)
  const east = sample(.01)
  expect(west.x).toBeLessThan(mid)
  expect(east.x).toBeGreaterThan(mid)
  expect(here.red).toBe(0)
  expect(west.red + east.red).toBeLessThan(.04)
  expect(here.other).toBeGreaterThan(10)
  expect(sample(.9).red).toBeGreaterThan(10)
})

it('warms both door maps once and binds the packed relief to its own material', () => {
  const { light } = setup()
  for (const key of ['door', 'door-detail']) expect(surfaceImages.filter(t => t === key)).toHaveLength(1)
  const door = light.surface('door')
  expect(door).toBe(light.surface('door'))
  const maps = door.getActiveTextures().map(t => t.name)
  expect(maps.some(name => name.endsWith('/door.webp'))).toBe(true)
  expect(maps.some(name => name.endsWith('/door-detail.webp'))).toBe(true)
  expect(maps).toContain('courtyard light transport and water table')
})

it('uses a single colour survey for real and reflected walls with a separate linear relief map', () => {
  const { light } = setup()
  const walls = light.surface('wall')
  const floor = light.surface('paving')
  const corner = light.surface('edge')
  const survey = walls.getActiveTextures().find(t => t.name.endsWith('/quarry-stone.webp'))
  const relief = walls.getActiveTextures().find(t => t.name.endsWith('/quarry-shape.webp'))
  for (const key of ['quarry-stone', 'quarry-shape']) expect(surfaceImages.filter(t => t === key)).toHaveLength(1)
  expect(survey).toBeDefined()
  expect(relief).toBeDefined()
  expect(floor.getActiveTextures()).toContain(survey)
  expect(floor.getActiveTextures()).not.toContain(relief)
  expect(corner.getActiveTextures()).toContain(survey)
  expect(corner.getActiveTextures()).toContain(relief)
})

it('casts a warm, short-lived bronze strike onto the front of the gong', () => {
  const { light, game } = setup()
  const player = game.actors[0]
  const plate = game.chimes.plates[0]
  const dx = Math.sin(plate.yaw), dz = Math.cos(plate.yaw)
  Object.assign(player, { x: plate.x + dx, z: plate.z + dz })
  light.event({ type: 'chime', actor: 0, ...plate })
  light.update(game.actors)
  expect(light.handLamps[0]).toBeCloseTo(plate.x + .31 * dx)
  expect(light.handLamps[1]).toBe(plate.y)
  expect(light.handLamps[2]).toBeCloseTo(plate.z + .31 * dz)
  expect(light.handColors[0]).toBeGreaterThan(light.handColors[1])
  expect(light.handColors[1]).toBeGreaterThan(light.handColors[2])
  expect(light.handColors[2]).toBeGreaterThan(0)
  game.tick += 15
  light.update(game.actors)
  expect(light.handLamps[3]).toBe(0)
})

it('keeps bows, beams and trees on one wood material and gives the weapon the shared cloud shadow', () => {
  const { light, scene, game } = setup()
  const wood = light.surface('wood')
  const weapon = new ViewBow(scene, light)
  const mask = scene.getTextureByName('moon through moving cloud')!
  expect(mask).toBeTruthy()
  expect(wood.hasTexture(mask)).toBe(true)
  expect(scene.meshes[0].material!.hasTexture(mask)).toBe(true)
  const maps = wood.getActiveTextures().map(t => t.name)
  for (const name of ['bark', 'oak', 'oak-shape']) {
    expect(maps.filter(s => s.endsWith('/' + name + '.webp'))).toHaveLength(1)
    expect(surfaceImages).toContain(name)
  }
  game.tick = 1120
  light.update(game.actors)
  const axis = wood.serialize().vectors4.stormAxis
  expect(axis[0]).toBeLessThan(0)
  expect(axis[2]).toBeGreaterThan(0)
  expect(axis[3]).toBeCloseTo(2 / 3)
  weapon.dispose()
  expect(scene.textures).toContain(mask)
})

it('shares the advancing weather clock with world, planted foot and arrow contact', () => {
  const { light, game } = setup()
  const floor = light.surface('paving')
  const player = game.actors[0]
  game.maze.walls.fill(0)
  Object.assign(player, { x: 56.25, z: 25.8 })
  const boot = { x: player.x, y: .1, z: player.z }
  game.tick = Math.round(18.67 * 60)
  light.footfall(0, boot, 0, 1, 1)
  light.event({ type: 'impact', actor: 0, ...boot, y: 0 })
  light.event({ type: 'impact', actor: 0, ...boot, y: 1.6 })
  light.update(game.actors)
  const first = floor.serialize()
  expect(first.ints.markCount).toBe(2)
  expect(first.vectors4Arrays.markState[3]).toBe(0)
  expect(first.vectors4Arrays.markState[7]).toBe(1)
  expect(first.vectors4.weather[3]).toBeGreaterThan(.5)
  game.tick += 3 * 60
  light.update(game.actors)
  const after = floor.serialize()
  expect(after.ints.markCount).toBe(1)
  expect(after.vectors4Arrays.markState[3]).toBe(1)
  expect(after.vectors4.weather[3]).toBe(0)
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

it('resizes lunar shadows and switches shader defines without losing shadow casters', () => {
  const { light, scene } = setup()
  const paving = light.surface('paving')
  const target = () => scene.customRenderTargets[0] as RenderTargetTexture
  expect(target().getRenderSize()).toBe(1536)
  expect(paving.options.defines).toContain('QUALITY 2')

  const mesh = new Mesh('probe', scene)
  mesh.material = paving
  light.cast(mesh)

  light.setQuality(QUALITY_PROFILES.performance)
  expect(scene.customRenderTargets).toHaveLength(1)
  expect(target().getRenderSize()).toBe(1024)
  expect(target().renderList).toContain(mesh)
  expect(paving.options.defines).toContain('QUALITY 0')
  expect(paving.serialize().floats.shadowMapSize).toBe(1024)
})

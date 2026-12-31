import { afterEach, expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { CELL, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { Wards } from '../scene/Wards'

let engine: NullEngine
afterEach(() => engine.dispose())

// NullEngine exercises the real material, camera and instanced geometry.
// Check the inputs to the two shader paths without claiming pixel coverage.
function corridor() {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const game = new GameSimulation(69)
  game.maze.walls.fill(0)
  const tile = 6 * SIZE + 6
  const [player, rear] = game.actors
  // Intentionally put the front archer after the rear one in draw order.
  const front = game.actors[6]
  Object.assign(player, center(tile))
  Object.assign(front, center(tile + SIZE))
  Object.assign(rear, center(tile + 3 * SIZE))
  const camera = new FreeCamera('eye', new Vector3(player.x, 0.96, player.z), scene)
  const wards = new Wards(scene, game)
  const shield = scene.getMeshByName('shield') as Mesh
  const wind = scene.getMeshByName('wind') as Mesh

  function render(pose = game.actors) {
    wards.render(pose)
    const centres: number[] = shield.material!.serialize().vectors4Arrays.bubbles
    const count = shield.isEnabled() ? shield.thinInstanceCount : 0
    const hits = shield.getVertexBuffer('wardHit')!.getData() as Float32Array
    const contacts = Array.from({ length: count }, (_, i) => Array.from(hits.slice(4 * i, 4 * i + 4)))
    const active = game.actors.filter((a) => centres[a.id * 4 + 3] > 0)
    // No hidden or stale slot can contribute to overlap exposure.
    expect(active.length).toBe(count)
    return { contacts, active, count, centres }
  }

  return { game, camera, front, rear, tile, render, wards, wind }
}

it('clears all overlap sources and disables both batches when empty', () => {
  const { render, front, wind } = corridor()
  expect(render([]).count).toBe(0)
  front.armor = 3
  front.speedTime = 5
  expect(render().count).toBe(1)
  expect(wind.isEnabled()).toBe(true)
  front.hp = 0
  expect(render().count).toBe(0)
  expect(wind.isEnabled()).toBe(false)
})

it('ignores a shield behind the eye and shows it again after turning', () => {
  const { render, camera, front, rear } = corridor()
  front.armor = rear.armor = 3
  rear.z = camera.position.z - CELL
  expect(render().active).toEqual([front])
  camera.rotation.y = Math.PI
  expect(render().active).toEqual([rear])
})

it('keeps a hidden shield out of the foreground exposure calculation', () => {
  const { render, front, rear, game, tile } = corridor()
  front.armor = rear.armor = 3
  game.maze.walls[tile + 2 * SIZE] = 1
  expect(render().active).toEqual([front])
  game.maze.walls[tile + 2 * SIZE] = 0
  expect(render().count).toBe(2)
})

it('checks the shoulder camera line as well as the player line around a corner', () => {
  const { render, camera, front, game, tile } = corridor()
  front.armor = 3
  front.z += CELL
  camera.position.x -= 2 * CELL
  expect(render().count).toBe(1)
  game.maze.walls[tile + SIZE - 1] = 1
  expect(render().count).toBe(0)
})

it('submits both visible overlapping shields with independent contact channels', () => {
  const { render, front, rear } = corridor()
  front.armor = 3
  rear.invulnerable = 2
  const { active, contacts } = render()
  expect(active).toEqual([rear, front])
  expect(contacts.every((hit) => hit[3] < 0)).toBe(true)
})

it('carries the shield, strike point and speed rings through a jump', () => {
  const { game, front, wards, wind, render } = corridor()
  Object.assign(front, { armor: 2, speedTime: 5, y: .7 })
  const hit = { x: front.x, y: front.y + 1.15, z: front.z - .5 }
  game.tick = 60
  wards.event({ type: 'hurt', actor: front.id, x: front.x, z: front.z, armorLost: 1, hit })
  front.y = 2.01
  game.tick += 6
  const { centres, contacts } = render()
  expect(centres[front.id * 4 + 1]).toBeCloseTo(front.y + .96)
  expect(contacts[0][1]).toBeCloseTo(front.y + 1.15)
  const world = wind.getVertexBuffer('world0')!.getData() as Float32Array
  expect(world[13]).toBeCloseTo(front.y + .14)
})

it('isolates a front hit across reordered instances, movement and a broken shield', () => {
  const { render, front, rear, game, wards } = corridor()
  front.armor = rear.armor = 3
  game.tick = 60
  const hit = { x: front.x, y: 1, z: front.z - 0.5 }
  wards.event({ type: 'hurt', actor: front.id, x: front.x, z: front.z, hit, armorLost: 1 })
  front.armor--
  const first = render()
  expect(first.contacts[0][3]).toBeLessThan(0)
  expect(first.contacts[1]).toEqual([hit.x, hit.y, hit.z, game.time])
  game.tick++
  front.x += 0.25
  const reversed = render([...game.actors].reverse())
  expect(reversed.contacts[0][0]).toBeCloseTo(hit.x + 0.25)
  expect(reversed.contacts[1][3]).toBeLessThan(0)
  front.armor = 0
  expect(render().count).toBe(2) // brief impact afterglow
  game.tick += Math.ceil(0.25 / STEP)
  expect(render().active).toEqual([rear])
  expect(render().contacts[0][3]).toBeLessThan(0)
  game.tick += Math.ceil(0.5 / STEP)
  front.armor = 3
  expect(render().contacts.every((c) => c[3] < 0)).toBe(true)
})

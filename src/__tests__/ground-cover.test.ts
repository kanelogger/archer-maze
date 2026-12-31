import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { CELL, STEP, SIZE, WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight, moveCircle } from '../core/collision'
import { cameraPose } from '../core/cameraPose'
import { commandFromKeys } from '../core/soloReplay'
import { visibleFaces } from '../core/Courtyard'
import { waveDuration, waveRadius } from '../core/BellWave'
import { stepCooldown, strideAt } from '../core/Footing'
import { distanceSq } from '../core/math'
import { center, cell } from '../core/maze'
import { GameSimulation } from '../core/GameSimulation'
import { LeafBed, GroundCover } from '../scene/GroundCover'
import { windrow } from '../scene/Stonework'
import { carvingSites } from '../scene/Carvings'
import { catchment, outflow, settleStream } from '../scene/Fountains'
import type { Lighting } from '../scene/Lighting'

const seed = 3172742380

function fixture() {
  const game = new GameSimulation(seed)
  const patch = new LeafBed(game.maze, seed)
  const player = game.actors[0]
  return { game, patch, player }
}

it('distributes the leaves and fern fronds deterministically on open tiles', () => {
  const { game, patch } = fixture()
  const snapshot = new LeafBed(game.maze, seed)
  expect(patch.leaves).toEqual(snapshot.leaves)
  expect(patch.ferns).toEqual(snapshot.ferns)
  expect(patch.leaves.length).toBeGreaterThan(500)
  expect(patch.ferns.length).toBeGreaterThan(200)
  expect(new Set(patch.leaves.map((l) => l.kind))).toEqual(new Set([0, 1, 2]))
  for (const p of [...patch.leaves, ...patch.ferns]) {
    if (game.maze.walls[cell(p)] || p.y <= 0) throw Error('Spawned inside a wall or below the paving')
  }
})

it('collects layered windrows against stone and settles a displaced leaf back on the paving', () => {
  const { game, patch, player } = fixture()
  const faces = visibleFaces(game.maze)
  const sites = faces.filter(f => windrow(game.maze, f, seed))
  const east = sites.filter(f => Math.sin(f.yaw) < -.9)
  const west = sites.filter(f => Math.sin(f.yaw) > .9)
  expect(east.length).toBeGreaterThan(west.length)
  const raised = patch.leaves.filter(l => l.base > .013)
  expect(raised.length).toBeGreaterThan(300)
  expect(patch.leaves.length).toBeLessThan(5400)
  for (const leaf of raised) {
    const stationary = moveCircle(game.maze, leaf, { x: 0, z: 0 }, .72 * leaf.size)
    if (distanceSq(stationary, leaf) > 1e-8 || !sites.some(f => f.cell === cell(leaf)))
      throw Error('A raised leaf is inside a wall or detached from its rubble bank')
  }
  const leaf = raised.find(l => l.base > .021)!
  const start = { x: leaf.x, z: leaf.z }
  const foot = center(cell(start))
  Object.assign(player, foot, { vx: 0, vz: 0 })
  patch.land(player, {
    x: leaf.x + (leaf.x - foot.x) * .062,
    z: leaf.z + (leaf.z - foot.z) * .062,
  }, 1, 0, STEP, player)
  expect(leaf.velocity.y).toBeGreaterThan(0)
  for (let i = 2; i < 92; i++) patch.step([player], i * STEP)
  expect(distanceSq(leaf, start)).toBeGreaterThan(.02)
  expect(leaf.y).toBe(leaf.base)
  expect(leaf.y).toBeLessThanOrEqual(.013)
})

it('sweeps broken arcs of leaf litter around each dial when the bell wave reaches them', () => {
  const { game, patch, player } = fixture()
  for (const tile of game.maze.plazas) {
    patch.resetFilm(0)
    const p = center(tile)
    Object.assign(player, p)
    const outer = patch.leaves.filter(l => distanceSq(l, p) > 3.75 ** 2 && distanceSq(l, p) < waveRadius ** 2)
    expect(outer.length).toBeGreaterThan(30)
    const count = patch.leaves.length
    patch.crest(p, 0, waveRadius, waveDuration)
    for (let i = 1; i < 30; i++) patch.step([player], i * STEP)
    expect(outer.every(l => l.landed < 0 && l.base === l.y)).toBe(true)
    for (let i = 30; i < 56; i++) patch.step([player], i * STEP)
    expect(outer.filter(l => l.y > l.base || l.landed > 0).length).toBeGreaterThan(12)
    expect(patch.leaves.length).toBe(count)
  }
})

it('restores flights, bends, settled leaves and delayed gusts across repeated film seeks', () => {
  const { game, patch, player } = fixture()
  const replay = new LeafBed(game.maze, seed)
  const initial = patch.capture()
  const leaf = replay.leaves[0]
  const frond = replay.ferns[0]
  const p = center(game.maze.plazas[0])
  Object.assign(player, p, { vx: 0, vz: 0 })
  expect(initial.byteLength).toBeLessThan(2048)
  for (let i = 1; i <= 768; i++) patch.step([player], i * STEP)
  patch.crest(p, 768 * STEP, waveRadius, waveDuration)
  for (let i = 769; i <= 796; i++) patch.step([player], i * STEP)
  const boot = patch.ferns[0]
  patch.land(player, boot, .92, .42, 796 * STEP, boot)
  patch.step([player], 797 * STEP)
  const moment = patch.capture()
  expect(moment.byteLength).toBeLessThan(24000)
  expect(moment[0]).toBeGreaterThan(20)
  expect(moment[1]).toBeGreaterThan(0)
  expect(moment[2]).toBeGreaterThan(0)
  expect(boot.bend).toBeGreaterThan(0)
  const saved = moment.slice()
  replay.resetFilm(798 * STEP, moment)
  expect(replay.capture()).toEqual(moment)
  for (let i = 798; i <= 909; i++) {
    patch.step([player], i * STEP)
    replay.step([player], i * STEP)
    if (i % 12 === 0) expect(replay.capture()).toEqual(patch.capture())
  }
  const tail = patch.capture()
  replay.resetFilm(798 * STEP, moment)
  expect(replay.capture()).toEqual(saved)
  replay.resetFilm(910 * STEP, tail)
  expect(replay.capture()).toEqual(tail)
  expect(replay.leaves).toEqual(patch.leaves)
  expect(replay.ferns).toEqual(patch.ferns)
  replay.resetFilm(0)
  expect(replay.capture()).toEqual(initial)
  expect(replay.leaves[0]).toBe(leaf)
  expect(replay.ferns[0]).toBe(frond)
  expect(moment).toEqual(saved)
})

it.each(['archer', 'assassin'] as const)('redirects the %s dash wash away from the wall, without revealing hidden kicks', role => {
  const game = new GameSimulation(42, false, role)
  const patch = new LeafBed(game.maze, 42)
  const player = game.actors[0]
  for (let i = 0; i <= 8; i++) {
    game.step(commandFromKeys({
      yaw: 0, pitch: -.15, f: Number(i === 8), r: Number(i < 8), jump: i === 8,
      evade: i === 0, held: false, pressed: false, release: false, cancel: false,
    }))
    if (i < 8) patch.step(game.actors, game.time)
  }
  const event = game.events.find(e => e.type === 'kick' && !e.actor)!
  const camera = cameraPose(game.maze, player, Infinity, 0)
  const hidden = game.maze.open.map(center).find(p => distanceSq(p, event) < 12 ** 2 && !hasLineOfSight(game.maze, p, event))!
  const saved = patch.capture()
  patch.kick(event, game.time, player, hidden)
  patch.kick(event, game.time, hidden, camera)
  expect(patch.capture()).toEqual(saved)
  const impulse = (height: number) => {
    patch.resetFilm(game.time, saved)
    const before = patch.leaves.map(l => l.velocity.x)
    patch.kick({ ...event, hit: { ...event.hit!, y: height } }, game.time, player, camera)
    const change = patch.leaves.map((l, i) => before[i] - l.velocity.x)
    expect(change.every(n => n >= 0)).toBe(true)
    return change.reduce((a,b) => a + b, 0)
  }
  const low = impulse(event.hit!.y)
  expect(low).toBeGreaterThan(1)
  expect(impulse(1)).toBeLessThan(low * .15)
  expect(impulse(1.74)).toBe(0)
})

it('carries leaves out from an actual spout and preserves the remaining slide after seeking', () => {
  const game = new GameSimulation(3)
  const face = visibleFaces(game.maze).find(f => f.cell === 186 && f.yaw === 0)!
  const sites = carvingSites(game.maze, { lamps: [], spawn: game.entrance }, 3, new Map([[face, -.45]]), [])
  const [source] = catchment(sites)
  settleStream(source, outflow(0))
  const water = { outlets: [source], depth: () => 1 }
  const wet = new LeafBed(game.maze, 3, water)
  const replay = new LeafBed(game.maze, 3, water)
  const dry = new LeafBed(game.maze, 3)
  const leaves = wet.leaves.filter(l => distanceSq(l, source.pool) < .42 ** 2)
  const player = game.actors[0]
  expect(leaves.length).toBeGreaterThan(5)
  for (let i = 1; i <= 192; i++) {
    const t = i * STEP
    settleStream(source, outflow(t))
    wet.step([player], t)
    dry.step([player], t)
    if (i === 70) replay.resetFilm(t, wet.capture())
    if (i > 70) replay.step([player], t)
  }
  const distances = leaves.map(l => Math.sqrt(distanceSq(l, source.pool)))
  expect(Math.max(...distances) - Math.min(...distances)).toBeGreaterThan(.041)
  for (const l of leaves) {
    expect(distanceSq(l, dry.leaves[l.id])).toBeGreaterThan(.035 ** 2)
    expect(l.y).toBe(l.base)
    expect(game.maze.walls[cell(l)]).toBe(0)
    expect(replay.leaves[l.id]).toEqual(l)
  }
  const leaf = leaves[0]
  wet.land(player, leaf, 1, 0, 4, leaf)
  expect(leaf.velocity.y).toBeGreaterThan(0)
  expect(leaf.velocity.y).toBeLessThan(1)
  const initialLayout = new LeafBed(game.maze, 3)
  wet.resetFilm(0)
  for (const l of leaves) expect(l).toEqual(initialLayout.leaves[l.id])
})

it('kicks a loose leaf off the paving, then settles it without crossing the wall or altering actor state', () => {
  const { game, patch, player } = fixture()
  const tile = game.maze.open.find((i) => game.maze.walls[i + 1])!
  Object.assign(player, center(tile), { vx: 7.2, vz: 0 })
  player.x += CELL * 0.5 - player.radius
  const leaf = patch.leaves[0]
  leaf.x = player.x + 0.17
  leaf.z = player.z
  const before = structuredClone(player)
  patch.step([player], STEP)
  expect(player).toEqual(before)
  expect(leaf.velocity.y).toBeGreaterThan(0)
  player.vx = 0
  let high = leaf.y
  for (let i = 2; i <= 90; i++) {
    patch.step([player], i * STEP)
    high = Math.max(high, leaf.y)
    expect(leaf.y).toBeGreaterThanOrEqual(leaf.base)
    expect(leaf.x + leaf.size * 0.72).toBeLessThanOrEqual(center(tile).x + CELL / 2 + 1e-5)
  }
  expect(high).toBeGreaterThan(0.04)
  expect(leaf.y).toBe(leaf.base)
  expect(leaf.velocity).toEqual({ x: 0, y: 0, z: 0 })
  expect(leaf.spin).toBe(0)
})

it('keeps hidden runners from revealing themselves through kicked litter', () => {
  const { game, patch, player } = fixture()
  const other = game.actors[1],
    leaf = patch.leaves[0]
  const i = game.maze.open.find(
    (n) => game.maze.walls[n + 1] && !game.maze.walls[n + 2] && n % SIZE < SIZE - 3,
  )!
  Object.assign(player, center(i))
  Object.assign(other, center(i + 2), { vx: 7.2 })
  Object.assign(leaf, { x: other.x + 0.2, z: other.z })
  patch.step([player, other], STEP)
  expect(leaf.velocity.y).toBe(0)
  game.maze.walls[i + 1] = 0
  patch.step([player, other], 2 * STEP)
  expect(leaf.velocity.y).toBeGreaterThan(0)
})

it('ignores a runner above the litter and lets wet leaves slide lower on impact', () => {
  const bounce = (wet: number) => {
    const game = new GameSimulation(3)
    const bed = new LeafBed(game.maze, 3)
    const a = game.actors[0]
    const [near, far] = bed.leaves
    Object.assign(near, { x: a.x + .21, z: a.z })
    Object.assign(far, { x: a.x + 1.2, z: a.z })
    a.y = 1.7
    a.vx = 7.2
    bed.step([a], STEP)
    bed.land(a, a, 1, wet, STEP, a)
    expect(near.velocity.y).toBe(0)
    a.y = a.vx = 0
    bed.land(a, a, 1, wet, 2 * STEP, a)
    expect(near.velocity.x).toBeGreaterThan(0)
    expect(near.velocity.y).toBeGreaterThan(0)
    expect(far.velocity.y).toBe(0)
    const launch = near.velocity.y
    for (let n = 2; n < 65; n++) bed.step([a], n * STEP)
    expect(near.y).toBe(near.base)
    expect(near.x).toBeGreaterThan(a.x + .23)
    return launch
  }
  expect(bounce(1)).toBeLessThan(.6 * bounce(0))
})

it('sends the step through nearby leaves and flexes rooted fronds without moving the roots', () => {
  const { game, patch, player } = fixture()
  const [f] = patch.ferns
  const [leaf] = patch.leaves
  Object.assign(player, center(game.maze.plazas[0]), { vx: strideAt(4) / STEP, stepCooldown: stepCooldown - 4 * STEP })
  Object.assign(f, { x: player.x + .49, z: player.z + .3 })
  Object.assign(leaf, { x: player.x + .92, z: player.z })
  const root = [f.x, f.y, f.z]
  player.y = .9
  patch.step([player], STEP)
  expect(f.bend).toBe(0)
  expect(leaf.velocity.x).toBe(0)
  player.y = 0
  patch.step([player], 2 * STEP)
  expect(f.bend).toBeGreaterThan(.07)
  expect(leaf.velocity.x).toBeGreaterThan(0)
  player.vx = 0
  for (let i = 3; i < 132; i++) patch.step([player], i * STEP)
  expect(f.bend).toBe(0)
  expect([f.x, f.y, f.z]).toEqual(root)
  patch.resetFilm(0)
  expect(patch.ferns.every(frond => !frond.bend && !frond.speed)).toBe(true)
})

it('reuses a bounded pool through multiple wind cycles and keeps each flight inside the maze', () => {
  const { game, patch, player } = fixture()
  const count = patch.leaves.length
  let falls = 0,
    landings = 0
  for (let i = 1; i <= 42 / STEP; i++) {
    patch.step([player], i * STEP)
    if (i % 6 !== 0) continue
    for (const l of patch.leaves) {
      if (l.y === l.base) continue
      const valid = moveCircle(game.maze, l, { x: 0, z: 0 }, l.size * 0.72)
      if (
        !Number.isFinite(l.x + l.y + l.z + l.yaw) ||
        distanceSq(valid, l) > 1e-7 ||
        game.maze.walls[cell(l)] ||
        l.y > WALL_HEIGHT
      )
        throw Error('Leaf escaped')
      if (l.y > 3.4) falls++
      if (l.y < 0.3) landings++
    }
  }
  expect(patch.leaves.length).toBe(count)
  expect(falls).toBeGreaterThan(0)
  expect(landings).toBeGreaterThan(0)
  expect(game.tick).toBe(0)
})

it('renders all four UV quadrants in two lit batches with stable geometry and matching shadow casters', () => {
  const { game, player } = fixture()
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const material = new ShaderMaterial('foliage', scene, { vertexSource: '', fragmentSource: '' })
    const shadows: Mesh[] = []
    const light = { surface: () => material, cast: (mesh: Mesh) => shadows.push(mesh) } as unknown as Lighting
    const cover = new GroundCover(scene, light, game.maze, seed)
    const seen = new Set<number>()
    for (const tile of game.maze.plazas) {
      Object.assign(player, center(tile))
      cover.render(player, 0.5)
      for (const mesh of shadows) {
        expect(mesh.subMeshes.length).toBe(1)
        expect(mesh.thinInstanceCount).toBeGreaterThan(0)
        if (mesh.name === 'fallen leaves') {
          expect(mesh.getTotalIndices() / 3).toBeLessThanOrEqual(16)
          expect(mesh.thinInstanceCount).toBeLessThan(1024)
        }
        const colors = mesh.getVertexBuffer('instanceColor')!.getData()! as Float32Array
        for (let i = 0; i < mesh.thinInstanceCount; i++) seen.add(colors[i * 4 + 3])
      }
    }
    expect(scene.meshes).toHaveLength(2)
    expect(shadows).toHaveLength(2)
    expect(seen).toEqual(new Set([2, 3, 4, 5]))
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

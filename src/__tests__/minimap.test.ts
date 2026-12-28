import { afterEach, expect, it, vi } from 'vitest'
import { CELL, SIZE } from '../config/balance'
import { die, respawn } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { crownOffset, MinimapRenderer } from '../ui/MinimapRenderer'

afterEach(() => vi.unstubAllGlobals())

// Record actual drawing commands in world space. A north-up canvas must draw
// the entire floor on tick 0 even when the visible polygon covers one lane.
function setup() {
  const game = new GameSimulation(738)
  const floor: number[] = []
  class Shape {
    constructor(readonly source = '') {}
    rect(x: number, z: number) {
      floor.push(x / CELL + (SIZE * z) / CELL)
    }
  }
  vi.stubGlobal('Path2D', Shape)
  const symbols = vi.fn<(shape: Shape, color: string, draw: string | number) => void>()
  const fills: Array<{ x: number; z: number; r: number; fill: string }> = []
  let lastArc: { x: number; z: number; r: number } | undefined
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    setTransform: vi.fn(),
    transform: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    arc: vi.fn(function (x: number, z: number, r: number) {
      lastArc = { x, z, r }
    }),
    fill: vi.fn(function (this: { fillStyle: string }, shape?: Shape, rule = 'nonzero') {
      if (shape?.source) symbols(shape, this.fillStyle, rule)
      else if (lastArc) fills.push({ ...lastArc, fill: this.fillStyle })
    }),
    fillRect() {},
    save() {},
    restore() {},
    clip() {},
    scale() {},
    stroke: vi.fn(function (this: { strokeStyle: string; lineWidth: number }, shape?: Shape) {
      if (shape?.source) symbols(shape, this.strokeStyle, this.lineWidth)
    }),
    beginPath() {
      lastArc = undefined
    },
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath() {},
    createRadialGradient: () => ({ addColorStop() {} }),
  }
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
  const map = new MinimapRenderer(canvas, game)
  const draw = (expanded = false) => {
    symbols.mockClear()
    fills.length = 0
    ctx.transform.mockClear()
    ctx.translate.mockClear()
    ctx.arc.mockClear()
    ctx.lineTo.mockClear()
    ctx.moveTo.mockClear()
    map.render(game.rankings()[0], expanded)
    game.tick++
    return {
      pins: ctx.translate.mock.calls.map(([x, z]) => [x, z]),
      enemies: ctx.arc.mock.calls.filter((v) => v[2] === 1.7).map(([x, z]) => [x, z]),
      hiddenEnemies: ctx.arc.mock.calls.filter((v) => v[2] === 1.3).map(([x, z]) => [x, z]),
      enemyFills: fills.filter((v) => v.r === 1.7 || v.r === 1.3),
    }
  }
  return { game, ctx, floor, draw, symbols }
}

it('renders all 361 cells and all three landmarks with +Z up, including unseen routes', () => {
  const { game, ctx, floor, draw } = setup()
  draw()
  expect(floor).toEqual(game.maze.open)
  expect(Array.from(game.maze.walls, (_, i) => Number(!floor.includes(i)))).toEqual([...game.maze.walls])
  expect(ctx.fill.mock.calls[0][0]).toBeInstanceOf(Path2D)
  const [sx, , , sy, , h] = ctx.setTransform.mock.calls[0]
  expect(sx).toBeGreaterThan(0)
  expect(sy).toBe(-sx)
  expect(h).toBeCloseTo(sx * SIZE * CELL)
  for (const i of game.maze.plazas) {
    const { x, z } = center(i)
    expect(ctx.arc.mock.calls.some((v) => v[0] === x && v[1] === z)).toBe(true)
  }
})

it('distinguishes all three plazas at both sizes without covering the heading or crown', () => {
  const { game, ctx, draw, symbols } = setup()
  Object.assign(game.actors[0], center(game.maze.plazas[0]), { xp: 55 })
  const sites = game.maze.plazas.map(center)
  function emblems(expanded: boolean) {
    draw(expanded)
    expect(ctx.transform.mock.calls).toEqual(sites.map(({ x, z }) => [1, 0, 0, 1, x, z]))
    expect(symbols.mock.calls.map(([, color]) => color)).toEqual(['#ff8870', '#58e4ab', '#c4a5ff'])
    expect(symbols.mock.invocationCallOrder.at(-1)).toBeLessThan(ctx.translate.mock.invocationCallOrder[0])
    const shapes = symbols.mock.calls.map(([shape]) => shape.source)
    expect(new Set(shapes).size).toBe(3)
    return shapes
  }
  const compact = emblems(false)
  // The compact antlers retain at least a single CSS pixel of stroke
  // even on a 132 px inner canvas at 800 by 480. The others use solid fills.
  const [sun, antlers, moon] = symbols.mock.calls.map(([, , ink]) => ink)
  expect([sun, moon]).toEqual(['evenodd', 'evenodd'])
  expect((Number(antlers) * 132) / (SIZE * CELL)).toBeGreaterThan(1)
  const full = emblems(true)
  expect(symbols.mock.calls.map(([, , ink]) => ink)).toEqual([0.44, 0.44, 'nonzero'])
  for (let i = 0; i < 3; i++) expect(compact[i]).not.toBe(full[i])
  expect(emblems(false)).toEqual(compact)
})

it('keeps the same landmark shapes and placement when unseen items or rivals move onto them', () => {
  const { game, draw, ctx, symbols } = setup()
  const [player, leader, other] = game.actors
  Object.assign(player, center(SIZE + 1))
  Object.assign(leader, center(game.maze.plazas[0]), { xp: 55 })
  for (const actor of game.actors.slice(2)) actor.hp = 0
  game.maze.walls.fill(1, 2 * SIZE, 3 * SIZE)
  const snapshot = () => {
    const pins = draw()
    return { pins, sites: ctx.transform.mock.calls.slice(), ink: symbols.mock.calls.slice() }
  }
  const before = snapshot()
  const site = center(game.maze.plazas[1])
  Object.assign(other, site, { hp: 5 })
  game.crystals.push({ ...site, id: 501, value: 25, age: 0, natural: false })
  game.orbs.push({ ...site, id: 502, kind: 'armor' })
  const after = snapshot()
  expect(after.sites).toEqual(before.sites)
  expect(after.ink).toEqual(before.ink)
  expect(after.pins.pins).toEqual(before.pins.pins)
  expect(before.pins.enemies).toEqual([])
  expect(after.pins.enemies).toEqual([])
  expect(after.pins.hiddenEnemies).toEqual([[site.x, site.z]])
})

it('moves the crown off visible red dots while keeping its true anchor and drawing contacts over the line', () => {
  const { game, ctx, draw } = setup()
  const [player, leader, other] = game.actors
  const plaza = center(game.maze.plazas[0])
  for (const a of game.actors.slice(3)) a.hp = 0
  Object.assign(player, { x: plaza.x - 6, z: plaza.z })
  Object.assign(leader, { x: plaza.x + 5, z: plaza.z, xp: 40 })
  Object.assign(other, { x: plaza.x + 5, z: plaza.z + 2 })
  for (const expanded of [false, true]) {
    const { pins, enemies } = draw(expanded)
    const [dx, dz] = pins[1]
    const scale = expanded ? 0.63 : 1
    expect(pins[0]).toEqual([leader.x, leader.z])
    expect(enemies).toEqual([[other.x, other.z]])
    expect(Math.hypot(dx * scale, dz * scale - 2)).toBeGreaterThan(4.48 * scale + 1.975)
    expect(ctx.moveTo).toHaveBeenCalledWith(0, 0)
    const line = ctx.lineTo.mock.calls.findIndex(([x, z]) => x === dx && z === dz)
    const dot = ctx.arc.mock.calls.findIndex((v) => v[2] === 1.7)
    expect(ctx.lineTo.mock.invocationCallOrder[line]).toBeLessThan(ctx.arc.mock.invocationCallOrder[dot])
  }
})

it.each(['archer', 'assassin'] as const)(
  'reveals all alive non-leader enemies for %s with distinct hidden styling and crown avoidance',
  (role) => {
    const { game, draw } = setup()
    const [player, leader, seen, hidden] = game.actors
    player.role = role
    for (const a of game.actors.slice(4)) a.hp = 0
    Object.assign(player, center(SIZE + 1))
    Object.assign(leader, center(5 * SIZE + 1), { xp: 50 })
    Object.assign(hidden, { x: leader.x + 1, z: leader.z, hp: 5 })
    Object.assign(seen, { x: player.x + 1, z: player.z, hp: 5 })
    game.maze.walls.fill(1, 2 * SIZE, 3 * SIZE)
    const result = draw()
    expect(result.enemies).toEqual([[seen.x, seen.z]])
    expect(result.hiddenEnemies).toEqual([[hidden.x, hidden.z]])
    expect(result.enemyFills).toEqual([
      { x: hidden.x, z: hidden.z, r: 1.3, fill: '#ff435a7a' },
      { x: seen.x, z: seen.z, r: 1.7, fill: '#ff435a' },
    ])
    expect(result.pins[1]).not.toEqual([0, 0])
  },
)

it('avoids a one-frame snap back when a nearby opponent leaves view', () => {
  const { game, draw } = setup()
  const [player, leader, other] = game.actors
  const plaza = center(game.maze.plazas[0])
  for (const a of game.actors.slice(3)) a.hp = 0
  Object.assign(player, { x: plaza.x - 6, z: plaza.z })
  Object.assign(leader, { x: plaza.x + 5, z: plaza.z, xp: 40 })
  Object.assign(other, { x: plaza.x + 5, z: plaza.z + 2 })
  const shifted = draw().pins[1]
  expect(shifted).not.toEqual([0, 0])
  other.hp = 0
  expect(draw().pins[1]).toEqual(shifted)
  game.tick += 18
  expect(draw().pins[1]).toEqual([0, 0])
})

it.each([1, 0.63])('keeps the crown on the map in a corner pile-up at scale %s', (scale) => {
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const world = SIZE * CELL
      const leader = { x: sx > 0 ? 4.92 : world - 4.92, z: sz > 0 ? 4.92 : world - 4.92 }
      const enemies = [
        [1, 0],
        [2, 1],
        [1, 2],
        [0, 3],
        [4, 2],
        [2, 4],
        [3, 3],
      ].map(([x, z]) => ({ x: leader.x + sx * x, z: leader.z + sz * z }))
      const offset = crownOffset(leader, leader, enemies, scale)
      const x = leader.x + offset.x * scale,
        z = leader.z + offset.z * scale
      expect(Math.min(x, z, world - x, world - z)).toBeGreaterThan(4.48 * scale)
      for (const e of enemies) {
        expect(Math.hypot(x - e.x, z - e.z)).toBeGreaterThan(4.48 * scale + 1.975)
      }
      expect(Math.hypot(offset.x, offset.z)).toBeGreaterThan(9.34)
    }
})

it('retains its bearing across small movements, then recentres even along the boundary', () => {
  const leader = { x: 4.92, z: 40 }
  const player = { x: 20, z: 40 }
  const other = { x: 11.52, z: 40 }
  const shift = crownOffset(leader, player, [other], 1)
  expect(shift).not.toEqual({ x: 0, z: 0 })
  for (const dx of [0.15, -0.1, 0.4, -0.12, 0.5]) {
    expect(crownOffset(leader, player, [{ x: other.x + dx, z: other.z }], 1, shift)).toEqual(shift)
  }
  expect(crownOffset(leader, player, [], 1, shift)).toEqual({ x: 0, z: 0 })
})

it('slides aside smoothly when a moving red dot just touches the current crown slot', () => {
  const leader = { x: 38, z: 44 }
  const contact = { x: 44.57, z: 54 }
  const next = crownOffset(leader, leader, [contact], 1, { x: 0, z: 10 })
  expect(Math.hypot(next.x, next.z - 10)).toBeLessThan(1)
  expect(Math.hypot(next.x + leader.x - contact.x, next.z + leader.z - contact.z)).toBeGreaterThan(6.65)
})

it('tracks the leader beyond the fog while dimming unseen non-leaders across ties, death, respawn and the player', () => {
  const { game, draw } = setup()
  const [p, a, b, c] = game.actors
  Object.assign(p, center(SIZE + 1))
  Object.assign(a, center(SIZE * 17 + 17))
  Object.assign(b, center(SIZE * 17 + 1))
  Object.assign(c, { x: p.x + 1, z: p.z })
  for (const other of game.actors.slice(4)) other.hp = 0
  a.xp = b.xp = 25
  expect(draw()).toMatchObject({
    pins: [
      [a.x, a.z],
      [0, 0],
      [p.x, p.z],
    ],
    enemies: [[c.x, c.z]],
    hiddenEnemies: [[b.x, b.z]],
  })
  b.kills++
  const bLead = draw()
  expect(bLead.pins[0]).toEqual([b.x, b.z])
  expect(bLead.hiddenEnemies).toEqual([[a.x, a.z]])
  die(b, game.time)
  expect(draw().pins[0]).toEqual([a.x, a.z])
  die(a, game.time)
  expect(game.rankings()[0]).toBe(b)
  expect(draw().pins).toEqual([[p.x, p.z]])
  respawn(b, center(17 + SIZE), 0)
  expect(draw().pins[0]).toEqual([b.x, b.z])
  p.xp = 35
  const self = draw()
  expect(self.pins[0]).toEqual([p.x, p.z])
  expect(self.pins.at(-1)).toEqual([p.x, p.z])
  expect(self.enemies).toEqual([[c.x, c.z]])
  expect(self.hiddenEnemies).toEqual([[b.x, b.z]])
})

it('shows nearby non-leaders behind a wall as dimmed dots while keeping the crown full', () => {
  const { game, draw } = setup()
  const [player, leader, other] = game.actors
  Object.assign(player, center(SIZE + 1))
  Object.assign(leader, center(3 * SIZE + 1))
  Object.assign(other, center(3 * SIZE + 3))
  leader.xp = 24
  for (const a of game.actors.slice(3)) a.hp = 0
  game.maze.walls.fill(1, 2 * SIZE, 3 * SIZE)
  expect(draw()).toMatchObject({
    pins: [
      [leader.x, leader.z],
      [0, 0],
      [player.x, player.z],
    ],
    enemies: [],
    hiddenEnemies: [[other.x, other.z]],
  })
  other.xp = 30
  expect(draw()).toMatchObject({
    pins: [
      [other.x, other.z],
      [0, 0],
      [player.x, player.z],
    ],
    enemies: [],
    hiddenEnemies: [[leader.x, leader.z]],
  })
})

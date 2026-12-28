import { afterEach, expect, it, vi } from 'vitest'
import '@babylonjs/core/Culling/ray'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { BotController } from '../ai/BotController'
import { ARROW_RADIUS, CELL, GRAVITY, LEVELS, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { aim, arrowSpeed, hasLineOfSight, muzzle } from '../core/collision'
import { statsFor } from '../core/progression'
import type { Actor, Vec3 } from '../core/types'
import { ShoulderCamera } from '../scene/ShoulderCamera'

const corner = 9 * CELL
const backstop = 8 * CELL
const shortDraw = Math.round(MAX_CHARGE / (3 * STEP))
const scenarios = ['lead', 'just inside', 'just outside', 'retreat', 'clip corner'] as const
type Scenario = (typeof scenarios)[number]

afterEach(() => vi.restoreAllMocks())

// The target runs left across the shot. Find the rightmost starting X that
// can touch the arrow, independently of the game's sweep. Movement precedes
// each sweep, so the capsule is at its end-of-tick X for the whole segment.
// The widest reach of x(z) + sqrt(r² - (z - targetZ)²) on that segment is
// at the tangent or an endpoint. These shots pass through chest height.
function contactLimit(start: Vec3, v: Vec3, target: Actor) {
  const r = target.radius + ARROW_RADIUS
  const tangent = target.z + (r * v.x) / Math.hypot(v.x, v.z)
  const dz = v.z * STEP
  const first = Math.floor((target.z - r - start.z) / dz) + 1
  const last = Math.ceil((target.z + r - start.z) / dz)
  let limit = -Infinity
  for (let tick = first; tick <= last; tick++) {
    const z0 = start.z + dz * (tick - 1)
    const z = Math.min(z0 + dz, Math.max(z0, tangent))
    const x = start.x + (v.x * (z - start.z)) / v.z
    const reach = Math.sqrt(r * r - (z - target.z) ** 2)
    limit = Math.max(limit, x + reach + tick * STEP * target.speed)
  }
  return limit
}

function replay(xp: number, ticks: number, scenario: Scenario) {
  const engine = new NullEngine()
  try {
    const game = new GameSimulation(11)
    game.actors.length = 2
    game.crystals.length = game.orbs.length = 0
    const { maze, actors } = game
    const [player, target] = actors
    // The shooter looks along +Z. A pier occupies X >= corner in row 6,
    // with a clear crossing in row 7 and a solid backstop behind it.
    maze.walls.fill(1)
    maze.open.length = maze.plazas.length = 0
    for (let z = 2; z < 8; z++) {
      for (let x = 5; x < 13; x++) {
        if (z === 6 && x >= 9) continue
        const tile = z * SIZE + x
        maze.open.push(tile)
        maze.walls[tile] = 0
      }
    }
    const clip = scenario === 'clip corner'
    const retreat = scenario === 'retreat'
    const onReticle = clip || retreat
    const gap = clip ? 0.04 : 0.48
    const size = statsFor(xp)
    Object.assign(player, size, { x: corner - gap - 0.86 * size.scale, z: 4 * CELL, yaw: 0, pitch: -0.067 })
    Object.assign(target, size, { z: 7 * CELL + 1.2 })
    const view = new ShoulderCamera(new Scene(engine), maze)
    view.update(player, 0)
    view.present(player)
    const start = muzzle(player)
    const charge = ticks * STEP
    const stride = target.speed * STEP
    // For a lead shot the target is still concealed at release. The open
    // sightline to the backstop determines the shot before placing the runner.
    const free = aim(maze, player, [player], charge, view.camera.position).velocity
    const arrival = (target.z - start.z) / free.z
    let releaseX = corner - gap
    if (scenario === 'lead') releaseX = start.x + (free.x + target.speed) * arrival
    if (scenario === 'just inside' || scenario === 'just outside') {
      const limit = contactLimit(start, free, target)
      releaseX = limit + (scenario === 'just inside' ? -0.5 : 0.5) * stride
    }
    const direction = retreat ? 1 : -1
    target.x = releaseX - direction * stride * ticks
    const run = { move: { x: direction, z: 0 }, yaw: Math.PI, pitch: 0, draw: false, release: false }
    vi.spyOn(BotController.prototype, 'update').mockImplementation(() => new Map([[target.id, run]]))
    const input = { move: { x: 0, z: 0 }, yaw: player.yaw, pitch: player.pitch, camera: view.shotOrigin }
    for (let i = 0; i < ticks; i++) {
      game.step({ ...input, draw: true, release: false })
      view.update(player, STEP)
      view.present(player)
    }
    expect(player.charge).toBeCloseTo(charge, 10)
    expect(target.x).toBeCloseTo(releaseX, 10)
    expect(hasLineOfSight(maze, player, target)).toBe(onReticle)
    const preview = aim(maze, player, actors, player.charge, view.camera.position)
    const v = preview.velocity
    expect(preview.outOfRange).toBe(false)
    expect(preview.blocked).toBe(clip)
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(arrowSpeed(charge), 9)
    // Check the optical axis and its first surface, even if the finite
    // arrow radius will scrape the pier on its way to a visible opponent.
    view.camera.getViewMatrix(true)
    const ray = view.camera.getForwardRay()
    const depth = onReticle ? target.z - target.radius : backstop
    const sight = ray.origin.add(ray.direction.scale((depth - ray.origin.z) / ray.direction.z))
    for (const axis of ['x', 'y', 'z'] as const) expect(preview.target[axis]).toBeCloseTo(sight[axis], 4)
    const path = (t: number) => ({
      x: start.x + v.x * t,
      y: start.y + v.y * t - (GRAVITY * t * t) / 2,
      z: start.z + v.z * t,
    })
    const zero = path((depth - start.z) / v.z)
    for (const axis of ['x', 'y', 'z'] as const) expect(zero[axis]).toBeCloseTo(preview.target[axis], 8)

    const hits = scenario === 'lead' || scenario === 'just inside'
    const wallZ = backstop - ARROW_RADIUS
    const wallTime = (wallZ - start.z) / v.z
    for (let i = 1; i <= Math.ceil(wallTime / STEP); i++) {
      game.step(i === 1 ? { ...input, draw: false, release: true } : undefined)
      if (i === 1) expect(game.events.filter((e) => e.type === 'shot')).toHaveLength(1)
      expect(target.x).toBeCloseTo(releaseX + direction * stride * i, 9)
      const next = path(i * STEP)
      if (game.arrows.length) {
        expect(game.arrows).toHaveLength(1)
        expect(target.hp).toBe(target.maxHp)
        for (const axis of ['x', 'y', 'z'] as const) expect(game.arrows[0][axis]).toBeCloseTo(next[axis], 8)
        continue
      }
      const contacts = game.events.filter((e) => e.type === 'hurt' || e.type === 'impact')
      expect(contacts).toHaveLength(1)
      const event = contacts[0]
      const point = event.hit ?? event
      // A collision lies on the swept chord between the two ballistic samples.
      const previous = path((i - 1) * STEP)
      const fraction = (point.z - previous.z) / (next.z - previous.z)
      expect(fraction).toBeGreaterThanOrEqual(-1e-9)
      expect(fraction).toBeLessThanOrEqual(1 + 1e-9)
      expect(point.x).toBeCloseTo(previous.x + fraction * (next.x - previous.x), 8)
      expect(point.y).toBeCloseTo(previous.y + fraction * (next.y - previous.y), 8)
      expect(hasLineOfSight(maze, player, target)).toBe(!retreat)
      const expectedDamage = ticks >= Math.round(MAX_CHARGE / STEP) ? 2 : 1
      expect(target.hp).toBe(target.maxHp - (hits ? expectedDamage : 0))
      if (hits) {
        expect(event).toMatchObject({ type: 'hurt', actor: target.id, source: player.id, value: expectedDamage })
        const hit = event.hit!
        const top = target.height - target.radius
        const axisY = Math.max(target.radius, Math.min(top, hit.y))
        const radial = Math.hypot(hit.x - target.x, hit.y - axisY, hit.z - target.z)
        const radius = target.radius + ARROW_RADIUS
        // The short shot at the largest body actually clips the top hemisphere.
        const cap = scenario === 'lead' && xp === LEVELS[5] && ticks === shortDraw
        expect(hit.y > top).toBe(cap)
        expect(hit.y).toBeGreaterThan(target.radius)
        // A runner can step into the start of the swept segment. Every
        // other first contact must be exactly on the 3D capsule surface.
        if (fraction <= 1e-9) expect(radial).toBeLessThanOrEqual(radius)
        else expect(radial).toBeCloseTo(radius, 9)
      } else {
        expect(event).toMatchObject({ type: 'impact', actor: player.id })
        if (clip) {
          expect(point.x).toBeCloseTo(corner - ARROW_RADIUS, 8)
          expect(point.z).toBeLessThan(7 * CELL)
        } else if (path(wallTime).y < 0) {
          expect(point.y).toBeCloseTo(0, 8)
          expect(point.z).toBeLessThan(wallZ)
        } else expect(point.z).toBeCloseTo(wallZ, 8)
      }
      return
    }
    throw Error('Arrow passed the backstop')
  } finally {
    engine.dispose()
  }
}

for (const xp of [LEVELS[0], LEVELS[5]]) {
  for (const ticks of [shortDraw, Math.round(MAX_CHARGE / STEP)]) {
    it.each(scenarios)(`replays a moving target at ${xp} XP with ${ticks} ticks of draw: %s`, (scenario) => {
      replay(xp, ticks, scenario)
    })
  }
}

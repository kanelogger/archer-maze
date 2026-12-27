import { afterEach, expect, it, vi } from 'vitest'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { CELL, MAX_CHARGE, SIZE, VISION } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { aim, hasLineOfSight, sweep } from '../core/collision'
import { statsFor } from '../core/progression'
import { Lighting } from '../scene/Lighting'

let engine: NullEngine
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  engine.dispose()
})

// Inspect the actual uniforms delivered to the material. NullEngine has
// no canvas for the baked AO atlas and does not rasterize shader pixels.
function lane(gl?: WebGL2RenderingContext) {
  engine = new NullEngine()
  vi.stubGlobal(
    'Path2D',
    class {
      rect() {}
    },
  )
  vi.spyOn(engine, 'createCanvas').mockReturnValue({
    getContext: () => ({ fillRect() {}, fill() {} }),
  } as unknown as ReturnType<NullEngine['createCanvas']>)
  const scene = new Scene(engine)
  const game = new GameSimulation(77)
  game.maze.walls.fill(0)
  game.actors.length = 3
  const [player, near, far] = game.actors
  const x = 9.5 * CELL
  const eye = new FreeCamera('eye', new Vector3(x, 1.21, 4.5 * CELL), scene).position
  Object.assign(player, { x, z: 5.5 * CELL, yaw: 0, pitch: 0 })
  Object.assign(near, { x, z: 7.5 * CELL })
  Object.assign(far, { x, z: 9.5 * CELL, hp: 0 })
  if (gl) {
    vi.spyOn(engine, 'getRenderingCanvas').mockReturnValueOnce({
      getContext: () => gl,
    } as unknown as HTMLCanvasElement)
  }
  const light = new Lighting(scene, game, new Texture(null, scene))
  const material = light.surface('cloth')
  function sight() {
    light.update(game.actors)
    const { vectors4, floatsArrays } = material.serialize()
    const values = vectors4.sightWindow as number[]
    const scale = floatsArrays.sightScale.slice() as number[]
    const fade = floatsArrays.sightFade?.slice() as number[] | undefined
    const body = vectors4.sightBody as number[] | undefined
    return { ray: Vector3.FromArray(values), radius: Math.sqrt(values[3]), scale, fade, body }
  }
  return { game, player, near, far, eye, sight, material, light, scene }
}

function crossing(gl?: WebGL2RenderingContext) {
  const scene = lane(gl)
  const { eye, player, near, far } = scene
  eye.set(40.86, 1.5, 36)
  Object.assign(player, { x: 40, z: 40 })
  Object.assign(near, { x: eye.x, z: 37.6 })
  Object.assign(far, { x: eye.x, z: 45, hp: far.maxHp })
  return scene
}

it('matches the bow when a pursuer crosses the reticle behind the shooter', () => {
  const { game, player, near, far, eye, sight } = crossing()
  // A physical ray still contacts the pursuer. The camera's optical zero
  // and the foreground cut must agree on the other archer in front.
  const end = eye.add(new Vector3(0, 0, 20))
  expect(sweep(game.maze, eye, end, game.actors, player.id, 0)?.actor).toBe(near)
  const shot = aim(game.maze, player, game.actors, MAX_CHARGE, eye)
  expect(shot).toEqual(aim(game.maze, player, [player, far], MAX_CHARGE, eye))
  const { ray, radius, scale } = sight()
  expect(ray.z + eye.z).toBeCloseTo(shot.target.z, 8)
  expect(ray.z + eye.z).toBeGreaterThan(player.z)
  expect(scale[player.id]).toBe(1)
  expect(scale[near.id]).toBeGreaterThan(0)
  expect(scale[near.id]).toBeLessThan(1)
  expect(scale[far.id]).toBe(0)
  // At the rear archer's depth the central cut is less than a tenth of
  // the capsule radius. The rest of their silhouette remains readable.
  const sine = (radius * scale[near.id]) / ray.length()
  const extent = ((near.z - eye.z) * sine) / Math.sqrt(1 - sine * sine)
  expect(extent).toBeGreaterThan(0)
  expect(extent).toBeLessThan(near.radius / 10)
})

it('closes the rear clearance progressively on either side and never carries it through a wall', () => {
  const { near, eye, sight, game } = crossing()
  const peak = sight().scale[near.id]
  expect(peak).toBe(0.6)
  for (const sign of [-1, 1]) {
    let last = peak
    for (const fraction of [0.7, 0.8, 0.9, 0.99, 1.01]) {
      near.x = eye.x + sign * fraction * near.radius
      const amount = sight().scale[near.id]
      expect(amount).toBeLessThan(last)
      expect(amount).toBeGreaterThanOrEqual(0)
      last = amount
    }
    expect(last).toBe(0)
  }
  near.x = eye.x
  expect(sight().scale[near.id]).toBe(peak)
  game.maze.walls[9 * SIZE + 9] = 1
  expect(sight().scale[near.id]).toBe(0)
})

// Exercise the real material hooks with a stateful GL stand-in. Deliberately
// start with a non-default channel mask so a blanket reset would fail.
function coverageFixture(samples: number) {
  const state = { mask: [true, false, true, true], enabled: false }
  const gl = {
    SAMPLES: 1,
    COLOR_WRITEMASK: 2,
    SAMPLE_ALPHA_TO_COVERAGE: 3,
    getContextAttributes: () => ({ antialias: true }),
    getParameter: vi.fn((what) => (what === 1 ? samples : state.mask.slice())),
    isEnabled: vi.fn(() => state.enabled),
    enable: vi.fn(() => {
      state.enabled = true
    }),
    disable: vi.fn(() => {
      state.enabled = false
    }),
    colorMask: vi.fn((...channels: boolean[]) => {
      state.mask = channels
    }),
  }
  const fixture = crossing(gl as unknown as WebGL2RenderingContext)
  const mesh = new Mesh('occluder', fixture.scene)
  const pass = fixture.scene.activeCamera!.renderPassId
  engine.currentRenderPassId = pass
  return { ...fixture, mesh, gl, state, pass }
}

it('feathers only the rear silhouette without widening its clear aperture or changing aim', () => {
  const { sight, near, far, player, eye, game } = coverageFixture(4)
  const original = aim(game.maze, player, [player, far], MAX_CHARGE, eye)
  const { scale, fade } = sight()
  expect(fade).toEqual([0, 1, 0, 0, 0, 0, 0, 0])
  expect(scale[near.id]).toBe(0.6)
  for (const sign of [-1, 1]) {
    let previous = 1
    for (const offset of [0.65, 1.05, 1.5, 1.8, 2.01]) {
      near.x = eye.x + sign * offset * near.radius
      const state = sight()
      expect(state.fade![near.id]).toBeLessThan(previous)
      if (offset >= 1) expect(state.scale[near.id]).toBe(0)
      previous = state.fade![near.id]
      expect(aim(game.maze, player, game.actors, MAX_CHARGE, eye)).toEqual(original)
    }
    expect(previous).toBe(0)
  }
})

it('restores solid coverage on losing the target, passing the eye or crossing the bow', () => {
  const { sight, near, far, player, eye, game } = coverageFixture(4)
  const reset = () => expect(sight().fade).toEqual(new Array(8).fill(0))
  expect(sight().fade![near.id]).toBe(1)
  far.hp = 0
  reset()
  far.hp = 5
  game.maze.walls[9 * SIZE + 9] = 1
  reset()
  game.maze.walls.fill(0)
  expect(sight().fade![near.id]).toBe(1)
  for (const z of [eye.z - 0.1, eye.z, player.z - 0.3, player.z + 1]) {
    near.z = z
    reset()
  }
  near.z = 37.6
  expect(sight().fade![near.id]).toBe(1)
  player.hp = 0
  reset()
})

it('scopes sample coverage to the crossing draw and restores alpha writes and prior GL state', () => {
  const { material, mesh, sight, state, gl, near, player, light, pass } = coverageFixture(4)
  sight()
  const original = state.mask.slice()
  material.onBindObservable.notifyObservers(mesh)
  // A repeated bind must not replace the snapshot with the modified mask.
  material.onBindObservable.notifyObservers(mesh)
  expect(state).toEqual({ mask: [true, false, true, false], enabled: true })
  expect(gl.enable).toHaveBeenCalledWith(gl.SAMPLE_ALPHA_TO_COVERAGE)
  material.onUnBindObservable.notifyObservers(material)
  expect(state).toEqual({ mask: original, enabled: false })
  expect(gl.disable).toHaveBeenCalledWith(gl.SAMPLE_ALPHA_TO_COVERAGE)
  // Preserve a pre-existing coverage pass with alpha writes disabled.
  state.enabled = true
  state.mask[3] = false
  material.onBindObservable.notifyObservers(mesh)
  material.onUnBindObservable.notifyObservers(material)
  expect(state).toEqual({ mask: [true, false, true, false], enabled: true })

  const wall = light.surface('wall')
  gl.getParameter.mockClear()
  wall.onBindObservable.notifyObservers(mesh)
  wall.onUnBindObservable.notifyObservers(wall)
  engine.currentRenderPassId = pass + 1
  material.onBindObservable.notifyObservers(mesh)
  material.onUnBindObservable.notifyObservers(material)
  engine.currentRenderPassId = pass
  near.z = player.z + 1
  sight()
  material.onBindObservable.notifyObservers(mesh)
  material.onUnBindObservable.notifyObservers(material)
  expect(gl.getParameter).not.toHaveBeenCalled()
  expect(gl.enable).toHaveBeenCalledTimes(1)
  expect(gl.disable).toHaveBeenCalledTimes(1)
  expect(gl.colorMask).toHaveBeenCalledTimes(2)
})

it('queries normal opaque state only once for multiple batches and resamples on the next frame', () => {
  const { light, material, sight, mesh, state, gl } = coverageFixture(4)
  const other = light.surface('brass')
  state.mask.fill(true)
  sight()
  gl.getParameter.mockClear()
  for (const mat of [material, other, material]) {
    mat.onBindObservable.notifyObservers(mesh)
    expect(state).toEqual({ mask: [true, true, true, false], enabled: true })
    mat.onUnBindObservable.notifyObservers(mat)
    expect(state).toEqual({ mask: [true, true, true, true], enabled: false })
  }
  expect(gl.getParameter).toHaveBeenCalledTimes(1)
  expect(gl.isEnabled).toHaveBeenCalledTimes(1)
  state.mask = [false, true, false, true]
  state.enabled = true
  sight()
  material.onBindObservable.notifyObservers(mesh)
  expect(gl.getParameter).toHaveBeenCalledTimes(2)
  expect(gl.isEnabled).toHaveBeenCalledTimes(2)
  material.dispose()
  expect(state).toEqual({ mask: [false, true, false, true], enabled: true })
})

it('retains the bounded hard cut on single-sample devices without changing GL state', () => {
  const { material, mesh, gl, sight, near } = coverageFixture(1)
  expect(sight().scale[near.id]).toBe(0.6)
  expect(sight().fade).toBeUndefined()
  material.onBindObservable.notifyObservers(mesh)
  material.onUnBindObservable.notifyObservers(material)
  expect(gl.enable).not.toHaveBeenCalled()
  expect(gl.colorMask).not.toHaveBeenCalled()
  expect(material.options.defines).not.toContain('SIGHT_COVERAGE')
})

it.each([10, 110])(
  'bounds the single-sample view inside a visible %i XP target and clears stale views',
  (xp) => {
    const { game, player, eye, near, far, sight } = coverageFixture(1)
    Object.assign(far, statsFor(xp))
    eye.y = 1.36 * far.scale
    const empty = () => expect(sight().body).toEqual([0, 0, 0, 0])
    expect(sight().body![3]).toBeCloseTo(far.scale)
    for (const pitch of [-0.025, 0, 0.02, 0.035]) {
      player.pitch = pitch
      for (const offset of [0, 0.12, 0.18, 0.32]) {
        far.x = eye.x + offset * far.scale
        const [dx, dy, dz, extent] = sight().body!
        if (offset > 0.2) expect(extent).toBe(0)
        if (!extent) continue
        expect(dx).toBeCloseTo(0)
        expect(dy / dz).toBeCloseTo(Math.tan(pitch))
        const y = eye.y + dy
        const spine = Math.max(far.radius, Math.min(y, far.height - far.radius))
        const miss = Math.hypot(eye.x + dx - far.x, y - spine, eye.z + dz - far.z)
        expect(miss + (0.23 + 0.166) * extent).toBeLessThanOrEqual(far.radius + 1e-7)
      }
    }
    far.x = eye.x
    player.pitch = 0
    expect(sight().body![3]).toBeGreaterThan(0)
    game.maze.walls[9 * SIZE + 9] = 1
    empty()
    game.maze.walls.fill(0)
    far.hp = 0
    empty()
    far.hp = 5
    near.z = player.z + 1
    empty()
  },
)

it('never cuts through a forward fighter or a side-by-side overlap', () => {
  const { game, player, near, far, eye, sight } = crossing()
  expect(sight().scale[near.id]).toBeGreaterThan(0)
  for (const z of [39.5, 40, 40.2, 41.6]) {
    near.z = z
    const { scale } = sight()
    expect(scale[near.id]).toBe(0)
    expect(scale[far.id]).toBe(0)
  }
  const shot = aim(game.maze, player, game.actors, MAX_CHARGE, eye)
  expect(shot.target.z).toBeLessThan(near.z)
  expect(sight().ray.z + eye.z).toBeCloseTo(shot.target.z, 8)
})

it('withdraws rear clearance outside the sightline, behind the eye, and without a legal target', () => {
  const { game, near, far, eye, sight } = crossing()
  expect(sight().scale[near.id]).toBeGreaterThan(0)
  near.x = eye.x + near.radius + 0.01
  expect(sight().scale[near.id]).toBe(0)
  near.x = eye.x
  near.z = eye.z - 1
  expect(sight().scale[near.id]).toBe(0)
  near.z = 37.6
  far.z = 46.5
  expect(sight().scale[near.id]).toBeGreaterThan(0)
  game.maze.walls[9 * SIZE + 9] = 1
  expect(sight().radius).toBe(0)
  expect(sight().scale[near.id]).toBe(0)
  game.maze.walls.fill(0)
  far.hp = 0
  expect(sight().scale[near.id]).toBe(0)
})

it('clears only the foremost live capsule, with no stale opening after it leaves the reticle', () => {
  const { player, near, far, eye, sight } = lane()
  far.hp = far.maxHp
  expect(sight().ray.z).toBeCloseTo(near.z - eye.z - near.radius, 8)
  near.x += near.radius + 0.01
  expect(sight().ray.z).toBeCloseTo(far.z - eye.z - far.radius, 8)
  far.hp = 0
  expect(sight().radius).toBe(0)
  near.x = player.x
  near.z = player.z + VISION + 0.01
  expect(sight().radius).toBe(0)
  near.z = player.z + CELL
  expect(sight().radius).toBeGreaterThan(0)
  player.yaw = Math.PI
  expect(sight().radius).toBe(0)
  player.yaw = 0
  player.hp = 0
  expect(sight().radius).toBe(0)
})

it('keeps the silhouette solid when only the shoulder camera can see around a corner', () => {
  const { game, player, near, eye, sight } = lane()
  const edge = 9 * CELL
  player.x = edge - 0.5
  eye.x = near.x = edge + 0.36
  expect(sight().radius).toBeGreaterThan(0)
  game.maze.walls[6 * SIZE + 8] = 1
  expect(hasLineOfSight(game.maze, eye, near)).toBe(true)
  expect(hasLineOfSight(game.maze, player, near)).toBe(false)
  expect(sight().radius).toBe(0)
})

it('rejects a visible sliver of a capsule if its centre is hidden from the camera', () => {
  const { game, player, near, eye, sight } = lane()
  const edge = 9 * CELL
  Object.assign(player, { x: edge + 0.85, z: 6.5 * CELL })
  Object.assign(near, { x: edge - 0.1, z: 7.1 * CELL })
  eye.x = edge + 0.65
  const end = new Vector3(edge + 0.05, eye.y, near.z)
  player.yaw = Math.atan2(end.x - eye.x, end.z - eye.z)
  expect(sight().radius).toBeGreaterThan(0)
  game.maze.walls[6 * SIZE + 8] = 1
  expect(sweep(game.maze, eye, end, game.actors, player.id, 0)?.actor).toBe(near)
  expect(hasLineOfSight(game.maze, player, near)).toBe(true)
  expect(hasLineOfSight(game.maze, eye, near)).toBe(false)
  expect(sight().radius).toBe(0)
})

it('rejects a wall in the reticle even if both lines to the target centre are clear', () => {
  const { game, player, near, eye, sight } = lane()
  const edge = 9 * CELL
  eye.x = player.x = near.x = edge + 0.18
  near.z = 7.1 * CELL
  player.yaw = Math.atan2(-0.28, near.z - eye.z)
  expect(sight().radius).toBeGreaterThan(0)
  game.maze.walls[6 * SIZE + 8] = 1
  expect(hasLineOfSight(game.maze, player, near)).toBe(true)
  expect(hasLineOfSight(game.maze, eye, near)).toBe(true)
  expect(sight().radius).toBe(0)
})

it('narrows at the rounded end of a capsule and closes completely above the head', () => {
  const { player, near, eye, sight } = lane()
  const distance = near.z - eye.z
  const centre = sight().radius
  player.pitch = Math.atan2(near.height - eye.y - 0.05, distance)
  const cap = sight()
  expect(cap.ray.y + eye.y).toBeGreaterThan(near.height - near.radius)
  expect(cap.radius).toBeGreaterThan(0)
  expect(cap.radius).toBeLessThan(centre / 4)
  player.pitch = Math.atan2(near.height - eye.y + 0.05, distance)
  expect(sight().radius).toBe(0)
})

it.each([10, 110])('keeps the clearance cone inside a %i XP target as aim grazes its edge', (xp) => {
  const { game, player, near, eye, sight } = lane()
  Object.assign(near, statsFor(xp))
  for (const distance of [6, 14, 24]) {
    near.z = eye.z + distance
    let previousSine = Infinity
    for (const offset of [0, 0.6, 0.95, 0.999]) {
      near.x = eye.x + offset * near.radius
      const { ray, radius } = sight()
      const sine = radius / ray.length()
      expect(sine).toBeGreaterThan(0)
      expect(sine).toBeLessThanOrEqual(0.032 + Number.EPSILON)
      // The impact plane recedes as aim moves away from centre. Compare
      // the angle seen by the player rather than world metres on that plane.
      expect(sine).toBeLessThanOrEqual(previousSine + Number.EPSILON)
      previousSine = sine
      // Every edge ray of the shader's angular window must hit this
      // opponent even without arrow padding, regardless of display size.
      for (let j = 0; j < 16; j++) {
        const angle = (Math.PI * j) / 8
        const direction = new Vector3(
          sine * Math.cos(angle),
          sine * Math.sin(angle),
          Math.sqrt(1 - sine ** 2),
        )
        const end = eye.add(direction.scale(distance + 1))
        expect(sweep(game.maze, eye, end, game.actors, player.id, 0)?.actor).toBe(near)
      }
    }
    expect(previousSine).toBeLessThan(0.0001)
    near.x = eye.x + near.radius + 0.001
    expect(sight().radius).toBe(0)
  }
})

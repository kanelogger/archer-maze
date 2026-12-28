import { afterEach, expect, it, vi } from 'vitest'
import { Ray } from '@babylonjs/core/Culling/ray.core'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { CELL, LEVELS, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { die } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { statsFor } from '../core/progression'
import type { Command } from '../core/types'
import { ShoulderCamera } from '../scene/ShoulderCamera'
import { WorldScene } from '../scene/WorldScene'

afterEach(() => vi.unstubAllGlobals())

// NullEngine has no 2D canvas. Only the backing stores of the baked textures
// (AO, footprints and power icons) are stubs. Both bow models are real.
function stubTextureCanvas() {
  vi.stubGlobal(
    'Path2D',
    class {
      rect() {}
    },
  )
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return {
          fillRect() {},
          fill() {},
          save() {},
          restore() {},
          translate() {},
          scale() {},
          stroke() {},
          createRadialGradient: () => ({ addColorStop() {} }),
        }
      }
    },
  )
}

it('keeps both scarf pieces opaque to glow but reserves the camera body cut for the fixed collar', () => {
  stubTextureCanvas()
  const engine = new NullEngine()
  const include = vi.spyOn(GlowLayer.prototype, 'addIncludedOnlyMesh')
  const setFloat = vi.spyOn(ShaderMaterial.prototype, 'setFloat')
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(3172742380)
    new ShoulderCamera(scene, game.maze)
    new WorldScene(scene, game, 3172742380)
    for (const name of ['lamps', 'neck wrap', 'scarf tails']) {
      const mesh = scene.getMeshByName(name)
      expect(mesh, name).toBeTruthy()
      if (name !== 'lamps') {
        const values = setFloat.mock.calls.filter(
          ([key], i) => key === 'freeFabric' && setFloat.mock.contexts[i] === mesh!.material,
        )
        expect(values, name).toEqual([['freeFabric', name === 'scarf tails' ? 1 : 0]])
      }
      expect(
        include.mock.calls.filter(([entry]) => entry === mesh),
        name,
      ).toHaveLength(1)
    }
  } finally {
    include.mockRestore()
    setFloat.mockRestore()
    engine.dispose()
  }
})

it('assembling in idle slices preserves the seeded scene, camera and initial simulation', () => {
  stubTextureCanvas()
  const prepare = (staged: boolean) => {
    const engine = new NullEngine()
    try {
      const seed = 3172742380
      const game = new GameSimulation(seed)
      const initial = structuredClone(game.actors)
      const scene = new Scene(engine)
      const draw = vi.spyOn(scene, 'render')
      const view = new ShoulderCamera(scene, game.maze)
      const player = game.actors[0]
      view.update(player, 0)
      const world = new WorldScene(scene, game, seed, staged)
      let slices = 0
      while (!world.prepare(0)) {
        // An expired deadline must still advance the generator.
        if (++slices > 100) throw Error('Stalled during world assembly')
      }
      expect(slices > 0).toBe(staged)
      expect(world.prepare(0)).toBe(true)
      view.present(player)
      world.render(0, view.distance, game.actors, 0, view.weaponMix, true)
      expect(draw).not.toHaveBeenCalled()
      expect(game.tick).toBe(0)
      expect(game.actors).toEqual(initial)
      return {
        camera: view.camera.position.asArray(),
        meshes: scene.meshes.map((mesh) => [
          mesh.name,
          mesh.getTotalVertices(),
          mesh.getTotalIndices(),
          mesh.isEnabled(),
          ...mesh.computeWorldMatrix(true).asArray(),
        ]),
        materials: scene.materials.map((m) => m.name),
        textures: scene.textures.length,
      }
    } finally {
      engine.dispose()
    }
  }
  expect(prepare(true)).toEqual(prepare(false))
})

// NullEngine does not run GLSL. At rest and during a draw, the entire model
// shares a single morph weight. Cast the optical axis and four nearby rays
// through the actual indexed triangles in model space, without reimplementing
// the camera's projection, shader depth remap or the draw animation.
function checkReticle(mesh: Mesh) {
  const { matrices, vectors3, floats } = mesh.material!.serialize()
  expect(floats.loaded).toBe(1)
  expect(floats.recoil).toBe(0)
  expect(floats.pull).toBeCloseTo(floats.handPull)
  const transform = Matrix.FromArray(matrices.pose)
  transform.setTranslation(Vector3.FromArray(vectors3.grip))
  expect(transform.determinant()).toBeCloseTo(1)
  const inverse = Matrix.Invert(transform)
  const rest = mesh.getVerticesData('position')!
  const flex = mesh.getVerticesData('flex')!
  const indices = mesh.getIndices()!
  const points = Array.from({ length: mesh.getTotalVertices() }, (_, i) =>
    Vector3.FromArray(rest, i * 3).addInPlace(Vector3.FromArray(flex, i * 4).scale(floats.pull)),
  )
  expect(points.every((p) => Number.isFinite(p.x + p.y + p.z))).toBe(true)
  expect(indices.length).toBeGreaterThan(0)
  for (const [x, y] of [
    [0, 0],
    [-0.03, 0],
    [0.03, 0],
    [0, -0.03],
    [0, 0.03],
  ]) {
    const ray = Ray.Transform(new Ray(Vector3.Zero(), new Vector3(x, y, 1).normalize()), inverse)
    for (let j = 0; j < indices.length; j += 3) {
      if (ray.intersectsTriangle(points[indices[j]], points[indices[j + 1]], points[indices[j + 2]])) {
        throw Error(`Bow triangle ${j / 3} occludes reticle ray (${x}, ${y}) at draw ${floats.pull}`)
      }
    }
  }
}

function fixture(xp: number) {
  const game = new GameSimulation(5)
  const p = game.actors[0]
  // Only the local player contributes to the instanced third-person bow.
  game.actors.length = 1
  const maze = game.maze
  maze.walls.fill(1)
  maze.plazas.length = maze.open.length = 0
  for (let z = 2; z < 15; z++) {
    const i = z * SIZE + 9
    maze.walls[i] = 0
    maze.open.push(i)
  }
  Object.assign(p, statsFor(xp), center(maze.open[1]), { yaw: 0, z: 3 * CELL })
  const engine = new NullEngine({
    renderWidth: 1920,
    renderHeight: 1080,
    textureSize: 128,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  })
  const scene = new Scene(engine)
  const view = new ShoulderCamera(scene, maze)
  view.update(p, 0)
  const world = new WorldScene(scene, game, 5)
  const near = scene.getMeshByName('first person recurve') as Mesh
  const far = scene.getMeshByName('laminated recurve') as Mesh
  const counts = () => [scene.meshes.length, scene.materials.length, scene.textures.length]
  // Warming behind the loading overlay intentionally submits both models.
  world.render(0, view.distance, game.actors, 1, view.weaponMix, true)
  const baseline = counts()
  // Batch mutates this original buffer on each draw. Babylon's convenience
  // thinInstanceGetWorldMatrices() would cache only the first submission.
  const limbs = far.getVertexBuffer('world0')!.getData() as Float32Array
  const initialZ = limbs[14]

  function step(command: Partial<Command> = {}) {
    game.crystals.length = game.orbs.length = 0
    game.step({
      yaw: 0,
      pitch: -0.06,
      move: { x: 0, z: 0 },
      draw: false,
      release: false,
      camera: view.shotOrigin,
      ...command,
    })
    for (const e of game.events) world.event(e)
    view.update(p, STEP)
    view.present(p)
    world.step()
    world.render(STEP, view.distance, game.actors, 1, view.weaponMix)
    const camera = view.camera
    for (const matrix of [camera.getViewMatrix(), camera.getProjectionMatrix()]) {
      expect(matrix.m.every(Number.isFinite)).toBe(true)
    }
    expect(camera.position.y).toBeLessThanOrEqual(3.300001)
    expect(hasLineOfSight(maze, p, camera.position)).toBe(true)
    if (p.hp) {
      expect(near.isEnabled()).toBe(!far.isEnabled())
      expect(near.isEnabled()).toBe(view.weaponMix > 0)
      if (far.isEnabled()) {
        expect(far.thinInstanceCount).toBe(2)
        expect(limbs.subarray(0, 32).every(Number.isFinite)).toBe(true)
      } else {
        const { matrices, vectors3, floats } = near.material!.serialize()
        expect(matrices.pose.every(Number.isFinite)).toBe(true)
        expect(vectors3.grip.every(Number.isFinite)).toBe(true)
        expect(Object.values(floats).every(Number.isFinite)).toBe(true)
      }
    } else {
      expect(view.weaponMix).toBe(0)
      expect(near.isEnabled()).toBe(false)
    }
  }
  const walk = (x: number, z: number, ticks: number) => {
    for (let i = 0; i < ticks; i++) step({ move: { x, z } })
  }
  return {
    game,
    p,
    near,
    far,
    view,
    step,
    walk,
    baseline,
    counts,
    initialZ,
    limbs,
    dispose() {
      scene.dispose()
      engine.dispose()
    },
  }
}

it.each([LEVELS[0], LEVELS[5]])('keeps one bow through ten camera transitions at %i XP', (xp) => {
  stubTextureCanvas()
  const { game, p, near, far, view, step, walk, baseline, counts, initialZ, limbs, dispose } = fixture(xp)
  try {
    step()
    expect(far.isEnabled()).toBe(true)
    for (let i = 0; i < 10; i++) {
      walk(0, -1, 48)
      expect(p.z).toBeCloseTo(2 * CELL + p.radius)
      expect(near.isEnabled()).toBe(true)
      walk(0, 1, 48)
      expect(far.isEnabled()).toBe(true)
    }
    expect(limbs[14]).not.toBeCloseTo(initialZ)
    // Scrape the right wall and keep the rear view with the shoulder folded in.
    for (let i = 0; i < 30; i++) {
      step({ move: { x: 1, z: 0.5 } })
      expect(far.isEnabled()).toBe(true)
    }
    expect(p.x).toBeCloseTo(10 * CELL - p.radius)
    expect(view.camera.position.x).toBeLessThan(10 * CELL)
    walk(0, -1, 100)
    expect(near.isEnabled()).toBe(true)
    checkReticle(near)
    const ticks = Math.round(MAX_CHARGE / STEP)
    for (let i = 1; i <= ticks; i++) {
      step({ draw: true })
      if (i % 9 === 0) checkReticle(near)
    }
    expect(p.charge).toBeCloseTo(MAX_CHARGE)
    step({ draw: true, move: { x: -1, z: 0 }, pitch: 0.18 })
    checkReticle(near)
    expect(near.material!.serialize().floats.pull).toBeCloseTo(1)
    step({ release: true })
    expect(near.material!.serialize().floats.loaded).toBe(0)
    expect(game.arrows).toHaveLength(1)
    walk(0, 0, 18)
    checkReticle(near)
    // A fast turn must hand off to the other model without a double draw.
    for (let i = 0; i < 15; i++) step({ yaw: Math.PI })
    expect(far.isEnabled()).toBe(true)
    step()
    expect(near.isEnabled()).toBe(true)
    checkReticle(near)
    // A full draw during the reverse turn still presents the arrow and
    // releases it immediately, even before the lowered carry has settled.
    for (let i = 0; i < ticks; i++) step({ yaw: Math.PI, draw: true })
    expect(far.isEnabled()).toBe(true)
    step({ draw: true })
    expect(near.isEnabled()).toBe(true)
    expect(view.weaponMix).toBeLessThan(0.5)
    expect(near.material!.serialize().floats.pull).toBeCloseTo(1)
    checkReticle(near)
    step({ release: true })
    expect(near.material!.serialize().floats.loaded).toBe(0)
    expect(game.events.filter((e) => e.type === 'shot')).toHaveLength(1)
    expect(game.arrows).toHaveLength(1)
    die(p, game.time)
    walk(0, 0, 65)
    expect(far.isEnabled()).toBe(false)
    expect(counts()).toEqual(baseline)
  } finally {
    dispose()
  }
})

function checkDaggersReticle(mesh: Mesh) {
  const { matrices, vectors3 } = mesh.material!.serialize()
  const rest = mesh.getVerticesData('position')!
  const partInfo = mesh.getVerticesData('partInfo')!
  const indices = mesh.getIndices()!
  const matL = Matrix.FromArray(matrices.poseL)
  matL.setTranslation(Vector3.FromArray(vectors3.gripL))
  const matR = Matrix.FromArray(matrices.poseR)
  matR.setTranslation(Vector3.FromArray(vectors3.gripR))
  const invL = Matrix.Invert(matL)
  const invR = Matrix.Invert(matR)
  const points = Array.from({ length: mesh.getTotalVertices() }, (_, i) => Vector3.FromArray(rest, i * 3))
  expect(points.every((p) => Number.isFinite(p.x + p.y + p.z))).toBe(true)
  for (const [x, y] of [
    [0, 0],
    [-0.03, 0],
    [0.03, 0],
    [0, -0.03],
    [0, 0.03],
  ]) {
    const rayL = Ray.Transform(new Ray(Vector3.Zero(), new Vector3(x, y, 1).normalize()), invL)
    const rayR = Ray.Transform(new Ray(Vector3.Zero(), new Vector3(x, y, 1).normalize()), invR)
    for (let j = 0; j < indices.length; j += 3) {
      const a = indices[j]
      const ray = partInfo[a * 4 + 1] >= 0 ? rayR : rayL
      if (ray.intersectsTriangle(points[a], points[indices[j + 1]], points[indices[j + 2]])) {
        throw Error(`Dagger triangle ${j / 3} occludes reticle ray (${x}, ${y})`)
      }
    }
  }
}

it('switches safely between bow and dual daggers before and after assembly with single weaponMix gating', () => {
  stubTextureCanvas()
  const engine = new NullEngine({
    renderWidth: 1920,
    renderHeight: 1080,
    textureSize: 128,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  })
  try {
    const game = new GameSimulation(5, false, 'archer')
    const p = game.actors[0]
    game.actors.length = 1
    const maze = game.maze
    maze.walls.fill(1)
    maze.plazas.length = maze.open.length = 0
    for (let z = 2; z < 15; z++) {
      const i = z * SIZE + 9
      maze.walls[i] = 0
      maze.open.push(i)
    }
    Object.assign(p, center(maze.open[1]), { yaw: 0, z: 3 * CELL })
    const scene = new Scene(engine)
    const view = new ShoulderCamera(scene, maze)
    view.update(p, 0)
    const world = new WorldScene(scene, game, 5, true)

    // Safe to call BEFORE assemble() finishes (must not touch uninitialized assets).
    expect(() => world.setPlayerRole('assassin')).not.toThrow()
    game.setPlayerRole('assassin')
    while (!world.prepare(0)) {
      /* advance staged build */
    }
    view.present(p)
    world.render(0, view.distance, game.actors, 1, view.weaponMix, true)
    // Lazy ViewBow: launching/preparing as Assassin must NOT allocate ViewBow.
    expect(scene.getMeshByName('first person recurve')).toBeNull()
    const nearDaggers = scene.getMeshByName('first person daggers') as Mesh
    const blade = scene.getMeshByName('dagger blade') as Mesh
    expect(nearDaggers.isEnabled()).toBe(true)
    checkDaggersReticle(nearDaggers)

    // Outside wall: 3rd-person daggers visible, 1st-person daggers hidden.
    world.render(STEP, view.distance, game.actors, 1, view.weaponMix, false)
    expect(view.weaponMix).toBe(0)
    expect(nearDaggers.isEnabled()).toBe(false)
    expect(scene.getMeshByName('first person recurve')).toBeNull()
    expect(blade.isEnabled()).toBe(true)
    expect(blade.thinInstanceCount).toBe(2)

    // Push against north wall: 1st-person daggers appear, 3rd-person body & blades vanish together.
    for (let i = 0; i < 48; i++) {
      game.step({ yaw: 0, pitch: 0, move: { x: 0, z: -1 }, draw: false, release: false })
      view.update(p, STEP)
      view.present(p)
      world.step()
      world.render(STEP, view.distance, game.actors, 1, view.weaponMix)
      expect(scene.getMeshByName('first person recurve')).toBeNull()
      expect(nearDaggers.isEnabled()).toBe(view.weaponMix > 0)
      expect(blade.isEnabled()).toBe(view.weaponMix === 0)
    }
    expect(nearDaggers.isEnabled()).toBe(true)

    // Trigger slash in 1st person and confirm finite matrices & slashGlow.
    world.event({ type: 'slash', actor: 0, x: p.x, z: p.z, y: 1.24, yaw: 0, side: 1 })
    game.tick += 5
    world.render(STEP, view.distance, game.actors, 1, view.weaponMix)
    const { matrices, floats } = nearDaggers.material!.serialize()
    expect(matrices.poseL.every(Number.isFinite)).toBe(true)
    expect(matrices.poseR.every(Number.isFinite)).toBe(true)
    expect(floats.slashGlow).toBeGreaterThan(0)

    // Switch back to archer after assembly: bow is lazily created and daggers disabled.
    game.actors[0].role = 'archer'
    world.setPlayerRole('archer')
    world.render(STEP, view.distance, game.actors, 1, view.weaponMix)
    const nearBow = scene.getMeshByName('first person recurve') as Mesh
    expect(nearBow).toBeTruthy()
    expect(nearDaggers.isEnabled()).toBe(false)
    expect(nearBow.isEnabled()).toBe(true)
  } finally {
    engine.dispose()
  }
})

it('does not allocate ViewBow or ViewDaggers for the inactive role when launching directly', () => {
  stubTextureCanvas()
  const engine = new NullEngine({
    renderWidth: 1920,
    renderHeight: 1080,
    textureSize: 128,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  })
  try {
    const assassinGame = new GameSimulation(5, false, 'assassin')
    const assassinScene = new Scene(engine)
    const assassinView = new ShoulderCamera(assassinScene, assassinGame.maze)
    assassinView.update(assassinGame.actors[0], 0)
    const assassinWorld = new WorldScene(assassinScene, assassinGame, 5)
    assassinWorld.render(0, assassinView.distance, assassinGame.actors, 1, assassinView.weaponMix, true)
    expect(assassinScene.getMeshByName('first person recurve')).toBeNull()
    expect(assassinScene.getMeshByName('first person daggers')?.isEnabled()).toBe(true)

    const archerGame = new GameSimulation(5, false, 'archer')
    const archerScene = new Scene(engine)
    const archerView = new ShoulderCamera(archerScene, archerGame.maze)
    archerView.update(archerGame.actors[0], 0)
    const archerWorld = new WorldScene(archerScene, archerGame, 5)
    archerWorld.render(0, archerView.distance, archerGame.actors, 1, archerView.weaponMix, true)
    expect(archerScene.getMeshByName('first person daggers')).toBeNull()
    expect(archerScene.getMeshByName('first person recurve')?.isEnabled()).toBe(true)
  } finally {
    engine.dispose()
  }
})

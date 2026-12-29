import { afterEach, expect, it, vi } from 'vitest'
import { Ray } from '@babylonjs/core/Culling/ray.core'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import { BOOST, CELL, LEVELS, MAX_CHARGE, SIZE, STEP } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { die } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { statsFor } from '../core/progression'
import type { Command } from '../core/types'
import { ARC_STEPS } from '../scene/BladeWake'
import { Doublet } from '../scene/Doublet'
import { Presentation } from '../scene/Presentation'
import { ShoulderCamera } from '../scene/ShoulderCamera'
import { StickmanRig } from '../scene/StickmanRig'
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

// NullEngine does not run GLSL. Reconstruct vertex positions in model
// space so the optical axis can be tested against real indexed triangles,
// including the separate hand and arrow motions after a release.
function checkReticle(mesh: Mesh, releasing = false) {
  const { matrices, vectors3, floats } = mesh.material!.serialize()
  if (!releasing) {
    expect(floats.loaded).toBe(1)
    expect(floats.recoil).toBe(0)
    expect(floats.pull).toBeCloseTo(floats.handPull)
  }
  const transform = Matrix.FromArray(matrices.pose)
  transform.setTranslation(Vector3.FromArray(vectors3.grip))
  expect(transform.determinant()).toBeCloseTo(1)
  const inverse = Matrix.Invert(transform)
  const rest = mesh.getVerticesData('position')!
  const flex = mesh.getVerticesData('flex')!
  const tailoring = mesh.getVerticesData('tailoring')!
  const indices = mesh.getIndices()!
  const part = (i: number) => Math.floor(flex[i * 4 + 3] * 0.1)
  const points = Array.from({ length: mesh.getTotalVertices() }, (_, i) => {
    const tag = part(i)
    let pull = tag === 2 ? floats.handPull : floats.pull
    if (tailoring[i * 3 + 1] > 0.5) pull = Math.max(0, Math.min(1, pull))
    const p = Vector3.FromArray(rest, i * 3).addInPlace(Vector3.FromArray(flex, i * 4).scale(pull))
    if (tag === 2) {
      const finger = tailoring[i * 3 + 2]
      p.addInPlaceFromFloats(
        (0.14 - 0.021 * finger) * floats.recoil,
        (-0.21 + 0.002 * finger) * floats.recoil,
        (-0.2 + 0.027 * finger) * floats.recoil,
      )
    }
    if (tag === 1) p.addInPlace(new Vector3(0.135, -0.7, -0.18).scale(1 - floats.loaded))
    return p
  })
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
      if (floats.loaded < 0.001 && part(indices[j]) === 1) continue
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

it('keeps the sight clear through recoil, stow and the switch to one world bow', () => {
  stubTextureCanvas()
  const { near, far, view, step, walk, dispose } = fixture(10)
  try {
    walk(0, -1, 48)
    for (let tick = 0; tick < 55; tick++) step({ draw: true })
    expect(near.material!.serialize().floats.pull).toBeCloseTo(1)
    let lowered = 0
    for (let i = 0; i < 20; i++) {
      step({ release: i === 0, move: { x: 0, z: 1 }, yaw: i * 0.14 })
      if (far.isEnabled()) break
      if (view.weaponMix < 0.98) {
        checkReticle(near, true)
        lowered++
      }
    }
    expect(lowered).toBe(3)
    expect(far.isEnabled()).toBe(true)
    expect(near.isEnabled()).toBe(false)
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
    // Compare the leading wake sample with the steel tip actually drawn
    // by the vertex shader. No offset when switching to the near lens.
    const wake = scene.getMeshByName('blade wake')!
    const xyz = wake.getVerticesData('position')!
    const edge = ARC_STEPS * 2
    const { vectors3 } = nearDaggers.material!.serialize()
    for (let axis = 0; axis < 3; axis++) {
      const tip = vectors3.gripR[axis] + .402 * matrices.poseR[4 + axis]
      expect(xyz[edge * 3 + axis]).toBeCloseTo(tip, 5)
    }

    // Even a tucked hand still renders in the near weapon lens.
    world.render(STEP, view.distance, game.actors, 1, .26)
    const tucked = nearDaggers.material!.serialize()
    const lowered = wake.getVerticesData('position')!
    expect(lowered[edge * 3 + 1]).toBeCloseTo(tucked.vectors3.gripR[1] + .402 * tucked.matrices.poseR[5], 5)

    game.tick += 10
    world.event({ type: 'slash', actor: 0, x: p.x, z: p.z, y: 1.24, yaw: 0, side: -1 })
    game.tick += 4
    world.render(STEP, view.distance, game.actors, 1, 0)
    expect(wake.getVerticesData('color')![edge * 4 + 3]).toBeLessThan(2)
    world.render(STEP, view.distance, game.actors, 1, .26)
    const left = nearDaggers.material!.serialize()
    const switched = wake.getVerticesData('position')!
    for (let axis = 0; axis < 3; axis++) {
      const tip = left.vectors3.gripL[axis] + .402 * left.matrices.poseL[4 + axis]
      expect(switched[edge * 3 + axis]).toBeCloseTo(tip, 5)
    }

    // Switch back to archer after assembly: bow is lazily created and daggers disabled.
    game.actors[0].role = 'archer'
    world.setPlayerRole('archer')
    world.render(STEP, view.distance, game.actors, 1, view.weaponMix)
    const nearBow = scene.getMeshByName('first person recurve') as Mesh
    expect(nearBow).toBeTruthy()
    expect(scene.getMeshByName('first person daggers')).toBeNull()
    expect(nearDaggers.isEnabled()).toBe(false)
    expect(nearBow.isEnabled()).toBe(true)
  } finally {
    engine.dispose()
  }
})

it('applies cleave damage immediately, then recoils in sweep order from the original impact normals', () => {
  stubTextureCanvas()
  const engine = new NullEngine()
  const impacts = vi.spyOn(StickmanRig.prototype, 'impact')
  const poses = vi.spyOn(Doublet.prototype, 'skin')
  try {
    const game = new GameSimulation(88, false, 'assassin')
    const player = game.actors[0], late = game.actors[6], early = game.actors[7]
    game.orbs.length = game.crystals.length = 0
    for (const other of game.actors.slice(1, 6)) die(other, 0)
    Object.assign(player, center(game.maze.plazas[0]), statsFor(110, 'assassin'), { yaw: 0, speedTime: 10 })
    const origin = player.z + player.speed * BOOST * STEP
    // The +45° edge is hit first by a right-hand stroke even though this
    // victim comes last in the simulation. Both victims are initially idle.
    Object.assign(early, { x: player.x + 2.5, z: origin + 2.5, yaw: 0 })
    Object.assign(late, { x: player.x - 0.8, z: origin + 0.8, yaw: 0 })
    const scene = new Scene(engine)
    const view = new ShoulderCamera(scene, game.maze)
    const world = new WorldScene(scene, game, 88)
    const motion = new Presentation(game.actors)
    const step = () => {
      motion.save()
      game.step({
        move: { x: 0, z: 1 }, yaw: 0, pitch: 0, draw: true, release: false,
        pressed: !game.tick, held: true,
      })
      for (const event of game.events) world.event(event)
      view.update(player, STEP)
      world.step()
    }
    const render = (alpha: number) => {
      const pose = motion.sample(alpha)
      view.present(pose[0])
      poses.mockClear()
      world.render(STEP, view.distance, pose, alpha, view.weaponMix)
    }
    step()
    expect(game.events.filter(e => e.type === 'hurt').map(e => e.actor)).toEqual([6, 7])
    expect([early.hp, late.hp]).toEqual([3, 3])
    expect(game.history).toMatchObject({ slashes: 1, hits: 1, hitTargets: 2 })
    step()
    step()
    render(0.4) // 23 ms into the stroke
    render(0.4) // rendering the same simulation instant cannot advance contact
    expect(impacts).not.toHaveBeenCalled()
    render(0.8) // 30 ms
    expect(impacts.mock.calls.map(([, e]) => e.actor)).toEqual([7])
    // Group several simulation ticks into a single presentation frame.
    for (let i = 0; i < 5; i++) step()
    render(0.5) // 108 ms
    expect(player.z).toBeGreaterThan(late.z)
    expect(impacts).toHaveBeenCalledTimes(1)
    render(0.9) // 115 ms
    expect(impacts.mock.calls.map(([, e]) => e.actor)).toEqual([7, 6])
    const [, event] = impacts.mock.calls[1]
    expect(event.hit!.z).toBeLessThan(event.z)
    expect(event.hit!.x).toBeGreaterThan(event.x)
    for (let i = 0; i < 3; i++) step()
    render(1)
    const [, torso] = poses.mock.calls.find(([id]) => id === late.id)!
    expect(torso.upper.z - late.z).toBeGreaterThan(0.05)
    expect(torso.upper.x - late.x).toBeLessThan(-0.04)
    expect(impacts).toHaveBeenCalledTimes(2)
    expect([early.hp, late.hp]).toEqual([3, 3])
  } finally {
    poses.mockRestore()
    impacts.mockRestore()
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

it('retires a warmed bow even when the player picks daggers during the final assembly steps', () => {
  stubTextureCanvas()
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(3172742380)
    new ShoulderCamera(scene, game.maze)
    const world = new WorldScene(scene, game, 3172742380, true)
    for (let step = 0; step < 20 && !scene.getMeshByName('first person recurve'); step++)
      expect(world.prepare(0)).toBe(false)
    expect(scene.getMeshByName('first person recurve')).toBeTruthy()
    game.setPlayerRole('assassin')
    world.setPlayerRole('assassin')
    expect(world.prepare(Infinity)).toBe(true)
    expect(scene.getMeshByName('first person recurve')).toBeNull()
    expect(scene.getMeshByName('first person daggers')).toBeTruthy()
    const baseline = [scene.meshes.length, scene.materials.length, scene.textures.length]
    for (const role of ['archer', 'assassin', 'archer', 'assassin'] as const) {
      game.setPlayerRole(role)
      world.setPlayerRole(role)
      expect([scene.meshes.length, scene.materials.length, scene.textures.length]).toEqual(baseline)
    }
  } finally {
    engine.dispose()
  }
})

it('keeps the last armor shell continuous between a melee input, wrist contact and the afterglow', () => {
  stubTextureCanvas()
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(1, false, 'assassin')
    const [player, target] = game.actors
    game.orbs.length = game.crystals.length = 0
    for (const other of game.actors.slice(2)) die(other, 0)
    Object.assign(player, center(game.maze.plazas[0]), { yaw: 0 })
    Object.assign(target, { x: player.x, z: player.z + 2, armor: 2, armorTime: 7 })
    const view = new ShoulderCamera(scene, game.maze)
    const world = new WorldScene(scene, game, 1)
    const shield = scene.getMeshByName('shield') as Mesh
    const render = (alpha: number) => {
      view.present(player)
      world.render(STEP, view.distance, game.actors, alpha, view.weaponMix)
      if (!shield.isEnabled()) return undefined
      expect(shield.thinInstanceCount).toBe(1)
      return (shield.getVertexBuffer('wardHit')!.getData() as Float32Array)[3]
    }
    view.update(player, STEP)
    expect(render(1)).toBe(-1)
    game.step({ move: { x: 0, z: 0 }, yaw: 0, pitch: 0, pressed: true, draw: false, release: false })
    for (const event of game.events) world.event(event)
    expect(target.armor).toBe(0)
    expect(target.hp).toBe(target.maxHp)
    expect(render(1)).toBe(-1)
    // The simulation has crossed the deadline, but the presented wrist
    // is still at 66.7 ms. Only crossing 69 ms can trigger the wave.
    game.tick += 5
    expect(render(0)).toBe(-1)
    expect(render(0.5)).toBeCloseTo(game.time)
    const contact = game.time
    game.tick += 7
    expect(render(1)).toBeCloseTo(contact)
    game.tick += 6
    expect(render(1)).toBeUndefined()
  } finally {
    engine.dispose()
  }
})

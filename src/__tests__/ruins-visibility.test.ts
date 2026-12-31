import { afterEach, expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Scene } from '@babylonjs/core/scene'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { Frustum } from '@babylonjs/core/Maths/math.frustum'
import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Observable } from '@babylonjs/core/Misc/observable'
import { rng } from '../core/math'
import { center, createMaze } from '../core/maze'
import { sweep } from '../core/collision'
import { createActor } from '../core/combat'
import { SIZE } from '../config/balance'
import { Batch, material } from '../scene/Batch'
import { cullRuins, orderCourtyard, rigVisibility } from '../scene/RuinsVisibility'
import { moonDirection } from '../scene/Sky'

let engine: NullEngine
afterEach(() => engine?.dispose())

function courtyard(hasPool = false) {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const camera = new FreeCamera('test', V.Zero(), scene)
  const maze = createMaze(rng(42))
  const mesh = CreateBox('arch stones', { width: 1.2, height: .87, depth: .64 }, scene)
  const batch = new Batch(mesh, material(scene, 'basalt'))
  const moon = moonDirection(.28), shadowOrigin = new V()
  for (const i of maze.open) {
    for (const y of [.3, 4.3]) {
      const { x, z } = center(i)
      const id = i * 2 + Number(y > 1)
      batch.slot = id
      batch.add({ x, y, z }, i % 2 ? -1 : 1, 1, 1, 0x697783, Quaternion.RotationYawPitchRoll(i * 3.7, .24, .1))
    }
  }
  batch.flush()
  const data = batch.staticInstances()
  const source = mesh.thinInstanceGetWorldMatrices().map((m, i) => ({
    id: data.colors[4 * i + 3],
    samples: mesh.getBoundingInfo().boundingBox.vectors.flatMap(v => {
      const q = V.TransformCoordinates(v, m)
      // The leaf shader can move beyond the rest bounds on all three axes.
      return [q, q.add(new V(.049, .05, -.049)), q.add(new V(-.049, -.05, .049))]
    }),
  }))
  const poolPass = new Observable<void>()
  cullRuins(scene, maze, { moon, shadowOrigin, hasPool, poolPass }, [batch])
  const ids = () => {
    const alive = new Set<number>()
    for (let n = 0; n < mesh.thinInstanceCount; n++) {
      const id = data.colors[n * 4 + 3]
      const p = center(Math.floor(id / 2))
      if (data.matrices[n * 16 + 12] !== p.x || data.matrices[n * 16 + 14] !== p.z)
        throw Error('Mismatched instance data')
      alive.add(id)
    }
    return alive
  }
  function render() {
    camera.update()
    scene.onBeforeRenderObservable.notifyObservers(scene)
    const shadow = ids()
    if (hasPool) poolPass.notifyObservers()
    const reflected = hasPool ? ids() : shadow
    scene.onBeforeCameraRenderObservable.notifyObservers(camera)
    return { shadow, reflected, camera: ids() }
  }
  return { scene, camera, maze, moon, shadowOrigin, mesh, source, render }
}

it('retains exposed corners, elevated details and off-camera casters across view changes', () => {
  const { camera, maze, moon, shadowOrigin, source, render } = courtyard()
  const right = V.Cross(V.Up(), moon).normalize(), up = V.Cross(moon, right)
  let hidden = 0, offscreen = 0, checked = 0
  for (let frame = 0; frame < 48; frame++) {
    const visit = Math.floor(frame / 3), drift = frame % 3
    const p = center(maze.open[visit * 23 % maze.open.length])
    camera.position.set(p.x + drift * .52, 2.24 + .22 * drift, p.z - drift * .28)
    camera.fov = visit % 2 ? 1.22 : 1.09
    camera.rotation.set(.26 * Math.sin(visit) - drift * .03, visit * 1.39 + drift * .076, 0)
    shadowOrigin.set(p.x + 2, 1.45, p.z + .73 * drift)
    const pass = render()
    const planes = Frustum.GetPlanes(camera.getTransformationMatrix())
    hidden += source.length - pass.camera.size
    offscreen += pass.shadow.size - pass.camera.size
    for (const { id, samples } of source) {
      if (pass.camera.has(id)) continue
      for (const v of samples) {
        const d = v.subtract(shadowOrigin)
        if (!pass.shadow.has(id) && Math.abs(V.Dot(d, right)) < 17 && Math.abs(V.Dot(d, up)) < 17 &&
            Math.abs(V.Dot(d, moon)) < 52) throw Error('Lost shadow at ' + frame + '/' + id)
        if (!Frustum.IsPointInFrustum(v, planes)) continue
        checked++
        if (!sweep(maze, camera.position, v, [], -1, 0)) throw Error('Lost visible corner at ' + frame + '/' + id)
      }
    }
  }
  expect(checked).toBeGreaterThan(1000)
  expect(offscreen).toBeGreaterThan(100)
  expect(hidden).toBeGreaterThan(source.length * 48 * .4)
})

it('reuses stable instance ranges, restores lost buffers, and detaches on scene disposal', () => {
  const { scene, camera, shadowOrigin, mesh, render } = courtyard()
  const uploads = vi.spyOn(mesh, 'thinInstanceBufferUpdated')
  shadowOrigin.copyFrom(camera.position.set(6.75, 2.4, 6.75))
  const initial = render()
  camera.position.x += .1
  camera.rotation.y += .01
  expect(render()).toEqual(initial)
  expect(uploads).toHaveBeenCalledTimes(1)
  const restored = engine.onContextRestoredObservable
  const n = restored.observers.length
  restored.notifyObservers(engine)
  render()
  expect(uploads).toHaveBeenCalledTimes(2)
  scene.dispose()
  expect(restored.observers.length).toBeLessThan(n)
})

it('retains reflected geometry through a cached turn, tilt and zoom at the edge of a lane', () => {
  const { camera, maze, shadowOrigin, source, render } = courtyard(true)
  const reflectedEye = V.Zero(), reflectedPoint = V.Zero()
  let checked = 0
  camera.updateUpVectorFromRotation = true
  for (let stop = 0; stop < 14; stop++) {
    const p = center(maze.open[stop * 29 % maze.open.length])
    for (const s of [0, 1, -1]) {
      camera.position.set(p.x + s * .547, .61 + stop * .37 + s * .253, p.z + s * .051)
      camera.rotation.set(.23 + .46 * Math.sin(stop * 1.19) + s * .011, stop * 2.61 + s * .104, .12 * Math.cos(stop))
      camera.fov = (stop % 2 ? .47 : 1.31) + s * .002
      shadowOrigin.set(p.x + s * 1.46, .84 + s * .44, p.z + s * 1.1)
      const { reflected, camera: direct } = render()
      const planes = Frustum.GetPlanes(camera.getTransformationMatrix())
      const eye = camera.position
      reflectedEye.set(eye.x, -eye.y, eye.z)
      for (const { id, samples } of source) {
        if (direct.has(id) && !reflected.has(id)) throw Error('Mirror lost the opaque prefix')
        if (reflected.has(id)) continue
        for (const v of samples) {
          if (v.y <= 0) continue
          reflectedPoint.set(v.x, -v.y, v.z)
          if (!Frustum.IsPointInFrustum(reflectedPoint, planes)) continue
          checked++
          // Reflect the eye, then the target. Only the above-ground
          // leg of each segment can cross solid stone.
          if (!sweep(maze, eye, reflectedPoint, [], -1, 0) && !sweep(maze, reflectedEye, v, [], -1, 0))
            throw Error('Lost puddle reflection at ' + stop + '/' + id)
        }
      }
    }
  }
  expect(checked).toBeGreaterThan(1000)
})

it('orders the opaque foreground ahead of wet paving, with distant pines over the sky', () => {
  engine = new NullEngine()
  const scene = new Scene(engine)
  const meshes = ['sky', 'pine ridges', 'courtyard', 'bronze', 'walls', 'stone'].map(name => {
    const mesh = CreateBox(name, {}, scene)
    mesh.material = material(scene, name)
    return mesh
  })
  const apply = vi.spyOn(scene, 'setRenderingOrder')
  orderCourtyard(scene)
  const [group, opaque, alphaTest, transparent] = apply.mock.calls[0]
  expect([group, alphaTest, transparent]).toEqual([0, undefined, undefined])
  const sorted = meshes.map(mesh => mesh.subMeshes[0]).reverse().sort(opaque!)
  expect(sorted.map(s => s.getMesh().name)).toEqual([
    'walls', 'bronze', 'stone', 'courtyard', 'sky', 'pine ridges',
  ])
})

it('retains a high arch reflected below the lens without redrawing it in the primary pass', () => {
  engine = new NullEngine()
  const maze = createMaze(rng(11))
  maze.walls.fill(0)
  const scene = new Scene(engine)
  const camera = new FreeCamera('low', new V(9, 1.3, 12), scene)
  camera.rotation.set(.38, Math.PI / 2, 0)
  camera.fov = .44
  camera.update()
  const points = [new V(12, .1, 12), new V(37, 10, 12)]
  const moon = new V(0, .29, .96).normalize()
  const views = [false, true].map(hasPool => {
    const batch = new Batch(CreateBox('stone', {}, scene), material(scene, 'basalt'))
    for (const point of points) batch.add(point, .1, .1, .1, 0xffffff)
    batch.flush()
    cullRuins(scene, maze, { moon, shadowOrigin: camera.position, hasPool }, [batch])
    return batch.mesh
  })
  const counts = () => views.map(mesh => mesh.thinInstanceCount)
  scene.onBeforeRenderObservable.notifyObservers(scene)
  expect(counts()).toEqual([1, 2])
  scene.onBeforeCameraRenderObservable.notifyObservers(camera)
  expect(counts()).toEqual([1, 1])
})

it('culls the narrow side of a pier outside the camera while preserving its moon shadow', () => {
  engine = new NullEngine({
    renderWidth: 1920, renderHeight: 1080, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 4,
  })
  const maze = createMaze(rng(3))
  maze.walls.fill(0)
  const scene = new Scene(engine)
  const camera = new FreeCamera('pier', new V(12, 1.3, 12), scene)
  camera.fov = .5
  const batch = new Batch(CreateBox('tall stones', {}, scene), material(scene, 'limestone'))
  for (const x of [12, 19.5]) batch.add(new V(x, 2.6, 20), .081, 5.2, .081, 0x9399a3)
  batch.flush()
  cullRuins(scene, maze, { moon: new V(0, .29, .96).normalize(), shadowOrigin: camera.position }, [batch])
  for (const yaw of [0, .098, .49, 0]) {
    camera.rotation.y = yaw
    camera.update()
    scene.onBeforeRenderObservable.notifyObservers(scene)
    expect(batch.mesh.thinInstanceCount).toBe(2)
    scene.onBeforeCameraRenderObservable.notifyObservers(camera)
    expect(batch.mesh.thinInstanceCount).toBe(yaw > .4 ? 2 : 1)
  }
})

it('restricts water to reflected geometry and handles changes of tier while the camera is still', () => {
  engine = new NullEngine()
  const maze = createMaze(rng(11))
  maze.walls.fill(0)
  const scene = new Scene(engine)
  const camera = new FreeCamera('low', new V(9, 1.3, 12), scene)
  camera.rotation.set(.38, Math.PI / 2, 0)
  camera.fov = .44
  camera.update()
  const light = {
    moon: new V(0, .29, .96).normalize(), shadowOrigin: camera.position,
    hasPool: false, poolPass: new Observable<void>(),
  }
  const batch = new Batch(CreateBox('test stones', {}, scene), material(scene, 'basalt'))
  for (const p of [new V(12, .1, 12), new V(37, 10, 12), new V(3, .4, 12)])
    batch.add(p, .1, .1, .1, 0xffffff)
  batch.flush()
  cullRuins(scene, maze, light, [batch])
  const stations = () => {
    const { matrices } = batch.staticInstances()
    return Array.from({ length: batch.mesh.thinInstanceCount }, (_, i) => matrices[16 * i + 12])
  }
  for (const active of [false, true, false, true]) {
    light.hasPool = active
    scene.onBeforeRenderObservable.notifyObservers(scene)
    expect(stations()).toEqual(active ? [12, 37, 3] : [12, 3])
    if (active) {
      light.poolPass.notifyObservers()
      expect(stations()).toEqual([12, 37])
    }
    scene.onBeforeCameraRenderObservable.notifyObservers(camera)
    expect(stations()).toEqual([12])
  }
  scene.dispose()
  expect(light.poolPass.observers).toHaveLength(0)
})

it('skips only distant, fully occluded rigs outside the entire lunar projection', () => {
  const maze = createMaze(rng(39))
  maze.walls.fill(0)
  const player = createActor(0, 'local', { x: 12, z: 24 }, 0)
  const rival = createActor(1, 'rival', { x: 57, z: 24 }, 0)
  const eye = new V(player.x, 2, player.z)
  const visible = rigVisibility(maze, new V(0, .3, 1).normalize())
  expect(visible(rival, player, eye)).toBe(true)
  for (let i = 0; i < SIZE; i++) maze.walls[i * SIZE + 5] = 1
  expect(visible(rival, player, eye)).toBe(false)
  // A gap in the wall, a shifted camera, or a local
  // reflection must bring geometry back even before the HUD shows a name.
  const gap = 5 * SIZE + 5
  maze.walls[gap] = 0
  expect(visible(rival, player, eye)).toBe(true)
  maze.walls[gap] = 1
  expect(visible(rival, player, eye)).toBe(false)
  expect(visible(rival, player, new V(42, 2, 24))).toBe(true)
  expect(visible(rival, player, new V(12, 7, 24))).toBe(true)
  expect(visible({ ...rival, x: 33 }, player, eye)).toBe(true)
  expect(visible(player, player, eye)).toBe(true)
  // A wall also hides a runner down the moon axis, but their shadow may
  // reach a visible wall. Keep the rig, regardless of camera heading.
  for (let i = 0; i < SIZE; i++) maze.walls[8 * SIZE + i] = 1
  expect(visible({ ...rival, x: player.x, z: 65 }, player, eye)).toBe(true)
  expect(visible({ ...rival, x: player.x, z: 65, hp: 0 }, player, eye)).toBe(true)
})

it('keeps every exposed bow, boot and cast shadow when the camera crosses the maze', () => {
  let skipped = 0
  for (const seed of [1, 42, 3172742380]) {
    const random = rng(seed)
    const maze = createMaze(random)
    const moon = moonDirection(random() * 6.28)
    const right = V.Cross(V.Up(), moon).normalize(), up = V.Cross(moon, right)
    const visible = rigVisibility(maze, moon)
    for (let i = 0; i < 400; i++) {
      const xy = () => center(maze.open[Math.floor(random() * maze.open.length)])
      const p = createActor(0, 'local', xy(), random() * 6.28)
      const a = createActor(1, 'remote', xy(), random() * 6.28)
      a.scale = i % 2 ? 1 : 1.5
      const eye = new V(p.x + 3.6 * random() - 1.8, .3 + 3 * random(), p.z + 3.6 * random() - 1.8)
      if (visible(a, p, eye)) continue
      skipped++
      const anchor = new V(p.x, 1.45, p.z)
      for (const x of [-1.3, 0, 1.3]) for (const z of [-1.3, 0, 1.3]) {
        const tip = new V(a.x + x * a.scale, 2.58 * a.scale, a.z + z * a.scale)
        if (!sweep(maze, eye, tip, [], -1, 0)) throw Error('Revealed equipment at ' + seed + '/' + i)
        for (const y of [.04, tip.y]) {
          const d = new V(tip.x, y, tip.z).subtractInPlace(anchor)
          if (Math.abs(V.Dot(d, right)) < 17 && Math.abs(V.Dot(d, up)) < 17 &&
              Math.abs(V.Dot(d, moon)) < 52) throw Error('Revealed shadow at ' + seed + '/' + i)
        }
      }
    }
  }
  expect(skipped).toBeGreaterThan(250)
})

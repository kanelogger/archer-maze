import { afterEach, expect, it, vi } from 'vitest'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { Scene } from '@babylonjs/core/scene'
import { PoolMirror, poolSize } from '../scene/PoolMirror'

let engine: NullEngine
afterEach(() => {
  vi.restoreAllMocks()
  engine?.dispose()
})

function setup() {
  engine = new NullEngine({
    renderWidth: 1920, renderHeight: 1080, textureSize: 2048, deterministicLockstep: false, lockstepMaxSteps: 4,
  })
  const scene = new Scene(engine)
  const camera = new FreeCamera('replay', V.Zero(), scene)
  camera.minZ = .042
  camera.maxZ = 220
  const caps = engine.getCaps()
  Object.assign(caps, { maxTextureSize: 4096, maxRenderTextureSize: 4096, maxTexturesImageUnits: 16 })
  const fallback = new Texture(null, scene)
  const gl = { isContextLost: () => false }
  const surface = (name: string, mirror = true) =>
    new ShaderMaterial(name, scene, { vertexSource: '', fragmentSource: '' }, {
      attributes: ['position'], defines: mirror ? ['PLANAR'] : [],
    })
  return { scene, camera, gl, caps, fallback, surface }
}

it('caps the reflection allocation independently of window shape and photo size', () => {
  expect(poolSize(3840, 2160)).toEqual({ width: 1536, height: 864 })
  expect(poolSize(2160, 3840)).toEqual({ width: 864, height: 1536 })
  for (const [w, h] of [[8192, 8192], [7680, 4320], [1920, 1080], [1366, 768], [3440, 1440], [808, 1170]]) {
    const { width, height } = poolSize(w, h)
    expect(Math.max(width, height)).toBeLessThanOrEqual(1536)
    expect(width * height).toBeLessThanOrEqual(1536 * 864)
    expect(Math.abs(width / w - height / h)).toBeLessThan(1 / Math.min(w, h))
  }
})

it('retains the original grid reflection without an additional target on unsupported devices', () => {
  const { scene, gl, caps, fallback } = setup()
  expect(PoolMirror.create(scene, { isContextLost: () => true }, fallback)).toBeUndefined()
  caps.maxTexturesImageUnits = 7
  expect(PoolMirror.create(scene, gl, fallback)).toBeUndefined()
  caps.maxTexturesImageUnits = 16
  caps.maxTextureSize = 1024
  expect(PoolMirror.create(scene, gl, fallback)).toBeUndefined()
  expect(scene.customRenderTargets).toHaveLength(0)
})

it('projects to the contact point, respects the rig visibility mask and restores the lens', () => {
  const { scene, gl, camera, fallback, surface } = setup()
  const pool = PoolMirror.create(scene, gl, fallback)!
  const paving = CreateBox('ground', {}, scene)
  const actor = CreateBox('player', {}, scene)
  const glass = CreateBox('glass', {}, scene)
  const cloak = surface('cloak')
  actor.material = cloak
  glass.material = surface('lantern', false)
  const receiver = surface('paving')
  paving.material = receiver
  pool.bind(receiver)
  for (const m of [actor, paving, glass]) pool.include(m)
  const target = scene.customRenderTargets[0]
  expect(target.renderList).toHaveLength(1)
  expect(target.renderList?.[0]).toBe(actor)
  expect(receiver.getActiveTextures()).toContain(target)
  let worst = 0, sampled = 0
  for (const eyeY of [.19, .45, 1.35, 3.44]) {
    for (const yaw of [-2.72, -.38, 0, 1.21, 3.14]) {
      const eye = camera.position.set(51, eyeY, 33)
      const centre = new V(eye.x + 4 * Math.sin(yaw), .32, eye.z + 4 * Math.cos(yaw))
      camera.fov = 1.1
      camera.setTarget(centre)
      camera.update()
      scene.updateTransformMatrix()
      scene.onBeforeRenderObservable.notifyObservers(scene)
      const main = scene.getTransformMatrix().clone()
      pool.actors = 0b101
      target.onBeforeRenderObservable.notifyObservers(0)
      expect(cloak.serialize().floats.poolPass).toBe(1)
      expect(cloak.serialize().ints.poolActors).toBe(0b101)
      for (const y of [.008, .17, 1.48, 3.8, 7.42]) {
        const mark = centre.clone()
        mark.y = y
        const image = V.TransformCoordinates(mark, scene.getTransformMatrix())
        if (Math.abs(image.x) > 1 || Math.abs(image.y) > 1) continue
        sampled++
        mark.y = -y
        const hit = V.Lerp(eye, mark, eyeY / (eyeY + y))
        const direct = V.TransformCoordinates(hit, main)
        worst = Math.max(worst, Math.hypot((direct.x - image.x) * 960, (direct.y - image.y) * 540))
      }
      target.onAfterRenderObservable.notifyObservers(0)
      expect(cloak.serialize().floats.poolPass).toBe(0)
      expect(scene.getTransformMatrix().equals(main)).toBe(true)
    }
  }
  expect(sampled).toBeGreaterThan(45)
  expect(worst).toBeLessThan(.025)
  scene.dispose()
  expect(engine.scenes).toHaveLength(0)
})

it('resizes for photo export and falls back cleanly after a failed framebuffer allocation', () => {
  const { scene, gl, fallback, surface } = setup()
  const pool = PoolMirror.create(scene, gl, fallback)!
  const receiver = surface('paving')
  pool.bind(receiver)
  const target = scene.customRenderTargets[0]
  const width = vi.spyOn(engine, 'getRenderWidth').mockReturnValue(3840)
  const height = vi.spyOn(engine, 'getRenderHeight').mockReturnValue(2160)
  scene.onBeforeRenderObservable.notifyObservers(scene)
  expect([target.getRenderWidth(), target.getRenderHeight()]).toEqual([1536, 864])
  const resize = vi.spyOn(target, 'resize').mockImplementation(() => { throw Error('device unavailable') })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  width.mockReturnValue(1280)
  height.mockReturnValue(720)
  scene.onBeforeRenderObservable.notifyObservers(scene)
  scene.onBeforeRenderObservable.notifyObservers(scene)
  expect(resize).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(receiver.getActiveTextures()).toEqual([fallback])
  expect(scene.customRenderTargets).toHaveLength(0)
})

it('limits the live pass to a quarter of the photo budget and suspends all submissions on a lower tier', () => {
  const {scene,gl,fallback,surface}=setup()
  const mirror=PoolMirror.create(scene,gl,fallback,true)!
  const mat=surface('paving')
  mirror.bind(mat)
  const target=scene.customRenderTargets[0]
  expect(target.getRenderWidth()).toBe(672)
  expect(target.getRenderHeight()).toBe(378)
  for(const [w,h] of [[7680,4320],[1200,1200],[1280,720],[3440,1440],[720,1280]]) {
    const size=poolSize(w,h,true)
    expect(size.width*size.height).toBeLessThanOrEqual(768*432)
    expect(Math.max(size.width,size.height)).toBeLessThanOrEqual(768)
  }
  for(let i=0;i<5;i++){
    mirror.setActive(scene,false)
    expect(scene.customRenderTargets).toHaveLength(0)
    expect(mat.getActiveTextures()).toEqual([fallback])
    mirror.setActive(scene,true)
    mirror.setActive(scene,true)
    expect(scene.customRenderTargets).toHaveLength(1)
    expect(scene.customRenderTargets[0]).toBe(target)
    expect(mat.getActiveTextures()).toEqual([target])
  }
})

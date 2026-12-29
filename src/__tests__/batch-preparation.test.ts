import { expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { Scene } from '@babylonjs/core/scene'
import { Batch, material } from '../scene/Batch'

it('warms the actual layout of a dormant effect without spawning or drawing it', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const draw = vi.spyOn(scene, 'render')
    const sparks = CreateBox('sparks', {}, scene)
    const effect = new Batch(sparks, material(scene, 'test'), 2)
    effect.flush()
    const ready = vi.spyOn(sparks, 'isReady').mockImplementation(() => {
      expect(sparks.isEnabled()).toBe(false)
      expect(sparks.hasThinInstances).toBe(true)
      return false
    })
    expect(Batch.prepareShader(sparks)).toBe(false)
    const attributes = sparks.getVertexBuffer('instanceColor')
    expect(attributes).toBeTruthy()
    expect(ready).toHaveBeenCalledWith(true)
    expect(sparks.thinInstanceCount).toBe(0)
    expect(sparks.isEnabled()).toBe(false)
    expect(draw).not.toHaveBeenCalled()
    ready.mockImplementation(() => { throw Error('shader failed') })
    expect(() => Batch.prepareShader(sparks)).toThrow('shader failed')
    expect(sparks.thinInstanceCount).toBe(0)
    ready.mockRestore()
    effect.add({ x: 1, y: 2, z: 3 }, .1, .1, .1, 0xfde522)
    effect.flush()
    expect(sparks.getVertexBuffer('instanceColor')).toBe(attributes)
    expect(sparks.thinInstanceCount).toBe(1)
    expect(sparks.isEnabled()).toBe(true)
    const transform = sparks.thinInstanceGetWorldMatrices()[0]
    expect(transform.getTranslation().asArray()).toEqual([1, 2, 3])
  } finally {
    engine.dispose()
  }
})

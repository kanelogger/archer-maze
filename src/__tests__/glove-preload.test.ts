import { afterEach, expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Scene } from '@babylonjs/core/scene'
import type { GloveInput } from '../scene/GloveSurface'
import type { Lighting } from '../scene/Lighting'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('does not require worker support or permission to boot', async () => {
  const { primeGloves } = await import('../scene/ViewBow')
  vi.stubGlobal('Worker', undefined)
  expect(await primeGloves()).toBe(false)
  vi.stubGlobal('Worker', class {
    constructor() { throw new DOMException('denied', 'SecurityError') }
  })
  expect(await primeGloves()).toBe(false)
})

it.each([0, 1, 2])('starts with %i background gloves ready and reuses only CPU geometry', async (ready) => {
  const surface = await import('../scene/GloveSurface')
  const { primeGloves, ViewBow } = await import('../scene/ViewBow')
  const inputs: GloveInput[] = []
  const stop = vi.fn()
  let worker!: Worker
  vi.stubGlobal('Worker', class {
    constructor() { worker = this as unknown as Worker }
    postMessage(data: GloveInput) { inputs.push(structuredClone(data)) }
    terminate = stop
  })
  const waiting = primeGloves()
  expect(inputs.map(input => input.draw)).toEqual([false, true])
  for (const data of inputs.slice(0, ready)) {
    const skin = surface.gloveSurface(data)
    const transfer = Object.values(skin).map(array => array.buffer)
    const reply = structuredClone({ draw: data.draw, skin }, { transfer })
    worker.onmessage!(new MessageEvent('message', { data: reply }))
  }
  const compute = vi.spyOn(surface, 'gloveSurface')
  const engine = new NullEngine()
  try {
    const light = { moon: Vector3.Up(), lamps: [] } as unknown as Lighting
    for (let i = 0; i < 2; i++) {
      const scene = new Scene(engine)
      const bow = new ViewBow(scene, light)
      expect(scene.getMeshByName('first person recurve')!.getTotalVertices()).toBeGreaterThan(40000)
      expect(compute).toHaveBeenCalledTimes(2 - ready)
      bow.dispose()
      expect(scene.meshes).toHaveLength(0)
      scene.dispose()
    }
    expect(await waiting).toBe(ready === 2)
    expect(stop).toHaveBeenCalledTimes(1)
  } finally {
    engine.dispose()
  }
})

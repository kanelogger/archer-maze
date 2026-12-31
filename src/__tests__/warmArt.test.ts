import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdForRematch, warmArt } from '../scene/WarmArt'
import type { Engine } from '@babylonjs/core/Engines/engine'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import * as assets from '../media'

const pending = vi.hoisted(
  () =>
    [] as Array<{
      path: string
      invert: boolean
      load: () => void
      fail: () => void
      dispose: ReturnType<typeof vi.fn>
    }>,
)
vi.mock('../scene/Lighting', () => ({ surfaceImages: ['cloth', 'leather'] }))
vi.mock('@babylonjs/core/Materials/Textures/texture', () => ({
  Texture: class {
    static TRILINEAR_SAMPLINGMODE = 3
    dispose = vi.fn()
    constructor(
      path: string,
      _engine: unknown,
      _mips: boolean,
      invert: boolean,
      _sample: number,
      load: () => void,
      fail: () => void,
    ) {
      pending.push({ path, invert, load, fail, dispose: this.dispose })
    }
    isReady() {
      return true
    }
  },
}))

function graphics(names = ['cloth', 'leather', 'horizon']) {
  const cache = names.map(name => ({
    url: assets.media('/art/' + name + '.webp'),
    isReady: true,
    invertY: name !== 'horizon',
    generateMipMaps: true,
    samplingMode: Texture.TRILINEAR_SAMPLINGMODE,
  }))
  return { getLoadedTexturesCache: () => cache } as unknown as Engine
}

const callbacks = new Map<number, () => void>()
let index = 0
const advance = () => {
  const [id, cb] = [...callbacks.entries()][0]
  callbacks.delete(id)
  cb()
}

beforeEach(() => {
  vi.stubGlobal('window', {
    requestIdleCallback(cb: () => void) {
      callbacks.set(++index, cb)
      return index
    },
    cancelIdleCallback(id: number) {
      callbacks.delete(id)
    },
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  callbacks.clear()
  pending.length = 0
})

it('keeps immutable art alive across a rematch without retaining a scene', () => {
  const release = holdForRematch(graphics())
  expect(pending.map((t) => [t.path, t.invert])).toEqual([
    ['/art/cloth.webp', true],
    ['/art/leather.webp', true],
    ['/art/horizon.webp', false],
  ])
  for (const t of pending) expect(t.dispose).not.toHaveBeenCalled()
  expect(callbacks.size).toBe(0)
  release()
  release()
  for (const t of pending) expect(t.dispose).toHaveBeenCalledTimes(1)
})

it.each(['web', 'subpath', 'portable'])('retains only resident art for a role change (%s)', mode => {
  // A bow-only scene has no dagger atlas. Holding that missing atlas used
  // to start a fresh upload and release every other image prematurely.
  if (mode !== 'web') vi.spyOn(assets, 'media').mockImplementation(path =>
    mode === 'portable' ? 'data:image/webp;base64,' + btoa(path) : '/play' + path,
  )
  const engine = graphics(['cloth', 'horizon', 'unrelated'])
  const release = holdForRematch(engine)
  expect(pending.map(t => t.path)).toEqual([assets.media('/art/cloth.webp'), assets.media('/art/horizon.webp')])
  for (const t of pending) expect(t.dispose).not.toHaveBeenCalled()
  release()
  for (const t of pending) expect(t.dispose).toHaveBeenCalledTimes(1)
})

it('skips textures still uploading or using a different sampler', () => {
  const engine = graphics()
  const [cloth, leather] = engine.getLoadedTexturesCache()
  cloth.isReady = false
  leather.samplingMode = 1
  const release = holdForRematch(engine)
  expect(pending.map(t => t.path)).toEqual(['/art/horizon.webp'])
  release()
})

it('drops held references immediately if a ready image becomes unavailable during acquisition', () => {
  vi.spyOn(Texture.prototype, 'isReady').mockReturnValueOnce(true).mockReturnValueOnce(false)
  const release = holdForRematch(graphics())
  expect(pending).toHaveLength(2)
  for (const t of pending) expect(t.dispose).toHaveBeenCalledTimes(1)
  release()
  for (const t of pending) expect(t.dispose).toHaveBeenCalledTimes(1)
})

it('uploads one surface per idle turn and uses the original sky orientation', () => {
  const art = warmArt(vi.fn())
  expect(pending.length).toBe(0)
  for (let i = 0; i < 3; i++) {
    advance()
    expect(callbacks.size).toBe(0)
    pending[i].load()
  }
  expect(pending.map((t) => [t.path, t.invert])).toEqual([
    ['/art/cloth.webp', true],
    ['/art/leather.webp', true],
    ['/art/horizon.webp', false],
  ])
  expect(callbacks.size).toBe(0)
  expect(art.count()).toBe(3)
  art.release()
  expect(art.count()).toBe(0)
  for (const t of pending) expect(t.dispose).toHaveBeenCalledTimes(1)
})

it('allows immediate play and prevents a late load from restarting preload after release', () => {
  const factory = vi.fn()
  warmArt(factory).release()
  expect(factory).not.toHaveBeenCalled()
  expect(callbacks.size).toBe(0)
  const partial = warmArt(factory)
  advance()
  partial.release()
  pending[0].load()
  partial.release()
  expect(callbacks.size).toBe(0)
  expect(pending[0].dispose).toHaveBeenCalledTimes(1)
})

it('only notifies menu assembly after the last image has finished', () => {
  const notify = vi.fn()
  const art = warmArt(vi.fn(), notify)
  for (let i = 0; i < 3; i++) {
    advance()
    expect(notify).not.toHaveBeenCalled()
    pending[i].load()
  }
  expect(notify).toHaveBeenCalledTimes(1)
  art.release()
  const interrupted = warmArt(vi.fn(), notify)
  advance()
  interrupted.release()
  pending.at(-1)!.load()
  expect(notify).toHaveBeenCalledTimes(1)
})

it('drops all warmup references on a failed image or unavailable device', () => {
  const art = warmArt(vi.fn())
  advance()
  pending[0].load()
  advance()
  pending[1].fail()
  expect(art.count()).toBe(0)
  for (const t of pending) expect(t.dispose).toHaveBeenCalledTimes(1)
  warmArt(() => {
    throw Error('No graphics')
  })
  expect(advance).not.toThrow()
  expect(callbacks.size).toBe(0)
})

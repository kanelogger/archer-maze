import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import type { Engine } from '@babylonjs/core/Engines/engine'
import { surfaceImages } from './Lighting'
import { media } from '../media'

const staticArt = [...surfaceImages, 'horizon']

function image(name: string) {
  return { url: media('/art/' + name + '.webp'), invertY: name !== 'horizon' }
}

function reference(engine: Engine, art: ReturnType<typeof image>, load?: () => void, error?: () => void) {
  return new Texture(art.url, engine, false, art.invertY, Texture.TRILINEAR_SAMPLINGMODE, load, error)
}

/** Acquire a second reference to already loaded, immutable image data
 * before disposing the last scene. Release after the new one has its own
 * references. The AO, icon, shadow and effect targets remain match-local. */
export function holdForRematch(engine: Engine) {
  const held: Texture[] = []
  const release = () => {
    for (const texture of held) texture.dispose()
    held.length = 0
  }
  try {
    const cache = engine.getLoadedTexturesCache()
    for (const name of staticArt) {
      // Some atlases are role-specific. Asking Babylon for a missing image
      // here would trigger an upload while the previous scene is closing.
      const art = image(name)
      if (!cache.some(t => t.isReady && t.url === art.url && t.invertY === art.invertY &&
        t.generateMipMaps && t.samplingMode === Texture.TRILINEAR_SAMPLINGMODE && !t.isCube)) continue
      const texture = reference(engine, art)
      held.push(texture)
      // A context loss can still invalidate the image during acquisition.
      if (!texture.isReady()) {
        release()
        break
      }
    }
  } catch {
    release()
  }
  return release
}

// Use one idle slot per upload on the title screen. These references own
// only static art, never a scene or a match. If the user starts immediately
// the scene loads the remaining textures through its normal constructor.
export function warmArt(engine: () => Engine, complete?: () => void) {
  const images = [...staticArt]
  const held: Texture[] = []
  let released = false
  let idle: number | undefined
  function release() {
    released = true
    if (idle !== undefined) window.cancelIdleCallback(idle)
    idle = undefined
    for (const texture of held) texture.dispose()
    held.length = 0
  }
  function schedule() {
    if (released || !window.requestIdleCallback) return
    if (!images.length) {
      complete?.()
      return
    }
    idle = window.requestIdleCallback(() => {
      idle = undefined
      const name = images.shift()!
      try {
        const texture = reference(engine(), image(name), schedule, release)
        if (released) texture.dispose()
        else held.push(texture)
      } catch {
        // Warmup is optional. The play button always uses the regular path,
        // including the WebGL capability error on unsupported devices.
        release()
      }
    })
  }
  schedule()
  return { release, count: () => held.filter((t) => t.isReady()).length }
}

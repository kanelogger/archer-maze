import type { Scene } from '@babylonjs/core/scene'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { MirrorTexture } from '@babylonjs/core/Materials/Textures/mirrorTexture'
import { Color4 } from '@babylonjs/core/Maths/math.color'
import { Vector4 } from '@babylonjs/core/Maths/math.vector'
import { Plane } from '@babylonjs/core/Maths/math.plane'

const limit = 1536
const pixels = limit * 864

// The same memory ceiling applies to square viewports, widescreen monitors
// and exported photos. RGBA8 + mipmaps + 32-bit depth is at most 12 MiB.
export function poolSize(width: number, height: number) {
  const w = Math.max(1, width), h = Math.max(1, height)
  const ratio = Math.min(.57, limit / Math.max(w, h), Math.sqrt(pixels / (w * h)))
  return { width: Math.max(1, Math.floor(w * ratio)), height: Math.max(1, Math.floor(h * ratio)) }
}

/** A single planar pass for the replay camera. It reuses the current opaque
 * skinning, cloth, architecture and light buffers. Nothing in the pass can
 * sample the texture it writes. Transparent effects keep their own shading. */
export class PoolMirror {
  actors = 0
  private readonly materials = new Set<ShaderMaterial>()
  private readonly frame = new Vector4(1, 1, 0, 0)
  private receiver?: ShaderMaterial
  private failed = false
  get enabled() { return !this.failed }

  static create(scene: Scene, gl: Pick<WebGL2RenderingContext, 'isContextLost'>, fallback: Texture) {
    const engine = scene.getEngine(), caps = engine.getCaps()
    if (gl.isContextLost() || caps.maxTextureSize < limit || caps.maxRenderTextureSize < limit ||
        caps.maxTexturesImageUnits < 8) return
    const size = poolSize(engine.getRenderWidth(true), engine.getRenderHeight(true))
    let target: MirrorTexture | undefined
    try {
      target = new MirrorTexture('paving reflection', size, scene, true, undefined, Texture.TRILINEAR_SAMPLINGMODE)
      if (!target.getInternalTexture()?.isReady) {
        target.dispose()
        return
      }
      return new PoolMirror(scene, target, fallback)
    } catch (error) {
      target?.dispose()
      console.warn('Using the courtyard reflection probes', error)
    }
  }

  private constructor(scene: Scene, private target: MirrorTexture, private fallback: Texture) {
    target.mirrorPlane = new Plane(0, -1, 0, 0)
    target.renderList = []
    target.wrapU = target.wrapV = Texture.CLAMP_ADDRESSMODE
    target.clearColor = new Color4(0, 0, 0, 0)
    target.renderParticles = false
    // The moon map is earlier in this list. Glow and the main view render
    // afterwards. Scene disposal owns this target and its observers.
    scene.customRenderTargets.push(target)
    scene.onBeforeRenderObservable.add(() => this.update(scene))
    target.onBeforeRenderObservable.add(() => {
      for (const m of this.materials) {
        m.setFloat('poolPass', 1)
        m.setInt('poolActors', this.actors)
      }
    })
    target.onAfterRenderObservable.add(() => {
      for (const m of this.materials) m.setFloat('poolPass', 0)
    })
  }

  private update(scene: Scene) {
    if (this.failed) return
    const engine = scene.getEngine()
    const w = engine.getRenderWidth(true), h = engine.getRenderHeight(true)
    if (!w || !h) return
    if (w !== this.frame.x || h !== this.frame.y) {
      const size = poolSize(w, h)
      try {
        if (size.width !== this.target.getRenderWidth() || size.height !== this.target.getRenderHeight())
          this.target.resize(size)
        if (!this.target.getInternalTexture()?.isReady) throw Error('Mirror surface unavailable')
      } catch (error) {
        // Keep a valid sampler bound even after a failed photo resize.
        // The zero enable flag restores the original ray/grid solution.
        this.failed = true
        this.frame.set(1, 1, 0, 0)
        this.receiver?.setTexture('poolImage', this.fallback)
        this.target.dispose()
        console.warn('Using the courtyard reflection probes', error)
        return
      }
    }
    const fov = scene.activeCamera?.fov ?? 1.18
    this.frame.set(w, h, .5 * this.target.getRenderHeight() / Math.tan(fov * .5), 1)
  }

  bind(receiver: ShaderMaterial) {
    this.receiver = receiver
    receiver.setTexture('poolImage', this.target)
    receiver.setVector4('poolFrame', this.frame)
  }

  include(mesh: Mesh) {
    const material = mesh.material
    // Only surface shader variants write linear light and height. The
    // lantern glass uses its own shader and has an analytic wick reflection.
    if (!(material instanceof ShaderMaterial) || !material.options.defines?.includes('PLANAR') ||
        material === this.receiver || material.options.defines.includes('PAVING')) return
    if (!this.materials.has(material)) {
      material.setFloat('poolPass', 0)
      material.setInt('poolActors', 0)
      this.materials.add(material)
    }
    this.target.renderList!.push(mesh)
  }
}
